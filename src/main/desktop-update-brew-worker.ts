// Standalone private build entry. Bundle this file and its imports outside
// both application trees with the reviewed worker Node and native companion.
import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual, promisify } from 'node:util'
import { APP_NAME } from '../shared/app-identity'
import { maxDesktopFeedBytes } from './desktop-releases'
import { supervisorRoot, verifyAdmissionProtocol } from './desktop-update-brew-channel'
import { verifyBrewRefresh } from './desktop-update-brew-feed'
import { readBrewFile, supervisorEnvironment } from './desktop-update-brew-files'
import { brewQuarantine } from './desktop-update-brew-installer'
import { brewLayout } from './desktop-update-brew-layout'
import { brewCommand } from './desktop-update-brew-owner'
import {
  brewAppDirectory,
  eligibleBrewVersion,
  tapDirectory,
  verifyBrewIdentity,
} from './desktop-update-brew-proof'
import { prepareBrew } from './desktop-update-brew-runtime'
import { superviseBrew } from './desktop-update-brew-supervisor'

declare const __IRODORI_HOMEBREW_PUBLIC_KEY__: string
declare const __IRODORI_INVENTORY__: string

async function main() {
  const { home, prefix } = brewLayout()
  const root = supervisorRoot(join(home, 'Library/Application Support', APP_NAME))
  const operation =
    process.argv[2] === '--recover'
      ? 'recover'
      : process.argv[2] === '--cleanup'
        ? 'cleanup'
        : 'editor'
  if (
    process.argv.length !== (operation === 'editor' ? 2 : 3) ||
    process.platform !== 'darwin' ||
    process.arch !== 'arm64' ||
    userInfo().uid <= 0 ||
    process.cwd() !== root ||
    process.execPath !== join(root, 'node') ||
    (await realpath(process.argv[1])) !== join(root, 'owner.mjs')
  )
    throw Error('Unsupported Homebrew supervisor environment.')
  process.umask(0o077)
  const inventory = async (args: string[], signal?: AbortSignal) => {
    const { stdout } = await promisify(execFile)(
      '/usr/bin/python3',
      ['-IB', '-c', __IRODORI_INVENTORY__, ...args],
      { cwd: root, env: supervisorEnvironment, timeout: 60_000, maxBuffer: 16_384, signal },
    )
    return stdout.trim()
  }
  await superviseBrew(
    {
      home,
      prefix,
      key: __IRODORI_HOMEBREW_PUBLIC_KEY__,
      pid: process.ppid,
      async prepare(action, cache, signal) {
        const { env, recheck } = await prepareBrew(home, prefix, cache, signal, (...args) =>
          inventory(args, signal),
        )
        const expected = brewCommand(action, join(home, 'Applications', brewAppDirectory))
        const execute = async () => {
          // Expiring consent must not interrupt an upgrade already writing the cask.
          const command = promisify(execFile)(join(prefix, 'bin/brew'), expected, {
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
        return { recheck, execute }
      },
      async verifyBundle(path, build, discovery) {
        await brewQuarantine(path)
        const key = __IRODORI_HOMEBREW_PUBLIC_KEY__
        const admission = await verifyAdmissionProtocol(root, path, key)
        if (!admission.discovery) throw Error('Missing managed editor admission policy.')
        if (!eligibleBrewVersion(discovery.installed) || !/^[a-f0-9]{64}$/.test(discovery.digest))
          throw Error('Invalid signed inventory request.')
        const tap = join(prefix, tapDirectory)
        const prior = await readBrewFile(
          join(tap, 'Identities', `${discovery.installed}.signed`),
          4096,
        )
        const source = verifyBrewIdentity(prior.bytes, discovery.installed, key)
        const refresh = await readBrewFile(
          join(tap, 'Upgrades', `${discovery.digest}.json`),
          maxDesktopFeedBytes,
          true,
        )
        const expected = verifyBrewRefresh(
          refresh.bytes,
          build,
          discovery,
          source,
          key,
          admission.hashes,
        )
        const installed = await inventory([path, '--installed'])
        if (
          installed !== expected.inventory ||
          !isDeepStrictEqual(admission.discovery, expected.config)
        )
          throw Error('Unexpected installed Homebrew inventory.')
      },
    },
    operation,
  )
}

main().catch(() => {
  console.error('Homebrew transaction stopped. Preserve the installation and recovery directory.')
  process.exitCode = 1
})
