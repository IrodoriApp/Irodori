// Only an explicit local operator action builds. Nothing in a remote job
// chooses an executable, checkout, build flag, path or test to run.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { acquireInvocationLock } from '../verification-runner.mjs'

export async function buildCandidate(
  root: string,
  platform: 'darwin' | 'linux',
  archive: string,
  cache: string,
) {
  assert((await realpath(cache)) === cache, 'Use an existing, canonical source cache.')
  const mac = platform === 'darwin'
  const python = mac ? 'python3.12' : 'python3'
  const build = join(root, 'build')
  const download = join(root, 'download')
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    CARGO_HOME: process.env.CARGO_HOME,
    CARGO_NET_OFFLINE: 'true',
    npm_config_offline: 'true',
    IRODORI_LINUX_SOURCE_CACHE: cache,
  }
  const run = (command: string, ...args: string[]) =>
    execFileSync(command, args, { stdio: 'inherit', env })
  const tool = (name: string, ...args: string[]) =>
    run(python, '-B', `scripts/release/${name}.py`, ...args)

  const unlock = await acquireInvocationLock(root)
  try {
    tool('linux-sources', cache, '--offline')
    run('npm', 'run', 'package:desktop', '--', mac ? '--mac-candidate' : '--linux-candidate', build)
    if (mac) {
      tool('package-macos', join(build, 'Irodori-darwin-arm64'), cache, download)
    } else {
      const name = 'Irodori-linux-x64'
      const audit = (location: string) =>
        tool('check-linux-download', join(location, name), '--edition', 'noncommercial-sky')
      audit(build)
      const unpacked = join(download, 'unpacked')
      await mkdir(unpacked, { recursive: true })
      // GNU tar otherwise records the maintainer's login and group names.
      run(
        'tar',
        '--zstd',
        '--owner=0',
        '--group=0',
        '--numeric-owner',
        '-cf',
        join(download, archive),
        '-C',
        build,
        name,
      )
      run('tar', '--zstd', '-xf', join(download, archive), '-C', unpacked)
      audit(unpacked)
    }
    await rm(build, { recursive: true })
  } finally {
    await unlock()
  }
}
