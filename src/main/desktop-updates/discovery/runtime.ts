import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { machine } from 'node:os'
import { promisify } from 'node:util'
import { compareStableVersions, type DesktopBuild, type DesktopFeed } from './releases.ts'
import { settingsFiles } from '../../resource-settings.ts'

export type DesktopRuntime =
  | { platform: 'darwin'; arch: 'arm64'; productVersion: string }
  | { platform: 'linux'; arch: 'x64'; distribution: 'bazzite'; definitions: Set<string> }

function productVersion(value: string) {
  if (!/^[1-9]\d{0,8}(?:\.(?:0|[1-9]\d{0,8})){1,2}$/.test(value)) return null
  return value.split('.').length === 2 ? `${value}.0` : value
}

export function supportsMacOS(installed: string, minimum: string) {
  const actual = productVersion(installed)
  const required = productVersion(minimum)
  return !!actual && !!required && compareStableVersions(actual, required) >= 0
}

// Inspect the providers actually mapped into this process. Do not infer exported
// ABIs from the kernel, a distro release number, strings or a library's own needs.
export async function bazziteRuntime(
  release: string,
  maps: string,
  inspect: (path: string) => Promise<string>,
): Promise<DesktopRuntime | null> {
  const ids = release.match(/^ID=.*$/gm)
  if (ids?.length !== 1 || !/^ID=(?:bazzite|"bazzite"|'bazzite')$/.test(ids[0])) return null
  const providers = new Set(
    maps.split('\n').flatMap((line) => {
      const path = /\s(\/.*\/(?:libc\.so\.6|libstdc\+\+\.so\.6(?:\.\d+)*).*)$/.exec(line)?.[1]
      return path ? [path] : []
    }),
  )
  if (providers.size !== 2) return null
  const definitions = new Set<string>()
  for (const path of providers) {
    if (!/^\/(?:usr\/)?lib64\/(?:libc\.so\.6|libstdc\+\+\.so\.6(?:\.\d+)*)$/.test(path)) return null
    const output = await inspect(path)
    const section = output.split(/^Version definition section /m)[1]?.split(/^Version /m)[0]
    if (!section) return null
    const std = path.includes('libstdc++')
    for (const [, family, version] of section.matchAll(
      /\bName: (GLIBC|GLIBCXX|CXXABI)_(\d+(?:\.\d+){1,2})(?=\s|$)/g,
    ))
      if (std === (family !== 'GLIBC')) definitions.add(`${family}_${version}`)
  }
  if (
    ['GLIBC_', 'GLIBCXX_', 'CXXABI_'].some(
      (prefix) => ![...definitions].some((v) => v.startsWith(prefix)),
    )
  )
    return null
  return { platform: 'linux', arch: 'x64', distribution: 'bazzite', definitions }
}

export async function desktopRuntime(signal: AbortSignal): Promise<DesktopRuntime | null> {
  if (process.platform === 'darwin' && process.arch === 'arm64') {
    const version = productVersion(process.getSystemVersion())
    return version ? { platform: 'darwin', arch: 'arm64', productVersion: version } : null
  }
  if (process.platform !== 'linux' || process.arch !== 'x64' || machine() !== 'x86_64') return null
  const release = await realpath('/etc/os-release')
  if (!['/etc/os-release', '/usr/lib/os-release'].includes(release)) return null
  return bazziteRuntime(
    await settingsFiles.read(release, 16 * 1024),
    await settingsFiles.read('/proc/self/maps', 4 * 1024 * 1024),
    async (path) =>
      (
        await promisify(execFile)('/usr/bin/readelf', ['--wide', '--version-info', path], {
          env: { LC_ALL: 'C' },
          signal,
          timeout: 3000,
          maxBuffer: 1024 * 1024,
        })
      ).stdout,
  )
}

function supports(build: DesktopBuild, runtime: DesktopRuntime) {
  if (build.platform === 'darwin' && runtime.platform === 'darwin')
    return supportsMacOS(runtime.productVersion, build.requirements.minimumMacOS)
  if (build.platform !== 'linux' || runtime.platform !== 'linux') return false
  const requirements = build.requirements
  return (
    requirements.distribution === runtime.distribution &&
    runtime.definitions.has(`GLIBC_${requirements.minimumGlibc}`) &&
    runtime.definitions.has(`GLIBCXX_${requirements.minimumGlibcxx}`) &&
    runtime.definitions.has(`CXXABI_${requirements.minimumCxxabi}`)
  )
}

type DesktopUpdateResult =
  | { build: DesktopBuild }
  | { build: null; reason: 'current' | 'unknown' | 'incompatible' | 'upgrade-path' }

/** Call only on a verified feed. A newer tag or history entry is not a build. */
export function discoverDesktopUpdate(
  feed: DesktopFeed,
  installed: string,
  runtime: DesktopRuntime,
  installation: 'manual',
): DesktopUpdateResult {
  if (
    !feed.history.some((entry) => entry.version === installed) ||
    (runtime.platform === 'darwin' && !productVersion(runtime.productVersion))
  )
    return { build: null, reason: 'unknown' }
  // The newest published build for this platform can differ from the newest eligible upgrade.
  let latest: DesktopBuild | null = null
  let selected: DesktopBuild | null = null
  for (const build of feed.builds) {
    if (
      build.installation !== installation ||
      build.platform !== runtime.platform ||
      build.arch !== runtime.arch
    )
      continue
    if (!latest || compareStableVersions(build.version, latest.version) > 0) latest = build
    if (
      compareStableVersions(installed, build.upgradeFrom) >= 0 &&
      compareStableVersions(build.version, selected?.version ?? installed) > 0 &&
      supports(build, runtime)
    )
      selected = build
  }
  if (selected) return { build: selected }
  if (!latest || compareStableVersions(latest.version, installed) < 0)
    return { build: null, reason: 'unknown' }
  if (latest.version === installed)
    return { build: null, reason: supports(latest, runtime) ? 'current' : 'unknown' }
  if (compareStableVersions(installed, latest.upgradeFrom) < 0)
    return { build: null, reason: 'upgrade-path' }
  return { build: null, reason: 'incompatible' }
}

export function selectDesktopUpdate(...args: Parameters<typeof discoverDesktopUpdate>) {
  return discoverDesktopUpdate(...args).build
}
