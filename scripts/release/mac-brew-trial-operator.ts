// Bundled separately from the editor. This operator can install the first
// cask in a fresh trial, but cannot enroll, start or upgrade an editor.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, verify } from 'node:crypto'
import {
  chmodSync,
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statfsSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, join } from 'node:path'
import {
  desktopAsset,
  verifyDesktopArchive,
  verifyDesktopFeed,
} from '../../src/main/desktop-releases'
import {
  brewFile,
  inspectInstalledBrewCopy,
  readBrewFile,
} from '../../src/main/desktop-update-brew'
import {
  supervisorEnvironment,
  supervisorRoot,
  verifyAdmissionProtocol,
  verifySupervisor,
  type SupervisorPins,
} from '../../src/main/desktop-update-brew-channel'
import {
  brewCache,
  brewLock,
  brewQuarantine,
  privateDirectory,
} from '../../src/main/desktop-update-brew-installer'
import { brewLayout, trialVersions } from '../../src/main/desktop-update-brew-layout'
import {
  brewApp,
  brewAppDirectory,
  brewTap,
  brewToken,
  brewUpgradePayload,
  enrollmentKey,
  verifyBrewIdentity,
} from '../../src/main/desktop-update-brew-proof'
import { prepareBrew } from '../../src/main/desktop-update-brew-runtime'
import { trialRequest } from '../../src/main/desktop-update-brew-trial'
import { brewArchiveFilename, maxBrewArchiveBytes } from '../../src/main/desktop-update-download'
import {
  desktopUpdateSource,
  fetchDesktopFeed,
  type DesktopUpdateConfig,
} from '../../src/main/desktop-update-source'
import { DesktopUpdateStore } from '../../src/main/desktop-update-store'
import { editorEvidence } from '../../tests/desktop-update-data.helpers'
import { brewCommit, catalog, hashedInputs, rubyDigest } from './mac-brew-trial-inputs'

declare const __TRIAL_PINS__: { key: string; hashes: SupervisorPins; trial: true }
declare const __TRIAL_CONFIG__: DesktopUpdateConfig
declare const __TRIAL_HASHES__: Record<string, string>

const home = import.meta.dirname
const prefix = join(home, 'prefix')
const profile = join(home, 'Library/Application Support/Irodori')
const root = supervisorRoot(profile)
const inputs = join(home, 'inputs')
const cache = brewCache(profile)
const apps = join(home, 'Applications', brewAppDirectory)
const bundle = join(apps, brewApp)
const tap = join(prefix, 'Library/Taps/vaclavklima/homebrew-irodori')
const recipe = `Casks/${brewToken}.rb`
const item = `${brewTap}/${brewToken}`
const { key, hashes } = __TRIAL_PINS__
const signer = enrollmentKey(key, __TRIAL_CONFIG__)
const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
const archive = (v: string) => join(inputs, basename(desktopAsset(v, 'darwin').url))
const absent = (path: string) =>
  assert(!lstatSync(path, { throwIfNoEntry: false }), `Occupied: ${path}`)
const copy = (src: string, dst: string) => copyFileSync(src, dst, constants.COPYFILE_EXCL)
const env = {
  ...supervisorEnvironment,
  HOME: home,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_ALLOW_PROTOCOL: '',
  GIT_TERMINAL_PROMPT: '0',
  GIT_NO_REPLACE_OBJECTS: '1',
  GIT_EDITOR: 'true',
}
function run(cmd: string, args: string[], input?: Buffer) {
  return execFileSync(cmd, args, {
    cwd: home,
    env,
    input,
    encoding: 'utf8',
    timeout: 120_000,
  }).trim()
}
const git = (dir: string, ...args: string[]) => run('/usr/bin/git', ['-C', dir, ...args])
const identity = (v: string) =>
  verifyBrewIdentity(readFileSync(join(inputs, v, `Identities/${v}.signed`)), v, key)

async function check() {
  assert.equal(process.platform, 'darwin')
  assert.equal(process.arch, 'arm64')
  assert.equal(process.execPath, join(root, 'node'))
  assert.equal(basename(home), 'IrodoriTrial')
  assert.equal(run('/usr/sbin/spctl', ['--status']), 'assessments enabled')
  assert.match(run('/usr/bin/sw_vers', ['-productVersion']), /^27\./)
  for (const dir of [home, profile, inputs, join(home, 'Photos')]) await privateDirectory(dir)
  await verifySupervisor(root, hashes)
  for (const name of hashedInputs) {
    const { bytes } = await readBrewFile(join(home, name), 40_000_000)
    assert.equal(digest(bytes), __TRIAL_HASHES__[name], name)
  }
  assert.equal(
    digest((await readBrewFile(join(inputs, 'ruby.tar.gz'), 40_000_000)).bytes),
    rubyDigest,
  )
  const { keys, minimumRevision } = desktopUpdateSource(__TRIAL_CONFIG__)
  for (const [index, version] of trialVersions.entries()) {
    const to = identity(version)
    assert.equal(readFileSync(join(inputs, version, recipe), 'utf8'), to.cask)
    const installed = trialVersions[index - 1]
    if (!installed) {
      const file = archive(version)
      await brewFile(file, maxBrewArchiveBytes, true)
      assert.equal(run('/usr/bin/shasum', ['-a', '256', file]).slice(0, 64), to.sha256)
      continue
    }
    const request = trialRequest(home, installed)
    const bytes = await fetchDesktopFeed(AbortSignal.timeout(10_000), request)
    const feed = verifyDesktopFeed(bytes, keys, minimumRevision)
    assert.equal(feed.revision, index)
    assert.equal(feed.builds.length, 1)
    const [build] = feed.builds
    const { revision, issuedAt, expiresAt } = feed
    const payload = brewUpgradePayload(
      { installed, revision, issuedAt, expiresAt, digest: digest(bytes) },
      build,
      identity(installed),
      to,
      Date.now(),
    )
    assert(
      verify(
        null,
        payload,
        signer,
        readFileSync(join(inputs, version, `Upgrades/${installed}-${version}.sig`)),
      ),
    )
    await verifyDesktopArchive(archive(version), build)
    console.log(`Verified ${installed} → ${version}, expires ${new Date(expiresAt).toISOString()}`)
  }
}

function installRuntime() {
  for (const path of [
    prefix,
    join(home, 'Applications'),
    cache,
    join(root, 'xdg'),
    join(profile, 'homebrew-enrollment.json'),
    brewLock(profile),
  ])
    absent(path)
  assert.deepEqual(readdirSync(profile), ['homebrew-supervisor'])
  assert.deepEqual(readdirSync(join(home, 'Photos')).sort(), ['alpine-lake.jpg', 'sony-zv1.ARW'])
  const free = statfsSync(home)
  assert(free.bsize * free.bavail > 10 * 1024 ** 3, 'Need 10 GiB free after unpacking.')
  absent(join(home, 'setup-cache'))
  absent(join(home, 'baseline.json'))
  assert.deepEqual(readdirSync(root).sort(), [
    'irodori-brew',
    'node',
    'offline.curlrc',
    'owner.lock',
    'owner.mjs',
    'pins.json',
  ])
  assert.equal(lstatSync(join(root, 'owner.lock')).size, 0)
  mkdirSync(prefix)
  git(prefix, 'init', '-q', '--template=', '--initial-branch=main')
  run(
    '/usr/bin/git',
    ['-C', prefix, 'index-pack', '--stdin'],
    readFileSync(join(inputs, 'brew.pack')),
  )
  writeFileSync(join(prefix, '.git/shallow'), `${brewCommit}\n`, { flag: 'wx' })
  git(prefix, 'update-ref', 'refs/tags/7.0.18', brewCommit)
  git(prefix, 'fsck', '--full', '--no-dangling', '--no-progress')
  git(prefix, 'checkout', '-q', '--detach', brewCommit)
  const vendor = join(prefix, 'Library/Homebrew/vendor')
  run('/usr/bin/tar', ['-xzf', join(inputs, 'ruby.tar.gz'), '-C', vendor])
  symlinkSync('4.0.10', join(vendor, 'portable-ruby/current'))
  for (const dir of [
    'Cellar',
    'Caskroom',
    'var/homebrew/locks',
    'etc/homebrew',
    'opt',
    'sbin',
    'lib',
    'share/man',
    'include',
    'var/homebrew/linked',
  ])
    mkdirSync(join(prefix, dir), { recursive: true })
  for (const dir of [
    apps,
    join(cache, 'api/internal'),
    join(cache, 'Cask'),
    join(cache, 'downloads'),
    join(root, 'xdg/homebrew'),
    join(tap, 'Casks'),
    join(tap, 'Identities'),
    join(tap, 'Upgrades'),
  ])
    mkdirSync(dir, { recursive: true })
  copy(join(inputs, catalog), join(cache, 'api/internal', catalog))
  git(tap, 'init', '-q', '--template=', '--initial-branch=main')
  writeFileSync(join(root, 'xdg/homebrew/trust.json'), JSON.stringify({ trustedcasks: [item] }), {
    flag: 'wx',
  })
}

// Keep the tap inode stable: it is part of the registration binding.
function publishRecipe(index: number) {
  const version = trialVersions[index]
  const previous = trialVersions[index - 1]
  const rb = join(tap, recipe)
  if (previous) assert.equal(readFileSync(rb, 'utf8'), identity(previous).cask)
  else absent(rb)
  for (const name of [
    `Identities/${version}.signed`,
    ...(previous ? [`Upgrades/${previous}-${version}.sig`] : []),
  ])
    copy(join(inputs, version, name), join(tap, name))
  writeFileSync(`${rb}.next`, identity(version).cask, { flag: 'wx' })
  renameSync(`${rb}.next`, rb)
  git(tap, 'add', '--', 'Casks', 'Identities', 'Upgrades')
  git(
    tap,
    '-c',
    'user.name=Private trial',
    '-c',
    'user.email=trial@localhost.invalid',
    'commit',
    '-qm',
    `Stage ${version}`,
  )
}

async function inspect(version: string) {
  const installed = await inspectInstalledBrewCopy({ home, prefix, key, version })
  assert.equal(installed.release.cdhash, identity(version).cdhash)
  await brewQuarantine(bundle)
  await verifyAdmissionProtocol(root, bundle, key)
  const inventory = run('/usr/bin/python3', [
    '-IB',
    join(inputs, 'inventory.py'),
    bundle,
    '--installed',
  ])
  assert.equal(inventory, __TRIAL_HASHES__[version])
  console.log(`Verified installed ${version}, receipt, seal, quarantine and inventory ${inventory}`)
}

async function setup() {
  installRuntime()
  publishRecipe(0)
  const version = trialVersions[0]
  const cached = join(cache, 'downloads', brewArchiveFilename(desktopAsset(version, 'darwin').url))
  copy(archive(version), cached)
  chmodSync(cached, 0o600)
  const runtime = await prepareBrew(home, prefix, cache, AbortSignal.timeout(60_000))
  const cachedHash = run('/usr/bin/shasum', ['-a', '256', cached]).slice(0, 64)
  assert.equal(cachedHash, identity(version).sha256)
  execFileSync(
    join(prefix, 'bin/brew'),
    ['install', '--cask', '--yes', '--require-sha', `--appdir=${apps}`, item],
    {
      cwd: root,
      env: runtime,
      timeout: 180_000,
      stdio: ['ignore', 'inherit', 'inherit'],
    },
  )
  await inspect(version)
  // Keep the first installation cache for inspection outside the owner's
  // exclusive pending slot. Never delete or consume a user's cache.
  const initial = join(home, 'setup-cache')
  mkdirSync(initial)
  for (const name of ['downloads', 'Cask']) renameSync(join(cache, name), join(initial, name))
  mkdirSync(join(cache, 'Cask'))
  publishRecipe(1)
  await inspect(version)
  console.log(`Not registered or launched. Await operator review: ${bundle}`)
}

async function completed(index: number) {
  const version = trialVersions[index]
  absent(brewLock(profile))
  for (const name of [
    'transaction',
    'transaction.next',
    'data.guard',
    'cask.running',
    'previous.app',
    'previous.receipt',
    'cleanup-0',
    'cleanup-1',
    'admission.sock',
  ])
    absent(join(root, name))
  absent(join(cache, 'downloads'))
  assert.deepEqual(readdirSync(join(cache, 'Cask')), [])
  const state = new DesktopUpdateStore(profile)
  await state.open()
  assert.equal(state.current.lastLaunch, version)
  const registration = await readBrewFile(join(profile, 'homebrew-enrollment.json'), 512, true)
  assert.equal(JSON.parse(registration.bytes.toString()).version, version)
  await inspect(version)
}

process.umask(0o077)
const action = process.argv[2]
assert.equal(process.argv.length, 3)
assert(['check', 'setup-trusted-cask', 'baseline', 'next', 'report'].includes(action))
if (action !== 'check') assert.equal(brewLayout().home, home)
await check()
if (action === 'setup-trusted-cask') await setup()
if (action === 'next') {
  await readBrewFile(join(home, 'baseline.json'), 4096, true)
  await completed(1)
  publishRecipe(2)
  console.log('Second recipe ready. Check for updates in the running trial editor.')
}
if (action === 'baseline' || action === 'report') {
  await completed(action === 'baseline' ? 0 : 2)
  absent(join(profile, 'SingletonLock'))
  const record = join(home, 'baseline.json')
  const evidence = editorEvidence(profile, join(home, 'Photos'))
  assert.equal(evidence.mode, 'editor')
  assert.equal(evidence.active, 'sony-zv1.ARW')
  assert.deepEqual(evidence.selected, [evidence.active])
  assert.equal(evidence.preview, 'sdr')
  assert.equal(evidence.checkpoints, 1)
  assert(
    Number(evidence.snapshots[1]) >= 3 &&
      Number(evidence.cursors[1]) < Number(evidence.snapshots[1]) - 1,
  )
  if (action === 'baseline') writeFileSync(record, JSON.stringify(evidence), { flag: 'wx' })
  else
    assert.deepEqual(
      evidence,
      JSON.parse((await readBrewFile(record, 4096, true)).bytes.toString()),
    )
  console.log(action, evidence)
}
