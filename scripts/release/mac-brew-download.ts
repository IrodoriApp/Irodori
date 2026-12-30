import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { lstat, mkdtemp, readFile, realpath, rm, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import { verifyDesktopFeed } from '../../src/main/desktop-updates/discovery/releases.ts'
import {
  checkBrewArchive,
  stageBrewDownload,
} from '../../src/main/desktop-updates/homebrew/download.ts'
import {
  desktopUpdateSource,
  type DesktopUpdateConfig,
} from '../../src/main/desktop-updates/discovery/source.ts'

/** Qualify an explicit transport sample, not the next version to install. */
export function verifyBrewBuild(bytes: Uint8Array, config: DesktopUpdateConfig, version: string) {
  const { keys, minimumRevision } = desktopUpdateSource(config)
  const { builds } = verifyDesktopFeed(bytes, keys, minimumRevision)
  const build = builds.find((b) => b.platform === 'darwin' && b.version === version)
  assert.ok(build, 'No matching Apple Silicon ZIP.')
  checkBrewArchive(build)
  return build
}

// Explicit maintainer action, never invoked by discovery or by an installed app.
// Exercise the real cache contract without installing or opening a release.
if (import.meta.main) {
  const [, , feed, config, version] = process.argv
  assert.ok(
    feed && config && version && process.argv.length === 5,
    'Usage: node scripts/release/mac-brew-download.ts FEED PUBLIC_CONFIG.json VERSION',
  )
  assert.ok(process.platform === 'darwin' && process.arch === 'arm64')
  assert.ok(process.getuid!() !== 0 && process.getuid!() === process.geteuid!())
  const bytes = await readFile(feed)
  const trust = JSON.parse(await readFile(config, 'utf8'))
  const build = verifyBrewBuild(bytes, trust, version)
  const scratch = await realpath(process.env.DELTA_SCRATCH_DIR!)
  const dir = await lstat(scratch)
  assert.ok(dir.isDirectory() && dir.uid === process.getuid!() && !(dir.mode & 0o022))
  const space = await statfs(scratch)
  assert.ok(space.bavail * space.bsize >= build.size + 1024 ** 3)
  const root = await mkdtemp(join(scratch, 'brew-download-'))
  const probe = (action: 'prepare' | 'fetch') =>
    execFileSync(
      '/opt/homebrew/bin/python3.12',
      ['-IB', join(import.meta.dirname, 'mac-brew-probe.py'), action],
      {
        cwd: root,
        env: { DELTA_SCRATCH_DIR: scratch, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
        input: JSON.stringify(build),
        stdio: ['pipe', 'inherit', 'inherit'],
      },
    )
  try {
    probe('prepare')
    const downloads = join(root, 'cache/downloads')
    const start = performance.now()
    await stageBrewDownload(build, downloads, new AbortController().signal, () => {})
    console.log(`Verified ${build.size} bytes in ${Math.round(performance.now() - start)} ms.`)
    verifyBrewBuild(bytes, trust, version)
    probe('fetch')
  } finally {
    await rm(root, { recursive: true })
  }
}
