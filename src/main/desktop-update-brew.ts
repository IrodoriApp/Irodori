import { execFile } from 'node:child_process'
import { createHash, randomUUID, verify } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, opendir, readlink, realpath } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import type { App } from 'electron'
import { APP_NAME } from '../shared/app-identity'
import { DESKTOP_ID } from '../shared/desktop-identity'
import { compareStableVersions, desktopAsset, type DesktopBuild } from './desktop-releases'
import type { Discovery } from './desktop-update-install'
import { desktopPublicKey } from './desktop-update-source'
import { supportsMacOS } from './desktop-update-runtime'
import {
  brewApp,
  brewAppDirectory,
  brewTap,
  brewToken,
  brewUpgradePayload,
  lastPreEnrollment,
  verifyBrewIdentity,
} from './desktop-update-brew-proof'
import { settingsFiles } from './resource-settings'

// Only the packaged main process constructs this context. Never locate a prefix via
// PATH, run brew, load Ruby, or accept a path, PID or trust decision from a renderer.
interface Installation {
  home: string
  prefix: string
  profile: string
  executable: string
  version: string
  pid: number
  key: string
}

const appDirectory = (home: string) => join(home, 'Applications', brewAppDirectory)
const bundlePath = (home: string) => join(appDirectory(home), brewApp)
const binaryPath = (home: string) => join(bundlePath(home), 'Contents/MacOS', APP_NAME)
const [tapOwner, tapName] = brewTap.split('/')
const taps = join('Library/Taps', tapOwner)

export function runningBrewCopy(app: App, key: string | null) {
  if (
    !key ||
    process.platform !== 'darwin' ||
    process.arch !== 'arm64' ||
    !app.isPackaged ||
    app.commandLine.hasSwitch('user-data-dir') ||
    !supportsMacOS(process.getSystemVersion(), '26.0') ||
    compareStableVersions(app.getVersion(), lastPreEnrollment) <= 0
  )
    return null
  const home = userInfo().homedir
  const profile = join(home, 'Library/Application Support', APP_NAME)
  if (
    process.execPath !== binaryPath(home) ||
    app.getPath('exe') !== process.execPath ||
    app.getAppPath() !== join(bundlePath(home), 'Contents/Resources/app') ||
    app.getPath('userData') !== profile ||
    app.getPath('sessionData') !== profile
  )
    return null
  return new BrewEnrollment({
    home,
    profile,
    prefix: '/opt/homebrew',
    executable: process.execPath,
    pid: process.pid,
    version: app.getVersion(),
    key,
  })
}

function requireMatch(condition: unknown): asserts condition {
  if (!condition) throw new Error('Could not confirm ownership of this Homebrew installation.')
}

export function brewFileIdentity(info: BigIntStats) {
  return `${info.dev}:${info.ino}:${info.birthtimeNs}`
}

// Check every component of the two owned trees. The standard Apple Silicon
// prefix uses admin-writable shared containers, but not shared app/receipt files.
async function directory(path: string, shared = false) {
  const info = await lstat(path, { bigint: true })
  const admin = shared && info.gid === 80n // macOS admin group, not the user's primary group
  requireMatch(
    info.isDirectory() &&
      info.uid === BigInt(process.getuid!()) &&
      !(info.mode & (admin ? 0o002n : 0o022n)) &&
      (info.mode & 0o700n) === 0o700n &&
      (await realpath(path)) === path,
  )
  return brewFileIdentity(info)
}

async function contents(path: string, expected: string[]) {
  const remaining = new Set(expected)
  for await (const entry of await opendir(path)) requireMatch(remaining.delete(entry.name))
  requireMatch(!remaining.size)
}

export async function brewFile(path: string, limit: number, privateFile = false) {
  const before = await lstat(path, { bigint: true })
  requireMatch(
    before.isFile() &&
      before.nlink === 1n &&
      before.uid === BigInt(process.getuid!()) &&
      !(before.mode & (privateFile ? 0o077n : 0o022n)) &&
      before.size > 0n &&
      before.size <= BigInt(limit) &&
      (await realpath(path)) === path,
  )
  return before
}

export async function readBrewFile(path: string, limit = 16_384, privateFile = false) {
  const before = await brewFile(path, limit, privateFile)
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const same = (info: BigIntStats) =>
      brewFileIdentity(info) === brewFileIdentity(before) && info.ctimeNs === before.ctimeNs
    requireMatch(same(await file.stat({ bigint: true })))
    const bytes = Buffer.alloc(Number(before.size) + 1)
    const { bytesRead } = await file.read(bytes)
    requireMatch(bytesRead === bytes.length - 1 && same(await lstat(path, { bigint: true })))
    return { bytes: bytes.subarray(0, bytesRead), id: brewFileIdentity(before) }
  } finally {
    await file.close()
  }
}

async function absent(path: string) {
  try {
    await lstat(path)
    return false
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true
    throw error
  }
}

const codesign = (...args: string[]) =>
  promisify(execFile)('/usr/bin/codesign', args, {
    env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
    timeout: 30_000,
    maxBuffer: 16_384,
  })

function codeRequirement(version: string, cdhash: string) {
  return [
    `-R=identifier "${DESKTOP_ID}"`,
    `cdhash H"${cdhash}"`,
    `info[CFBundleVersion] = "${version}"`,
    `info[CFBundleShortVersionString] = "${version}"`,
    `info[CFBundleExecutable] = "${APP_NAME}"`,
    'info[LSMinimumSystemVersion] = "26.0"',
  ].join(' and ')
}

async function verifyProcess(
  copy: Pick<Installation, 'pid' | 'version' | 'executable'>,
  cdhash: string,
) {
  // Both pieces of evidence matter: a different process can have the same ID,
  // and a valid bundle at the same path may have replaced the running binary.
  const requirement = codeRequirement(copy.version, cdhash)
  const pid = String(copy.pid)
  const { stderr } = await codesign('--display', pid)
  requireMatch(stderr.split('\n')[0] === `Executable=${copy.executable}`)
  await codesign('--verify', '--strict', requirement, pid)
}

type InstalledCopy = Pick<Installation, 'home' | 'prefix' | 'version' | 'key'>

async function inspectTap(copy: InstalledCopy) {
  const { prefix, version, key } = copy
  const tap = join(prefix, taps, `homebrew-${tapName}`)
  const cask = join(tap, 'Casks', `${brewToken}.rb`)
  for (const component of ['Library', 'Library/Taps', taps])
    await directory(join(prefix, component))
  const tapId = await directory(tap)
  await directory(join(tap, 'Identities'))
  await directory(join(tap, 'Casks'))
  await contents(join(tap, 'Casks'), [`${brewToken}.rb`])
  const signed = async (v: string) => {
    const proof = await readBrewFile(join(tap, 'Identities', `${v}.signed`), 4096)
    return verifyBrewIdentity(proof.bytes, v, key)
  }
  const installed = await signed(version)
  // A normal tap refresh advances the recipe without changing the installed
  // build. Require the exact signed recipe at the tip, but never enroll its version.
  const recipe = await readBrewFile(cask, 4096)
  const tip = /^ {2}version "([0-9.]+)"$/m.exec(recipe.bytes.toString())?.[1]
  requireMatch(tip && compareStableVersions(tip, version) >= 0)
  const current = tip === version ? installed : await signed(tip)
  requireMatch(recipe.bytes.equals(Buffer.from(current.cask)))
  return { tapId, tap, cask, release: installed, target: current }
}

async function checkPrefix(prefix: string) {
  await directory(prefix)
  await directory(join(prefix, 'bin'), true)
  const brew = await brewFile(join(prefix, 'bin/brew'), 1024 * 1024)
  requireMatch(brew.mode & 0o100n)
  await directory(join(prefix, 'var'), true)
  await directory(join(prefix, 'var/homebrew'), true)
  const pins = join(prefix, 'var/homebrew/pinned_casks')
  if (!(await absent(pins))) {
    await directory(pins, true)
    requireMatch(await absent(join(pins, brewToken)))
  }
  await directory(join(prefix, 'Caskroom'), true)
}

async function receipt(copy: InstalledCopy) {
  const { home, prefix, version } = copy
  const room = join(prefix, 'Caskroom', brewToken)
  const metadata = join(room, '.metadata')
  const slot = join(room, version)
  await checkPrefix(prefix)
  const { tapId, tap, cask, release, target } = await inspectTap(copy)
  const roomId = await directory(room)
  await contents(room, ['.metadata', version])
  await directory(slot)
  await contents(slot, [brewApp])
  const link = join(slot, brewApp)
  const info = await lstat(link, { bigint: true })
  requireMatch(
    info.isSymbolicLink() &&
      info.uid === BigInt(process.getuid!()) &&
      (await readlink(link)) === bundlePath(home),
  )
  await directory(metadata)
  await contents(metadata, ['INSTALL_RECEIPT.json', 'config.json', version])
  const installed = await readBrewFile(join(metadata, 'INSTALL_RECEIPT.json'))
  const config = await readBrewFile(join(metadata, 'config.json'))
  const tab = JSON.parse(installed.bytes.toString())
  requireMatch(
    typeof tab.homebrew_version === 'string' &&
      tab.homebrew_version.startsWith('7.') &&
      compareStableVersions(tab.homebrew_version, '7.0.18') >= 0 &&
      tab.installed_on_request === true &&
      tab.arch === 'arm64' &&
      tab.loaded_from_api === false &&
      tab.loaded_from_internal_api === false &&
      tab.uninstall_flight_blocks === false &&
      tab.source.tap === brewTap &&
      tab.source.path === cask &&
      tab.source.version === version &&
      typeof tab.source.tap_git_head === 'string' &&
      /^[0-9a-f]{40}$/.test(tab.source.tap_git_head) &&
      JSON.stringify(tab.runtime_dependencies) === '{}' &&
      JSON.stringify(tab.uninstall_artifacts) === JSON.stringify([{ app: [brewApp] }]) &&
      JSON.parse(config.bytes.toString()).explicit.appdir === appDirectory(home),
  )
  // Homebrew 7 stores an empty JSON object for a simple app artifact. Never
  // accept an installed Ruby definition, flight blocks, or a second version.
  const saved = join(metadata, version)
  await directory(saved)
  let timestamp: string | undefined
  for await (const entry of await opendir(saved)) {
    requireMatch(!timestamp && /^\d{14}\.\d{3}$/.test(entry.name))
    timestamp = entry.name
  }
  requireMatch(timestamp)
  const folder = join(saved, timestamp)
  await directory(folder)
  await contents(folder, ['Casks'])
  await directory(join(folder, 'Casks'))
  await contents(join(folder, 'Casks'), [`${brewToken}.json`])
  const definition = await readBrewFile(join(folder, 'Casks', `${brewToken}.json`))
  requireMatch(definition.bytes.toString().trim() === '{}')

  const files = [installed, config, definition].map(({ id, bytes }) => [
    id,
    createHash('sha256').update(bytes).digest('hex'),
  ])
  return {
    tap,
    release,
    target,
    binding: JSON.stringify([
      tapId,
      roomId,
      brewFileIdentity(info),
      release.payload.toString(),
      files,
    ]),
  }
}

export async function inspectInstalledBrewCopy(copy: InstalledCopy, pid?: number) {
  requireMatch(compareStableVersions(copy.version, lastPreEnrollment) > 0)
  const before = await receipt(copy)
  const bundle = bundlePath(copy.home)
  const app = await directory(bundle)
  if (pid !== undefined)
    await verifyProcess({ ...copy, pid, executable: binaryPath(copy.home) }, before.release.cdhash)
  await codesign(
    '--verify',
    '--strict',
    '--deep',
    '--arch',
    'arm64',
    codeRequirement(copy.version, before.release.cdhash),
    bundle,
  )
  const checked = await receipt(copy)
  requireMatch(
    app === (await directory(bundle)) &&
      checked.binding === before.binding &&
      checked.target.payload.equals(before.target.payload),
  )
  return checked
}

async function checkTransition(
  { tap, release, target }: Awaited<ReturnType<typeof inspectInstalledBrewCopy>>,
  build: DesktopBuild,
  discovery: Discovery,
  key: string,
) {
  const payload = brewUpgradePayload(discovery, build, release, target, Date.now())
  const upgrades = join(tap, 'Upgrades')
  await directory(upgrades)
  const proof = await readBrewFile(join(upgrades, `${release.version}-${target.version}.sig`), 64)
  requireMatch(verify(null, payload, desktopPublicKey(key), proof.bytes))
  return payload
}

function transitionId(installation: string, marker: string, payload: Buffer) {
  return createHash('sha256').update(installation).update(marker).update(payload).digest('hex')
}

// After the switch the old app and receipt no longer occupy their enrolled
// paths. Reconstruct the original authorization using the still-current
// opt-in, both signed identities and the newly verified installed version.
export async function verifyReplacedBrewCopy(
  copy: InstalledCopy & { profile: string },
  discovery: Discovery,
  upgradeFrom: string,
  size: number,
  id: string,
  cdhash: string,
) {
  const marker = await readBrewFile(join(copy.profile, 'homebrew-enrollment.json'), 512, true)
  const original = JSON.parse(marker.bytes.toString())
  requireMatch(
    original.schema === 1 &&
      original.version === discovery.installed &&
      /^[a-f0-9]{64}$/.test(original.installation) &&
      compareStableVersions(discovery.installed, copy.version) < 0,
  )
  const installed = await inspectInstalledBrewCopy(copy)
  const target = installed.release
  requireMatch(target.cdhash === cdhash)
  const proof = await readBrewFile(
    join(installed.tap, 'Identities', `${discovery.installed}.signed`),
    4096,
  )
  const release = verifyBrewIdentity(proof.bytes, discovery.installed, copy.key)
  const build: DesktopBuild = {
    ...desktopAsset(copy.version, 'darwin'),
    version: copy.version,
    platform: 'darwin',
    installation: 'manual',
    requirements: { minimumMacOS: '26.0' },
    upgradeFrom,
    size,
    sha256: target.sha256,
  }
  const payload = await checkTransition(
    { ...installed, release, target },
    build,
    discovery,
    copy.key,
  )
  requireMatch(transitionId(original.installation, marker.id, payload) === id)
  return build
}

/** A device-local opt-in, not an installer or authorization for any download.
 * The marker is only meaningful alongside fresh signed and local evidence. */
export class BrewEnrollment {
  private readonly copy: Installation
  private readonly marker: string

  constructor(copy: Installation) {
    this.copy = { ...copy }
    this.marker = join(copy.profile, 'homebrew-enrollment.json')
  }

  private async evidence(afterExit: boolean) {
    const { home, profile, prefix, executable, version, pid } = this.copy
    requireMatch(
      process.platform === 'darwin' &&
        process.arch === 'arm64' &&
        process.getuid!() > 0 &&
        process.getuid!() === process.geteuid!() &&
        (await lstat('/dev/console')).uid === process.getuid!() &&
        isAbsolute(home) &&
        isAbsolute(prefix) &&
        profile === join(home, 'Library/Application Support', APP_NAME) &&
        executable === binaryPath(home) &&
        Number.isSafeInteger(pid) &&
        pid > 0 &&
        compareStableVersions(version, lastPreEnrollment) > 0,
    )
    const bundle = bundlePath(home)
    const account = await directory(home)
    await directory(join(home, 'Library'))
    await directory(join(home, 'Library/Application Support'))
    const profileId = await directory(profile)
    await directory(join(home, 'Applications'))
    const destination = await directory(appDirectory(home))
    const app = await directory(bundle)
    const binary = await brewFile(executable, 256 * 1024 ** 2)
    requireMatch(binary.mode & 0o100n)
    const installed = await inspectInstalledBrewCopy(this.copy, afterExit ? undefined : pid)
    const { binding } = installed
    requireMatch(
      app === (await directory(bundle)) &&
        brewFileIdentity(binary) === brewFileIdentity(await lstat(executable, { bigint: true })) &&
        destination === (await directory(appDirectory(home))) &&
        profileId === (await directory(profile)),
    )
    const installation = createHash('sha256')
      .update(
        JSON.stringify([
          process.getuid!(),
          prefix,
          home,
          account,
          profileId,
          destination,
          app,
          brewFileIdentity(binary),
          binding,
        ]),
      )
      .digest('hex')
    const record = JSON.stringify({ schema: 1, version, installation }) + '\n'
    return { record, installed, installation }
  }

  private async inspect(afterExit = false) {
    const evidence = await this.evidence(afterExit)
    if (await absent(this.marker)) return { ...evidence, marker: null }
    const marker = await readBrewFile(this.marker, 512, true)
    requireMatch(marker.bytes.equals(Buffer.from(evidence.record)))
    return { ...evidence, marker: marker.id }
  }

  // Only the supervisor can commit a verified healthy installation (or the
  // verified restored pair). A forgotten or replaced opt-in is never recreated.
  async commitBinding(previous: string) {
    const { record } = await this.evidence(true)
    const marker = await readBrewFile(this.marker, 512, true)
    if (marker.bytes.equals(Buffer.from(record))) return // interrupted cleanup
    requireMatch(createHash('sha256').update(marker.bytes).digest('hex') === previous)
    const temporary = `${this.marker}.${randomUUID()}.tmp`
    await settingsFiles.writeExclusive(temporary, record)
    try {
      const current = await readBrewFile(this.marker, 512, true)
      requireMatch(current.id === marker.id && current.bytes.equals(marker.bytes))
      await settingsFiles.rename(temporary, this.marker)
    } catch (error) {
      await settingsFiles.remove(temporary)
      throw error
    }
  }

  async registered() {
    return (await this.inspect()).marker !== null
  }

  /** Reconstruct the signed transition from trusted inputs at each boundary.
   * Never derive an instruction or destination from the receipt or the ZIP. */
  async authorize(build: DesktopBuild, discovery: Discovery) {
    return this.transition(build, discovery, false)
  }

  // Only for the offline owner after it observes exit. Reconstruct the
  // original binding from disk; never mint a fresh registration in this path.
  async checkAfterExit(build: DesktopBuild, discovery: Discovery, id: string) {
    const current = await this.transition(build, discovery, true)
    requireMatch(current.id === id)
  }

  private async transition(build: DesktopBuild, discovery: Discovery, afterExit: boolean) {
    const { profile, prefix, home, pid, key } = this.copy
    requireMatch(!(await absent(this.marker)))
    const { installation, marker, installed } = await this.inspect(afterExit)
    requireMatch(marker)
    const { release, target } = installed
    const payload = await checkTransition(installed, build, discovery, key)
    const id = transitionId(installation, marker, payload)
    return {
      id,
      pid,
      profile,
      prefix,
      appDirectory: appDirectory(home),
      source: release.version,
      version: target.version,
      cdhash: target.cdhash,
      cask: target.cask,
      expiresAt: discovery.expiresAt,
    }
  }

  async review(confirm: (registered: boolean) => Promise<boolean>, current: () => boolean) {
    if (!current()) return
    const before = await this.inspect()
    if (!current() || !(await confirm(before.marker !== null)) || !current()) return
    const after = await this.inspect()
    requireMatch(
      current() &&
        before.record === after.record &&
        before.installed.target.payload.equals(after.installed.target.payload) &&
        before.marker === after.marker,
    )
    if (before.marker) await settingsFiles.remove(this.marker)
    else await settingsFiles.writeExclusive(this.marker, before.record)
  }
}
