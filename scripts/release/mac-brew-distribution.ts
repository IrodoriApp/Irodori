// Offline publisher and first-install verifier. Never run tap code, Homebrew,
// the downloaded app, or anything from the supervisor kit here.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, createPrivateKey, sign, verify } from 'node:crypto'
import { constants, readFileSync } from 'node:fs'
import { copyFile, lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import {
  compareStableVersions,
  highlightsFile,
  maxDesktopFeedBytes,
  verifyDesktopArchive,
  verifyDesktopFeed,
} from '../../src/main/desktop-releases.ts'
import {
  brewFile,
  readBrewFile,
  verifySupervisor,
} from '../../src/main/desktop-update-brew-files.ts'
import { trialVersions } from '../../src/main/desktop-update-brew-layout.ts'
import {
  brewApp,
  brewTap,
  brewToken,
  brewUpgradePayload,
  checkSupervisorPins,
  codeRequirement,
  eligibleBrewVersion,
  enrollmentKey,
  supervisorFiles,
  verifyBrewIdentity,
} from '../../src/main/desktop-update-brew-proof.ts'
import {
  brewCommit,
  brewVersion,
  brewWrapperHash,
  offlineCurl,
  rubyExecutableHash,
  rubyVersion,
} from '../../src/main/desktop-update-brew-runtime-pins.ts'
import { checkBrewArchive } from '../../src/main/desktop-update-download.ts'
import {
  desktopUpdateSource,
  type DesktopUpdateConfig,
} from '../../src/main/desktop-update-source.ts'
import { desktopHistory } from './desktop-highlights.ts'
import { pageFiles, stagePages } from './desktop-pages.ts'
import { firstInstallPreflight } from './mac-brew-first-install.ts'

const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
const bytes = async (path: string, limit = 4096) => (await readBrewFile(path, limit)).bytes
const json = async (path: string, limit?: number) =>
  JSON.parse((await bytes(path, limit)).toString())
const recipe = `Casks/${brewToken}.rb`
const proofName = 'first-install.signed'
const feedName = 'desktop-v1.signed'
const attributes = 'Casks/*.rb text eol=lf\nIdentities/*.signed binary\nUpgrades/*.sig binary\n'
async function checkEmpty(path: string) {
  const file = await lstat(path)
  assert(
    file.isFile() &&
      file.uid === process.getuid!() &&
      file.size === 0 &&
      file.nlink === 1 &&
      (file.mode & 0o7777) === 0o600,
  )
}

async function contents(root: string, expected: readonly string[]) {
  const entries = await readdir(root, { withFileTypes: true })
  assert(
    entries.every((entry) => entry.isFile() || entry.isDirectory()),
    'Unexpected link or special file.',
  )
  assert.deepEqual(
    entries.map((entry) => entry.name).sort(),
    [...expected].sort(),
    'Unexpected staging contents.',
  )
}

const run = (tool: string, ...args: string[]) =>
  execFileSync(tool, args, {
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C' },
    timeout: 120_000,
    maxBuffer: 16384,
  }).trim()

function inventory(path: string, ...args: string[]) {
  const result = run(
    '/usr/bin/python3',
    '-IB',
    join(import.meta.dirname, 'mac-brew-inventory.py'),
    path,
    ...args,
  )
  assert.match(result, /^[1-9]\d{0,4}:[a-f0-9]{64}$/)
  return result
}

async function review(trust: string, input: string, version: string, staged?: string) {
  assert(eligibleBrewVersion(version), 'Not a managed release version.')
  const config: DesktopUpdateConfig = await json(join(trust, 'desktop.json'))
  const { keys, minimumRevision } = desktopUpdateSource(config)
  const key = (await bytes(join(trust, 'enrollment.der'), 44)).toString('base64')
  const signer = enrollmentKey(key, config)
  const pins = await json(join(trust, 'pins.json'))
  assert.deepEqual(Object.keys(pins).sort(), ['hashes', 'key'], 'Expected non-trial pins.')
  assert.equal(pins.key, key)
  checkSupervisorPins(pins.hashes)
  const wire = await bytes(
    staged ? join(staged, 'pages/updates', feedName) : join(input, feedName),
    maxDesktopFeedBytes,
  )
  const feed = verifyDesktopFeed(wire, keys, minimumRevision)
  const { revision, issuedAt, expiresAt, history, builds } = feed
  assert(
    !history.some((entry) => trialVersions.includes(entry.version)),
    'Trial history is not a release.',
  )
  const build = builds.find((b) => b.platform === 'darwin' && b.version === version)
  assert(build, 'Missing Apple Silicon ZIP.')
  checkBrewArchive(build)
  assert(
    !builds.some((b) => b.platform === 'darwin' && compareStableVersions(b.version, version) > 0),
    'The tap must point to the newest Mac build.',
  )
  const tap = staged ? join(staged, 'homebrew-irodori') : join(input, 'tap')
  const files = new Map<string, Buffer>()
  const identities = new Map<string, ReturnType<typeof verifyBrewIdentity>>()
  for (const name of (await readdir(join(tap, 'Identities'))).sort()) {
    const v = name.replace(/\.signed$/, '')
    assert(
      name === `${v}.signed` && eligibleBrewVersion(v) && compareStableVersions(v, version) <= 0,
    )
    assert(
      history.some((entry) => entry.version === v),
      'Unknown release identity.',
    )
    const path = `Identities/${name}`
    const proof = await bytes(join(tap, path))
    const identity = verifyBrewIdentity(proof, v, key)
    const listed = builds.find((b) => b.platform === 'darwin' && b.version === v)
    if (listed) assert.equal(listed.sha256, identity.sha256, 'ZIP and identity disagree.')
    identities.set(v, identity)
    files.set(path, proof)
  }
  const target = identities.get(version)
  assert(target, 'Missing signed target identity.')
  assert.deepEqual(await readdir(join(tap, 'Casks')), [`${brewToken}.rb`])
  const cask = await bytes(join(tap, recipe))
  assert(cask.equals(Buffer.from(target.cask)), 'Unexpected cask bytes.')
  files.set(recipe, cask)
  const discovery = { revision, issuedAt, expiresAt, digest: digest(wire) }
  const upgrades = await readdir(join(tap, 'Upgrades')).catch((error) => {
    if (error.code !== 'ENOENT') throw error
    return []
  })
  for (const name of upgrades.sort()) {
    const installed = name.split('-')[0]
    const from = identities.get(installed)
    assert(from && name === `${installed}-${version}.sig`, 'Unexpected upgrade authorization.')
    const payload = brewUpgradePayload({ ...discovery, installed }, build, from, target, Date.now())
    const path = `Upgrades/${name}`
    const signature = await bytes(join(tap, path), 64)
    assert(verify(null, payload, signer, signature), 'Invalid or stale upgrade authorization.')
    files.set(path, signature)
  }
  const kit = staged ? join(staged, 'first-install/supervisor') : join(input, 'kit')
  if (staged) {
    await contents(staged, ['first-install', 'homebrew-irodori', 'pages'])
    await contents(join(staged, 'pages'), [...Object.keys(pageFiles), 'updates'])
    for (const [name, text] of Object.entries(pageFiles)) {
      const path = join(staged, 'pages', name)
      if (text) assert((await bytes(path)).equals(Buffer.from(text)), 'Changed Pages content.')
      else await checkEmpty(path)
    }
    await contents(join(staged, 'pages/updates'), [feedName])
    await contents(tap, [
      '.gitattributes',
      'Casks',
      'Identities',
      ...(upgrades.length ? ['Upgrades'] : []),
    ])
    assert.equal((await bytes(join(tap, '.gitattributes'))).toString(), attributes)
    await contents(join(staged, 'first-install'), ['supervisor', proofName])
    await contents(kit, [...supervisorFiles, 'offline.curlrc', 'owner.lock'])
    const curl = await readBrewFile(join(kit, 'offline.curlrc'), 64, true)
    assert(curl.bytes.equals(Buffer.from(offlineCurl)), 'Unexpected supervisor curl policy.')
    await checkEmpty(join(kit, 'owner.lock'))
  }
  await verifySupervisor(kit, pins.hashes)
  for (const file of ['node', 'irodori-brew'])
    run('/usr/bin/codesign', '--verify', '--strict', '--arch', 'arm64', join(kit, file))
  const archive = join(input, basename(build.url))
  const file = await verifyDesktopArchive(archive, build)
  const tree = inventory(archive, '--zip')
  const checked = await brewFile(archive, build.size)
  assert(
    file.dev === checked.dev && file.ino === checked.ino && file.ctimeNs === checked.ctimeNs,
    'Archive changed during inspection.',
  )
  if (!staged) {
    // Compare the audited extraction with *these* ZIP bytes, not just an
    // unrelated signed app beside it. Never extract a downloaded ZIP here.
    const bundle = join(input, 'unpacked', brewApp)
    run(
      '/usr/bin/codesign',
      '--verify',
      '--deep',
      '--strict',
      '--arch',
      'arm64',
      codeRequirement(version, target.cdhash),
      bundle,
    )
    assert.equal(inventory(bundle), tree, 'ZIP and extracted bundle differ.')
    const module = join(bundle, 'Contents/Resources/app')
    assert.deepEqual(
      await json(join(module, 'out/main/homebrew-admission.json'), 1024),
      { protocol: 1, ...pins, discovery: config },
      'Wrong supervisor or discovery policy.',
    )
    const changelog = await readFile('CHANGELOG.md', 'utf8')
    assert.deepEqual(history, desktopHistory(changelog, history.at(-1)!.version))
    assert.deepEqual(await json(join(module, highlightsFile), maxDesktopFeedBytes), {
      schema: 1,
      notice: feed.notice,
      history: desktopHistory(changelog, version),
    })
    for (const other of builds)
      if (other !== build) await verifyDesktopArchive(join(input, basename(other.url)), other)
  }
  const record = {
    schema: 'irodori-brew-first-install-v1',
    tap: brewTap,
    version,
    discovery,
    config,
    url: build.url,
    sha256: build.sha256,
    size: build.size,
    cdhash: target.cdhash,
    inventory: tree,
    supervisor: pins,
    runtime: { brewVersion, brewCommit, brewWrapperHash, rubyVersion, rubyExecutableHash },
    files: Object.fromEntries([...files].map(([path, data]) => [path, digest(data)])),
  }
  const payload = Buffer.from(JSON.stringify(record))
  assert(payload.length <= maxDesktopFeedBytes - 64)
  assert(Date.now() < expiresAt, 'Expired during review.')
  return { payload, signer, files, wire, kit, record, feed, build }
}

type Review = Awaited<ReturnType<typeof review>>

function authenticate({ signer, payload }: Review, proof: Buffer) {
  assert(
    proof.subarray(64).equals(payload) && verify(null, payload, signer, proof.subarray(0, 64)),
    'First-install proof does not match this review.',
  )
}

async function stage(output: string, result: Review, proof: Buffer) {
  const { files, wire, kit, record } = result
  const setup = join(output, 'first-install')
  const supervisor = join(setup, 'supervisor')
  const tap = join(output, 'homebrew-irodori')
  await mkdir(output, { mode: 0o700 })
  await mkdir(setup)
  await mkdir(supervisor)
  for (const file of supervisorFiles)
    await copyFile(join(kit, file), join(supervisor, file), constants.COPYFILE_EXCL)
  await verifySupervisor(supervisor, record.supervisor.hashes)
  await writeFile(join(supervisor, 'owner.lock'), '', { flag: 'wx' })
  await writeFile(join(supervisor, 'offline.curlrc'), offlineCurl, { flag: 'wx' })
  await mkdir(tap)
  for (const dir of ['Casks', 'Identities']) await mkdir(join(tap, dir))
  if ([...files.keys()].some((path) => path.startsWith('Upgrades/')))
    await mkdir(join(tap, 'Upgrades'))
  await writeFile(join(tap, '.gitattributes'), attributes, { flag: 'wx' })
  for (const [path, data] of files) await writeFile(join(tap, path), data, { flag: 'wx' })
  await stagePages(join(output, 'pages'), wire)
  // This is the completion marker. Partial trees are never valid handoffs.
  await writeFile(join(setup, proofName), proof, { flag: 'wx' })
}

process.umask(0o077)
const [action, policy, source, version, extra, current, ...rest] = process.argv.slice(2)
if (
  !policy ||
  !source ||
  !version ||
  rest.length ||
  !['review', 'sign', 'stage', 'verify', 'preflight'].includes(action) ||
  (action === 'preflight' ? !current : current !== undefined) ||
  (action === 'review' ? extra !== undefined : !extra)
)
  throw Error(
    'Usage: node scripts/release/mac-brew-distribution.ts review|sign|stage|verify|preflight TRUST INPUT VERSION [REVIEW_SHA256|NEW_DIRECTORY|STAGED_DIRECTORY] [CURRENT_VERSION|new]',
  )
assert(process.platform === 'darwin' && process.arch === 'arm64' && process.getuid!() > 0)
const input = resolve(source)
const staged = action === 'verify' || action === 'preflight' ? resolve(extra) : undefined
const result = await review(resolve(policy), input, version, staged)
const { record, payload } = result
const hash = digest(payload)
const proof = staged ? join(staged, 'first-install', proofName) : join(input, proofName)
if (action === 'review') {
  console.log(JSON.stringify(record, null, 2))
  console.log(`Review SHA-256: ${hash}`)
} else if (action === 'sign') {
  assert.equal(hash, extra, 'Review changed. Do not sign.')
  const signer = createPrivateKey(readFileSync(0))
  assert.equal(signer.asymmetricKeyType, 'ed25519')
  const signed = Buffer.concat([sign(null, payload, signer), payload])
  authenticate(result, signed)
  await writeFile(proof, signed, { flag: 'wx' })
  console.log(`Signed first-install review ${hash}.`)
} else {
  const signed = await bytes(proof, maxDesktopFeedBytes)
  authenticate(result, signed)
  if (staged) {
    console.log(`Verified ${version}, ${record.inventory}, revision ${record.discovery.revision}.`)
    if (action === 'preflight') {
      const plan = await firstInstallPreflight(
        result.feed,
        result.build,
        record.discovery.digest,
        current,
      )
      console.log(JSON.stringify(plan, null, 2))
      console.log('Review only. No tap, trust, installation, registration or launch performed.')
    }
  } else {
    await stage(resolve(extra), result, signed)
    console.log(
      `Staged ${version}, revision ${record.discovery.revision}. Nothing published or installed.`,
    )
  }
}
