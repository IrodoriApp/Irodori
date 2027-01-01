// The builder exports tagged objects and a pinned bottle. Setup validates
// the sealed inputs again before provisioning. Neither runs brew or Ruby.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { lstatSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import {
  brewFileIdentity,
  privateDirectory,
  readBrewFile,
  supervisorEnvironment,
} from '../../src/main/desktop-updates/homebrew/files.ts'
import { verifyBrewRuntime } from '../../src/main/desktop-updates/homebrew/runtime.ts'
import { brewRuntimePins } from '../../src/main/desktop-updates/homebrew/runtime-pins.ts'
import { contents } from './mac-brew-review.ts'

export const homebrewKeyDigest = 'ef2d2c9e0219d485df9f07fff7b037feadc36c93085be9ffefb1390f31a3de1d'
const notices = {
  'Homebrew-LICENSE.txt': 'f80329e58613ad669c0e73cb132d8060b9b2c55e339c73848068e4d1567f4627',
  'Ruby-COPYING': '4ebe48076b3ee165fbb9350aa8a9552f8043c8ed8a7edca2089133d33c1ea45f',
}
const archiveLimit = 40_000_000
const repo = '--git-dir=/opt/homebrew/.git'
type Inventory = Parameters<typeof verifyBrewRuntime>[1]

const env = {
  ...supervisorEnvironment,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_NO_REPLACE_OBJECTS: '1',
  GIT_NO_LAZY_FETCH: '1',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_ALLOW_PROTOCOL: '',
  GIT_TERMINAL_PROMPT: '0',
}
const git = (args: string[], input?: string | Buffer) =>
  execFileSync(
    '/usr/bin/git',
    ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
    {
      env,
      input,
      timeout: 120_000,
      maxBuffer: archiveLimit,
    },
  )

function outsideHomebrew(path: string) {
  assert.equal(resolve(path), path)
  assert(!/^\/opt\/homebrew(?:\/|$)/.test(path))
}

function write(directory: string, name: string, bytes: Buffer) {
  writeFileSync(join(directory, name), bytes, { flag: 'wx', mode: 0o600 })
}

// Export just the selected commit and its trees and blobs. No history,
// repository settings, taps, working copy or locally installed Ruby travel.
export function packBrew(
  inputs: string,
  target: Pick<typeof brewRuntimePins, 'brewVersion' | 'brewCommit'> = brewRuntimePins,
) {
  const { brewVersion, brewCommit } = target
  assert(/^\d+\.\d+\.\d+$/.test(brewVersion) && /^[a-f0-9]{40}$/.test(brewCommit))
  outsideHomebrew(inputs)
  const dir = lstatSync(inputs)
  assert(dir.isDirectory() && dir.uid === process.getuid!() && (dir.mode & 0o777) === 0o700)
  assert.equal(realpathSync(inputs), inputs)
  assert.equal(realpathSync('/opt/homebrew/.git'), '/opt/homebrew/.git')
  const read = (...args: string[]) =>
    git([repo, ...args])
      .toString()
      .trim()
  assert.equal(read('rev-parse', `refs/tags/${brewVersion}^{commit}`), brewCommit)
  const objects = new Set([
    brewCommit,
    read('rev-parse', `${brewCommit}^{tree}`),
    ...read('ls-tree', '-rt', '--format=%(objectname)', brewCommit).split('\n'),
  ])
  const pack = git(
    [repo, 'pack-objects', '--stdout', '--quiet'],
    [...objects].sort().join('\n') + '\n',
  )
  write(inputs, 'brew.pack', pack)
  return hash('sha256', pack)
}

async function verifiedBottle(path: string) {
  const { bytes } = await readBrewFile(path, archiveLimit)
  assert.equal(
    hash('sha256', bytes),
    brewRuntimePins.rubyDigest,
    'Unexpected portable Ruby bottle.',
  )
  return bytes
}

async function readArchives(directory: string, packDigest: string) {
  const { bytes: pack } = await readBrewFile(join(directory, 'brew.pack'), archiveLimit)
  assert.equal(hash('sha256', pack), packDigest, 'Unexpected Homebrew pack.')
  const ruby = await verifiedBottle(join(directory, 'ruby.tar.gz'))
  return { pack, ruby }
}

export async function buildRuntimeMedia(directory: string, rubyBottlePath: string) {
  outsideHomebrew(directory)
  assert.equal(await realpath(dirname(directory)), dirname(directory))
  const ruby = await verifiedBottle(rubyBottlePath)
  mkdirSync(directory, { mode: 0o700 })
  const packDigest = packBrew(directory)
  const blob = (path: string) =>
    git([repo, 'cat-file', 'blob', `${brewRuntimePins.brewCommit}:${path}`])
  write(directory, 'ruby.tar.gz', ruby)
  write(directory, 'homebrew-1.pem', blob('Library/Homebrew/api/homebrew-1.pem'))
  write(directory, 'Homebrew-LICENSE.txt', blob('LICENSE.txt'))
  const copying = `portable-ruby/${brewRuntimePins.rubyVersion}/COPYING`
  write(
    directory,
    'Ruby-COPYING',
    execFileSync('/usr/bin/tar', ['--no-mac-metadata', '-xOzf', '-', copying], {
      env: supervisorEnvironment,
      timeout: 30_000,
      input: ruby,
      maxBuffer: 16_384,
    }),
  )
  await inspectRuntimeMedia(directory, packDigest)
  return packDigest
}

// Archive expansion can leave the directory readable by other users.
// Reject writable media, redirected inputs and a changed file list.
async function mediaIdentity(directory: string) {
  const info = await lstat(directory, { bigint: true })
  assert(
    info.isDirectory() &&
      info.uid === BigInt(process.getuid!()) &&
      !(info.mode & 0o022n) &&
      (await realpath(directory)) === directory,
    'Unsafe runtime media directory.',
  )
  return `${brewFileIdentity(info)}:${info.ctimeNs}`
}

async function readRuntimeMedia(directory: string, packDigest: string) {
  const id = await mediaIdentity(directory)
  await contents(directory, ['brew.pack', 'ruby.tar.gz', 'homebrew-1.pem', ...Object.keys(notices)])
  const { bytes: key } = await readBrewFile(join(directory, 'homebrew-1.pem'), 4096)
  assert.equal(hash('sha256', key), homebrewKeyDigest, 'Unexpected Homebrew catalog key.')
  for (const [name, digest] of Object.entries(notices)) {
    const { bytes } = await readBrewFile(join(directory, name))
    assert.equal(hash('sha256', bytes), digest, 'Unexpected runtime notice.')
  }
  const archives = await readArchives(directory, packDigest)
  assert.equal(await mediaIdentity(directory), id, 'Runtime media changed.')
  return { ...archives, key }
}

export async function inspectRuntimeMedia(directory: string, packDigest: string) {
  return (await readRuntimeMedia(directory, packDigest)).key
}

export async function provisionRuntimeMedia(
  directory: string,
  prefix: string,
  inventory: Inventory,
  packDigest: string,
) {
  await provision(prefix, inventory, () => readRuntimeMedia(directory, packDigest))
}

// The legacy trial archive has its own file inventory and pinned hashes.
export async function provisionBrew(
  inputs: string,
  prefix: string,
  inventory: Inventory,
  packDigest: string,
) {
  await privateDirectory(inputs)
  await provision(prefix, inventory, () => readArchives(inputs, packDigest))
}

async function provision(
  prefix: string,
  inventory: Inventory,
  read: () => ReturnType<typeof readArchives>,
) {
  assert(process.platform === 'darwin' && process.arch === 'arm64' && process.getuid!() > 0)
  outsideHomebrew(prefix)
  const parent = await privateDirectory(dirname(prefix))
  const { brewCommit, brewVersion, rubyVersion } = brewRuntimePins
  const { pack, ruby } = await read()

  assert.equal(await privateDirectory(dirname(prefix)), parent)
  mkdirSync(prefix, { mode: 0o700 })
  const created = await privateDirectory(prefix)
  git(['-C', prefix, 'init', '-q', '--template=', '--initial-branch=main'])
  const repo = ['-C', prefix, '--git-dir=.git', '--work-tree=.']
  const local = (...args: string[]) => git([...repo, ...args])
  git([...repo, 'index-pack', '--stdin'], pack)
  writeFileSync(join(prefix, '.git/shallow'), `${brewCommit}\n`, { flag: 'wx', mode: 0o600 })
  local('update-ref', `refs/tags/${brewVersion}`, brewCommit)
  local('fsck', '--full', '--no-dangling', '--no-progress')
  local('checkout', '-q', '--detach', brewCommit)
  const vendor = join(prefix, 'Library/Homebrew/vendor')
  execFileSync('/usr/bin/tar', ['--no-mac-metadata', '-xzf', '-', '-C', vendor], {
    env: supervisorEnvironment,
    input: ruby,
    timeout: 120_000,
  })
  symlinkSync(rubyVersion, join(vendor, 'portable-ruby/current'))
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
    'Library/Taps',
  ])
    mkdirSync(join(prefix, dir), { recursive: true, mode: 0o700 })
  await verifyBrewRuntime(prefix, inventory)
  assert.equal(await privateDirectory(prefix), created)
}
