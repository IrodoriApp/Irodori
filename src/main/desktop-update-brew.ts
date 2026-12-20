import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, opendir, readlink, realpath } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import type { App } from 'electron'
import { APP_NAME } from '../shared/app-identity'
import { DESKTOP_ID } from '../shared/desktop-identity'
import { compareStableVersions } from './desktop-releases'
import { supportsMacOS } from './desktop-update-runtime'
import {
  brewApp,
  brewAppDirectory,
  brewTap,
  brewToken,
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

function identity(info: BigIntStats) {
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
  return identity(info)
}

async function contents(path: string, expected: string[]) {
  const remaining = new Set(expected)
  for await (const entry of await opendir(path)) requireMatch(remaining.delete(entry.name))
  requireMatch(!remaining.size)
}

async function regular(path: string, limit: number, privateFile = false) {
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

async function read(path: string, limit = 16_384, privateFile = false) {
  const before = await regular(path, limit, privateFile)
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const same = (info: BigIntStats) =>
      identity(info) === identity(before) && info.ctimeNs === before.ctimeNs
    requireMatch(same(await file.stat({ bigint: true })))
    const bytes = Buffer.alloc(Number(before.size) + 1)
    const { bytesRead } = await file.read(bytes)
    requireMatch(bytesRead === bytes.length - 1 && same(await lstat(path, { bigint: true })))
    return { bytes: bytes.subarray(0, bytesRead), id: identity(before) }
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

async function verifyCode(copy: Installation, cdhash: string) {
  // Both pieces of evidence matter: a different process can have the same ID,
  // and a valid bundle at the same path may have replaced the running binary.
  const requirement = [
    `-R=identifier "${DESKTOP_ID}"`,
    `cdhash H"${cdhash}"`,
    `info[CFBundleVersion] = "${copy.version}"`,
    `info[CFBundleShortVersionString] = "${copy.version}"`,
    `info[CFBundleExecutable] = "${APP_NAME}"`,
    'info[LSMinimumSystemVersion] = "26.0"',
  ].join(' and ')
  const codesign = (...args: string[]) =>
    promisify(execFile)('/usr/bin/codesign', args, {
      env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
      timeout: 30_000,
      maxBuffer: 16_384,
    })
  const pid = String(copy.pid)
  const { stderr } = await codesign('--display', pid)
  requireMatch(stderr.split('\n')[0] === `Executable=${copy.executable}`)
  await codesign('--verify', '--strict', requirement, pid)
  await codesign(
    '--verify',
    '--strict',
    '--deep',
    '--arch',
    'arm64',
    requirement,
    bundlePath(copy.home),
  )
}

async function inspectTap(copy: Installation) {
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
    const proof = await read(join(tap, 'Identities', `${v}.signed`), 4096)
    return verifyBrewIdentity(proof.bytes, v, key)
  }
  const installed = await signed(version)
  // A normal tap refresh advances the recipe without changing the installed
  // build. Require the exact signed recipe at the tip, but never enroll its version.
  const recipe = await read(cask, 4096)
  const tip = /^ {2}version "([0-9.]+)"$/m.exec(recipe.bytes.toString())?.[1]
  requireMatch(tip && compareStableVersions(tip, version) >= 0)
  const current = tip === version ? installed : await signed(tip)
  requireMatch(recipe.bytes.equals(Buffer.from(current.cask)))
  return { tapId, cask, release: installed, tip: current.cask }
}

async function checkPrefix(prefix: string) {
  await directory(prefix)
  await directory(join(prefix, 'bin'), true)
  const brew = await regular(join(prefix, 'bin/brew'), 1024 * 1024)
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

async function receipt(copy: Installation) {
  const { home, prefix, version } = copy
  const room = join(prefix, 'Caskroom', brewToken)
  const metadata = join(room, '.metadata')
  const slot = join(room, version)
  await checkPrefix(prefix)
  const { tapId, cask, release, tip } = await inspectTap(copy)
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
  const installed = await read(join(metadata, 'INSTALL_RECEIPT.json'))
  const config = await read(join(metadata, 'config.json'))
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
  const definition = await read(join(folder, 'Casks', `${brewToken}.json`))
  requireMatch(definition.bytes.toString().trim() === '{}')

  const files = [installed, config, definition].map(({ id, bytes }) => [
    id,
    createHash('sha256').update(bytes).digest('hex'),
  ])
  return {
    cdhash: release.cdhash,
    tip,
    binding: JSON.stringify([tapId, roomId, identity(info), release.payload.toString(), files]),
  }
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

  private async inspect() {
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
    const binary = await regular(executable, 256 * 1024 ** 2)
    requireMatch(binary.mode & 0o100n)
    const { cdhash, binding, tip } = await receipt(this.copy)
    await verifyCode(this.copy, cdhash)
    const checked = await receipt(this.copy)
    requireMatch(
      checked.tip === tip &&
        checked.binding === binding &&
        app === (await directory(bundle)) &&
        identity(binary) === identity(await lstat(executable, { bigint: true })) &&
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
          identity(binary),
          binding,
        ]),
      )
      .digest('hex')
    const record = JSON.stringify({ schema: 1, version, installation }) + '\n'
    if (await absent(this.marker)) return { record, tip, marker: null }
    const marker = await read(this.marker, 512, true)
    requireMatch(marker.bytes.equals(Buffer.from(record)))
    return { record, tip, marker: marker.id }
  }

  async registered() {
    return (await this.inspect()).marker !== null
  }

  async review(confirm: (registered: boolean) => Promise<boolean>, current: () => boolean) {
    if (!current()) return
    const before = await this.inspect()
    if (!current() || !(await confirm(before.marker !== null)) || !current()) return
    const after = await this.inspect()
    requireMatch(
      current() &&
        before.record === after.record &&
        before.tip === after.tip &&
        before.marker === after.marker,
    )
    if (before.marker) await settingsFiles.remove(this.marker)
    else await settingsFiles.writeExclusive(this.marker, before.record)
  }
}
