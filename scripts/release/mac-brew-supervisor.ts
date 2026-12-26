// Build a standalone kit in a NEW staging directory. Never provision a
// user's profile or invoke Homebrew. Keep it separate from the public ZIP.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chmod, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { resolve, join } from 'node:path'
import { build } from 'esbuild'
import { enrollmentKey, supervisorFiles } from '../../src/main/desktop-update-brew-proof.ts'
import { offlineCurl } from '../../src/main/desktop-update-brew-runtime-pins.ts'
import { desktopUpdateSource } from '../../src/main/desktop-update-source.ts'

const [config, pin, output, mode] = process.argv.slice(2)
const trial = mode === '--trial'
assert(
  output &&
    process.argv.length === (trial ? 6 : 5) &&
    process.platform === 'darwin' &&
    process.arch === 'arm64',
  'Usage: node scripts/release/mac-brew-supervisor.ts DESKTOP.json PUBLIC.der NEW_DIRECTORY [--trial]',
)
const policy = JSON.parse(await readFile(config, 'utf8'))
desktopUpdateSource(policy)
const key = await readFile(pin, 'base64')
enrollmentKey(key, policy)
const destination = resolve(output)
const target = resolve('artifacts/brew-supervisor-build')
const cargoHome = resolve(process.env.CARGO_HOME ?? join(homedir(), '.cargo'))
await mkdir(destination, { mode: 0o700 })
execFileSync(
  'cargo',
  [
    'build',
    '--locked',
    '--offline',
    '--release',
    '--features',
    trial ? 'mac-trial' : 'mac-supervisor',
    '--manifest-path',
    'native/irodori-update-helper/Cargo.toml',
    '--target-dir',
    target,
    '--bin',
    'irodori-brew',
  ],
  {
    stdio: 'inherit',
    env: {
      ...process.env,
      MACOSX_DEPLOYMENT_TARGET: '26.0',
      CARGO_ENCODED_RUSTFLAGS: [
        `--remap-path-prefix=${cargoHome}=/cargo`,
        `--remap-path-prefix=${process.cwd()}=/irodori`,
      ].join('\x1f'),
    },
  },
)
const native = await readFile(join(target, 'release/irodori-brew'))
assert(
  !native.includes(cargoHome) &&
    !native.includes(process.cwd()) &&
    !native.includes(`${homedir()}/`),
  'Supervisor contains a build-machine path.',
)
await copyFile(join(target, 'release/irodori-brew'), join(destination, 'irodori-brew'))
await copyFile('node_modules/node-darwin-arm64/bin/node', join(destination, 'node'))
await build({
  entryPoints: ['src/main/desktop-update-brew-worker.ts'],
  platform: 'node',
  bundle: true,
  target: 'node24',
  format: 'esm',
  outfile: join(destination, 'owner.mjs'),
  define: {
    __IRODORI_HOMEBREW_PUBLIC_KEY__: JSON.stringify(key),
    __IRODORI_BREW_TRIAL__: JSON.stringify(trial),
    __IRODORI_PRIVATE_BREW_SHARED__: JSON.stringify(!trial),
    // Part of the separately pinned owner; never run code from the new ZIP.
    __IRODORI_INVENTORY__: JSON.stringify(
      trial ? null : await readFile('scripts/release/mac-brew-inventory.py', 'utf8'),
    ),
  },
})
const hashes: Record<string, string> = {}
for (const name of supervisorFiles) {
  const path = join(destination, name)
  await chmod(path, name === 'owner.mjs' ? 0o600 : 0o700)
  if (name !== 'owner.mjs') execFileSync('/usr/bin/codesign', ['--verify', '--strict', path])
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  hashes[name] = hash.digest('hex')
}
await writeFile(join(destination, 'owner.lock'), '', { mode: 0o600, flag: 'wx' })
await writeFile(join(destination, 'offline.curlrc'), offlineCurl, {
  mode: 0o600,
  flag: 'wx',
})
await writeFile(
  join(destination, 'pins.json'),
  JSON.stringify({ key, hashes, ...(trial && { trial }) }),
  {
    mode: 0o600,
    flag: 'wx',
  },
)
console.log('Private supervisor staged for review. Not installed or activated.')
