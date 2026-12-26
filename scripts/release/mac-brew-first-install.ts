// Read-only operator check. The account and prefix are fixed by brewLayout,
// never by the feed, a renderer, shell configuration or a path argument.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, realpath, statfs } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { APP_NAME } from '../../src/shared/app-identity.ts'
import {
  compareStableVersions,
  desktopChanges,
  type DesktopBuild,
  type DesktopFeed,
} from '../../src/main/desktop-releases.ts'
import { readBrewFile } from '../../src/main/desktop-update-brew-files.ts'
import { checkPrefix } from '../../src/main/desktop-update-brew.ts'
import { brewLayout } from '../../src/main/desktop-update-brew-layout.ts'
import {
  brewApp,
  brewAppDirectory,
  brewTap,
  brewToken,
  tapDirectory,
} from '../../src/main/desktop-update-brew-proof.ts'
import {
  brewCommit,
  brewWrapperHash,
  rubyExecutableHash,
  rubyVersion,
} from '../../src/main/desktop-update-brew-runtime-pins.ts'
import { selectDesktopUpdate, supportsMacOS } from '../../src/main/desktop-update-runtime.ts'
import { DesktopUpdateStore } from '../../src/main/desktop-update-store.ts'

async function exists(path: string) {
  return lstat(path).then(
    () => true,
    (error) => {
      if (error.code !== 'ENOENT') throw error
      return false
    },
  )
}

const system = (tool: string, ...args: string[]) =>
  execFileSync(tool, args, {
    encoding: 'utf8',
    timeout: 5000,
    env: {
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_ALLOW_PROTOCOL: '',
    },
  }).trim()

// Separate from host probes so refusal paths can be exercised on disposable
// files. A dangling symlink is occupied, not permission to repair a location.
export async function inspectFirstInstall(
  home: string,
  prefix: string,
  productVersion: string,
  feed: DesktopFeed,
  build: DesktopBuild,
  digest: string,
  current: string,
) {
  assert(
    build.platform === 'darwin' && supportsMacOS(productVersion, build.requirements.minimumMacOS),
  )
  const apps = join(home, 'Applications')
  const profile = join(home, 'Library/Application Support', APP_NAME)
  const tap = join(prefix, tapDirectory)
  const destination = join(apps, brewAppDirectory)
  const caskroom = join(prefix, 'Caskroom')
  const volume = (await lstat(home)).dev
  for (const dir of [
    home,
    join(home, 'Library'),
    dirname(profile),
    apps,
    profile,
    prefix,
    join(prefix, 'Library'),
    join(prefix, 'Library/Taps'),
    dirname(tap),
    caskroom,
  ]) {
    if ([apps, profile, dirname(tap)].includes(dir) && !(await exists(dir))) continue
    const stat = await lstat(dir)
    const shared = dir === caskroom && stat.gid === 80
    assert(
      stat.isDirectory() &&
        (await realpath(dir)) === dir &&
        stat.uid === process.getuid!() &&
        stat.dev === volume &&
        (stat.mode & 0o700) === 0o700 &&
        !(stat.mode & (shared ? 0o002 : 0o022)),
      `Unsupported installation directory: ${dir}`,
    )
  }
  for (const path of [
    destination,
    tap,
    join(caskroom, brewToken),
    join(prefix, 'var/homebrew/pinned_casks', brewToken),
    join(prefix, 'etc/homebrew/brew.env'),
    join(home, '.homebrew/brew.env'),
    ...[
      'SingletonLock',
      'homebrew-enrollment.json',
      'homebrew-supervisor',
      'homebrew-install.lock',
      'homebrew-cache',
    ].map((name) => join(profile, name)),
  ])
    assert(!(await exists(path)), `Occupied or conflicting path: ${path}`)

  const state = new DesktopUpdateStore(profile)
  await state.open()
  const { lastLaunch, trusted } = state.current
  assert(
    !trusted ||
      trusted.revision < feed.revision ||
      (trusted.revision === feed.revision && trusted.digest === digest),
    'Stale or changed revision.',
  )
  const manual = join(apps, brewApp)
  let changes: ReturnType<typeof desktopChanges> = []
  if (current === 'new') {
    assert(
      !(await exists(profile)) && !(await exists(manual)),
      'Review the existing installation first.',
    )
  } else {
    assert(
      !lastLaunch || compareStableVersions(lastLaunch, current) <= 0,
      'Newer profile already used.',
    )
    // A newer manual app may have been copied but never opened. Check both
    // versions and retain warnings from the oldest known data writer.
    for (const from of new Set([current, lastLaunch ?? current])) {
      const selected = selectDesktopUpdate(
        feed,
        from,
        { platform: 'darwin', arch: 'arm64', productVersion },
        'manual',
      )
      assert(
        selected === build,
        'No supported forward transition from this manual copy or profile.',
      )
    }
    changes = desktopChanges(feed.history, lastLaunch ?? current, build.version)
    if (await exists(manual)) {
      assert.equal(await realpath(manual), manual)
      const info = join(manual, 'Contents/Info.plist')
      assert.equal(await realpath(info), info)
      assert.equal(
        system('/usr/bin/plutil', '-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', info),
        current,
        'Manual copy does not match the reviewed version.',
      )
    }
  }
  assert(Date.now() >= feed.issuedAt && Date.now() < feed.expiresAt, 'Stale first-install review.')
  return {
    current,
    lastLaunch,
    version: build.version,
    productVersion,
    notice: feed.notice,
    changes,
    release: build.releaseUrl,
    cask: `${brewTap}/${brewToken}`,
    tap,
    destination: join(destination, brewApp),
    supervisor: join(profile, 'homebrew-supervisor'),
  }
}

export async function firstInstallPreflight(
  feed: DesktopFeed,
  build: DesktopBuild,
  digest: string,
  current: string,
  { home, prefix } = brewLayout(),
) {
  assert(
    process.platform === 'darwin' &&
      process.arch === 'arm64' &&
      process.getuid!() > 0 &&
      process.getuid!() === process.geteuid!() &&
      (await lstat('/dev/console')).uid === process.getuid!(),
  )
  assert.equal(system('/usr/sbin/spctl', '--status'), 'assessments enabled')
  assert(!(await exists('/etc/homebrew/brew.env')))
  await checkPrefix(prefix)
  const space = await statfs(home)
  assert(space.bavail * space.bsize >= build.size + 6 * 1024 ** 3, 'Insufficient space.')
  const plan = await inspectFirstInstall(
    home,
    prefix,
    system('/usr/bin/sw_vers', '-productVersion'),
    feed,
    build,
    digest,
    current,
  )
  const ruby = join(prefix, 'Library/Homebrew/vendor/portable-ruby')
  assert.equal(await realpath(join(ruby, 'current')), join(ruby, rubyVersion))
  for (const [file, hash] of [
    [join(prefix, 'bin/brew'), brewWrapperHash],
    [join(ruby, rubyVersion, 'bin/ruby'), rubyExecutableHash],
  ]) {
    const { bytes } = await readBrewFile(file, 16 * 1024 ** 2)
    assert.equal(createHash('sha256').update(bytes).digest('hex'), hash)
  }
  assert.equal(
    system('/usr/bin/git', '--no-optional-locks', '-C', prefix, 'rev-parse', 'HEAD'),
    brewCommit,
  )
  return plan
}

export async function existingVersion(home: string) {
  const manual = join(home, 'Applications', brewApp)
  if (await exists(manual)) {
    const info = join(manual, 'Contents/Info.plist')
    assert.equal(await realpath(info), info)
    return system(
      '/usr/bin/plutil',
      '-extract',
      'CFBundleShortVersionString',
      'raw',
      '-o',
      '-',
      info,
    )
  }
  const profile = join(home, 'Library/Application Support', APP_NAME)
  if (!(await exists(profile))) return 'new'
  assert.equal(await realpath(profile), profile)
  const state = new DesktopUpdateStore(profile)
  await state.open()
  assert(state.current.lastLaunch, 'Cannot identify the previous version of this profile.')
  return state.current.lastLaunch
}
