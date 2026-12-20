// Standalone private build entry. Bundle this file and its imports outside
// both application trees with the reviewed worker Node and native companion.
import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { APP_NAME } from '../shared/app-identity'
import { supervisorRoot, verifyAdmissionProtocol } from './desktop-update-brew-channel'
import { brewQuarantine } from './desktop-update-brew-installer'
import { brewLayout } from './desktop-update-brew-layout'
import { brewCommand } from './desktop-update-brew-owner'
import { brewAppDirectory } from './desktop-update-brew-proof'
import { prepareBrew } from './desktop-update-brew-runtime'
import { superviseBrew } from './desktop-update-brew-supervisor'

declare const __IRODORI_HOMEBREW_PUBLIC_KEY__: string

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
  await superviseBrew(
    {
      home,
      prefix,
      key: __IRODORI_HOMEBREW_PUBLIC_KEY__,
      pid: process.ppid,
      async prepare(action, cache, signal) {
        const env = await prepareBrew(home, prefix, cache, signal)
        const expected = brewCommand(action, join(home, 'Applications', brewAppDirectory))
        return async () => {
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
