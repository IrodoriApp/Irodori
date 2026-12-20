// Build a standalone kit in a NEW staging directory. Never provision a
// user's profile or invoke Homebrew. Keep it separate from the public ZIP.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chmod, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { build } from 'esbuild'
import { enrollmentKey } from '../../src/main/desktop-update-brew-proof.ts'
import { desktopUpdateSource } from '../../src/main/desktop-update-source.ts'

const [config, pin, output] = process.argv.slice(2)
assert(
  output && process.argv.length === 5 && process.platform === 'darwin' && process.arch === 'arm64',
  'Usage: node scripts/release/mac-brew-supervisor.ts DESKTOP.json PUBLIC.der NEW_DIRECTORY',
)
const policy = JSON.parse(await readFile(config, 'utf8'))
desktopUpdateSource(policy)
const key = await readFile(pin, 'base64')
enrollmentKey(key, policy)
const destination = resolve(output)
const target = resolve('artifacts/brew-supervisor-build')
await mkdir(destination, { mode: 0o700 })
execFileSync(
  'cargo',
  [
    'build',
    '--locked',
    '--offline',
    '--release',
    '--features',
    'mac-supervisor',
    '--manifest-path',
    'native/irodori-update-helper/Cargo.toml',
    '--target-dir',
    target,
    '--bin',
    'irodori-brew',
  ],
  { stdio: 'inherit' },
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
  define: { __IRODORI_HOMEBREW_PUBLIC_KEY__: JSON.stringify(key) },
})
const hashes: Record<string, string> = {}
for (const name of ['node', 'owner.mjs', 'irodori-brew']) {
  const path = join(destination, name)
  await chmod(path, name === 'owner.mjs' ? 0o600 : 0o700)
  if (name !== 'owner.mjs') execFileSync('/usr/bin/codesign', ['--verify', '--strict', path])
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  hashes[name] = hash.digest('hex')
}
await writeFile(join(destination, 'owner.lock'), '', { mode: 0o600, flag: 'wx' })
await writeFile(join(destination, 'offline.curlrc'), 'proto = "-all"\n', {
  mode: 0o600,
  flag: 'wx',
})
await writeFile(join(destination, 'pins.json'), JSON.stringify({ key, hashes }), {
  mode: 0o600,
  flag: 'wx',
})
console.log('Private supervisor staged for review. Not installed or activated.')
