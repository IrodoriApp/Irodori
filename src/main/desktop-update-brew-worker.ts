// Standalone private build entry. Bundle this file and its imports outside
// both application trees with the reviewed worker Node and native companion.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdir, realpath } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { APP_NAME } from '../shared/app-identity'
import { readBrewFile } from './desktop-update-brew'
import {
  supervisorEnvironment,
  supervisorRoot,
  verifyAdmissionProtocol,
} from './desktop-update-brew-channel'
import { brewCache, brewQuarantine, privateDirectory } from './desktop-update-brew-installer'
import { brewCommand } from './desktop-update-brew-owner'
import { brewAppDirectory, brewTap, brewToken } from './desktop-update-brew-proof'
import { superviseBrew } from './desktop-update-brew-supervisor'

declare const __IRODORI_HOMEBREW_PUBLIC_KEY__: string

const { homedir: home, username } = userInfo()
const prefix = '/opt/homebrew'
const profile = join(home, 'Library/Application Support', APP_NAME)
const root = supervisorRoot(profile)
const brew = join(prefix, 'bin/brew')
const run = promisify(execFile)
const item = `${brewTap}/${brewToken}`

function requireMatch(value: unknown): asserts value {
  if (!value) throw Error('Unsupported Homebrew supervisor environment.')
}

async function prepare(cache: string, signal: AbortSignal) {
  requireMatch(cache === brewCache(profile))
  const tmp = join(root, 'tmp')
  const logs = join(root, 'logs')
  const xdg = join(root, 'xdg')
  for (const dir of [tmp, logs, xdg]) {
    await mkdir(dir, { mode: 0o700 }).catch((error) => {
      if (error.code !== 'EEXIST') throw error
    })
    await privateDirectory(dir)
  }
  // An operator provisions this exact trust decision. Never issue brew trust,
  // infer it from installation, or inherit arbitrary shell/credential settings.
  await privateDirectory(join(xdg, 'homebrew'))
  const trust = await readBrewFile(join(xdg, 'homebrew/trust.json'), 4096, true)
  requireMatch(
    JSON.stringify(JSON.parse(trust.bytes.toString())) === JSON.stringify({ trustedcasks: [item] }),
  )
  for (const path of [
    '/etc/homebrew/brew.env',
    join(prefix, 'etc/homebrew/brew.env'),
    join(xdg, 'homebrew/brew.env'),
    join(home, '.homebrew/brew.env'),
  ]) {
    await lstat(path).then(
      () => requireMatch(false),
      (error) => requireMatch(error.code === 'ENOENT'),
    )
  }
  const wrapper = await readBrewFile(brew, 1024 * 1024)
  const curlrc = join(root, 'offline.curlrc')
  requireMatch((await readBrewFile(curlrc, 64, true)).bytes.equals(Buffer.from('proto = "-all"\n')))
  requireMatch(
    createHash('sha256').update(wrapper.bytes).digest('hex') ===
      'c9a27029eb72dab04f4595041f7670bb03b4cb467297abba817883afb23e0bf3',
  )
  const vendor = join(prefix, 'Library/Homebrew/vendor/portable-ruby')
  const ruby = join(vendor, '4.0.10/bin/ruby')
  requireMatch((await realpath(join(vendor, 'current/bin/ruby'))) === ruby)
  const runtime = await readBrewFile(ruby, 16 * 1024 ** 2)
  requireMatch(
    createHash('sha256').update(runtime.bytes).digest('hex') ===
      'b8691ac148f80692b9e1a0f459c1cc94e4c36a1a6f49cc94a78a6428c5579502',
  )
  requireMatch(
    (
      await run('/usr/sbin/spctl', ['--status'], { env: supervisorEnvironment, timeout: 5000 })
    ).stdout.trim() === 'assessments enabled',
  )
  const env = {
    HOME: home,
    USER: username,
    LOGNAME: username,
    XDG_CONFIG_HOME: xdg,
    PATH: `${prefix}/bin:${supervisorEnvironment.PATH}`,
    LC_ALL: 'en_US.UTF-8',
    TMPDIR: `${tmp}/`,
    HOMEBREW_TEMP: tmp,
    HOMEBREW_LOGS: logs,
    HOMEBREW_CACHE: cache,
    HOMEBREW_NO_AUTO_UPDATE: '1',
    HOMEBREW_NO_SUDO: '1',
    HOMEBREW_NO_INSTALL_CLEANUP: '1',
    HOMEBREW_NO_AUTOREMOVE: '1',
    HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK: '1',
    HOMEBREW_NO_ANALYTICS: '1',
    HOMEBREW_NO_ENV_HINTS: '1',
    HOMEBREW_NO_BOOTSNAP: '1',
    HOMEBREW_NO_GITHUB_API: '1',
    HOMEBREW_CURLRC: curlrc,
    HOMEBREW_CURL_RETRIES: '1',
    GIT_ALLOW_PROTOCOL: '',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_NO_LAZY_FETCH: '1',
    GIT_TERMINAL_PROMPT: '0',
    HTTPS_PROXY: 'http://127.0.0.1:1',
    https_proxy: 'http://127.0.0.1:1',
    http_proxy: 'http://127.0.0.1:1',
  }
  const options = { cwd: root, env, signal, timeout: 10_000, maxBuffer: 1024 * 1024 }
  // Homebrew must apply its own extraction sandbox. A second, different
  // Seatbelt profile prevents that. For this pinned curl-only recipe, reject
  // every transport protocol even on a cache miss. Never retry unrestricted.
  const invoke = (argv: readonly string[]) => {
    const child = run(brew, argv, options)
    child.child.stdin?.end()
    return child
  }
  const git = async (...argv: string[]) =>
    (
      await run('/usr/bin/git', ['--no-optional-locks', '-C', prefix, ...argv], options)
    ).stdout.trim()
  requireMatch((await git('rev-parse', 'HEAD')) === '17fbd1a26be5a232c38ce78383adb3dd67c6eb13')
  requireMatch(
    !(await git(
      'status',
      '--porcelain',
      '--untracked-files=all',
      '--',
      'Library/Homebrew',
      'bin/brew',
    )),
  )
  for (const [option, value] of [
    ['--prefix', prefix],
    ['--repository', prefix],
    ['--cache', cache],
    ['--caskroom', join(prefix, 'Caskroom')],
  ]) {
    requireMatch((await invoke([option])).stdout.trim() === value)
  }
  // An archive of the same sources without its Git tag emits an
  // unversioned receipt. Reject it before the editor closes.
  requireMatch((await invoke(['--version'])).stdout.split('\n')[0] === 'Homebrew 7.0.18')
  return env
}

async function cask(
  env: Awaited<ReturnType<typeof prepare>>,
  action: 'fetch' | 'upgrade',
  signal: AbortSignal,
) {
  const expected = brewCommand(action, join(home, 'Applications', brewAppDirectory))
  // The restart clock governs admission, not a transaction already
  // writing the cask. An expired timer must not interrupt replacement.
  const command = run(brew, expected, {
    cwd: root,
    env,
    signal: action === 'fetch' ? signal : undefined,
    timeout: 180_000,
    maxBuffer: 1024 * 1024,
  })
  command.child.stdin?.end()
  try {
    await command
    return true
  } catch (error) {
    if (command.child.exitCode === null) throw error
    return false
  }
}

async function main() {
  const operation =
    process.argv[2] === '--recover'
      ? 'recover'
      : process.argv[2] === '--cleanup'
        ? 'cleanup'
        : 'editor'
  requireMatch(
    process.argv.length === (operation === 'editor' ? 2 : 3) &&
      process.platform === 'darwin' &&
      process.arch === 'arm64' &&
      userInfo().uid > 0 &&
      process.cwd() === root &&
      process.execPath === join(root, 'node') &&
      (await realpath(process.argv[1])) === join(root, 'owner.mjs'),
  )
  process.umask(0o077)
  await superviseBrew(
    {
      home,
      prefix,
      key: __IRODORI_HOMEBREW_PUBLIC_KEY__,
      pid: process.ppid,
      async prepare(action, cache, signal) {
        const env = await prepare(cache, signal)
        return () => cask(env, action, signal)
      },
      async verifyBundle(path) {
        await brewQuarantine(path)
        await verifyAdmissionProtocol(root, path, __IRODORI_HOMEBREW_PUBLIC_KEY__)
      },
    },
    operation,
  )
}

main().catch(() => {
  console.error('Homebrew transaction stopped. Preserve the installation and recovery directory.')
  process.exitCode = 1
})
