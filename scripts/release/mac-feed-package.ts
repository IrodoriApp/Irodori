// Stage a maintainer-only tool, without reading any user settings or keys.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmod, copyFile, mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { kitDigest, kitName, launcher, reviewLauncher } from './mac-feed-kit.ts'

const practice = process.argv[3] === '--practice'
assert(
  process.platform === 'darwin' &&
    process.arch === 'arm64' &&
    process.argv.length === (practice ? 4 : 3),
  'Usage on Apple Silicon: node scripts/release/mac-feed-package.ts NEW_DIRECTORY [--practice]',
)
process.umask(0o077)
const root = resolve(process.argv[2])
const folder = practice ? 'Irodori Signer Practice' : kitName
const entry = practice ? 'practice.mjs' : 'signer.mjs'
const kit = join(root, folder)
await mkdir(root)
await mkdir(kit)
for (const name of ['LICENSE', 'NOTICE']) await copyFile(name, join(kit, name))
await copyFile('node_modules/node-darwin-arm64/LICENSE', join(kit, 'Node-LICENSE'))
for (const name of ['LICENSE', 'NOTICE', 'Node-LICENSE']) await chmod(join(kit, name), 0o600)
await copyFile('node_modules/node-darwin-arm64/bin/node', join(kit, 'node'))
await build({
  entryPoints: [
    practice
      ? 'scripts/release/rehearsal/mac-feed-practice.ts'
      : 'scripts/release/mac-feed-entry.ts',
  ],
  outfile: join(kit, entry),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  define: {
    __IRODORI_BREW_TRIAL__: 'false',
    __IRODORI_FEED_PRACTICE__: JSON.stringify(practice),
  },
})
execFileSync(
  '/usr/bin/xcrun',
  [
    'swiftc',
    '-swift-version',
    '5',
    '-O',
    ...(practice ? ['-D', 'FEED_PRACTICE'] : []),
    '-target',
    'arm64-apple-macosx26.0',
    '-module-cache-path',
    join(root, 'module-cache'),
    'scripts/release/mac-feed-review.swift',
    '-o',
    join(kit, 'review'),
  ],
  { stdio: 'inherit' },
)
for (const name of ['node', 'review']) {
  await chmod(join(kit, name), 0o700)
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', join(kit, name)])
}
await chmod(join(kit, entry), 0o600)
for (const name of practice ? ['Practice.command'] : [launcher, reviewLauncher]) {
  await writeFile(
    join(kit, name),
    `#!/bin/sh
set -eu
test "$#" -eq 0
if ! test -t 0 || ! test -t 1 || ! test -t 2 || test -n "\${CI-}\${DELTA_SCRATCH_DIR-}\${NODE_OPTIONS-}"; then
  echo "Use an interactive Terminal on the signing Mac." >&2
  exit 1
fi
cd "$HOME/${folder}"
exec /usr/bin/env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin LC_ALL=C ./node "$PWD/${entry}"${name === reviewLauncher ? ' review-selected' : ''}
`,
    { flag: 'wx', mode: 0o700 },
  )
}
if (practice) console.log(`Offline practice only: ${kit}`)
else console.log(`Private signer kit: ${kit}\nKit SHA-256: ${await kitDigest(kit)}`)
