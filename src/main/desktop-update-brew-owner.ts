import { randomUUID } from 'node:crypto'
import { lstat, realpath, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { APP_NAME } from '../shared/app-identity'
import { verifyDesktopArchive } from './desktop-releases'
import {
  brewFileIdentity,
  BrewEnrollment,
  inspectInstalledBrewCopy,
  readBrewFile,
} from './desktop-update-brew'
import {
  brewCache,
  brewLock,
  brewQuarantine,
  brewShortcut,
  checkBrewSpace,
  privateDirectory,
  type BrewInstallationOwner,
  type BrewPackage,
} from './desktop-update-brew-installer'
import { brewApp, brewAppDirectory, brewTap, brewToken } from './desktop-update-brew-proof'
import { brewArchiveName } from './desktop-update-download'
import { restartLifetime } from './desktop-update-install'
import { DesktopUpdateStore } from './desktop-update-store'
import { settingsFiles } from './resource-settings'

// The supervising process, not the editor, owns exit observation, its verified
// Homebrew runtime and the independent app + receipt backup. No default
// implementation: packaged updates stay manual until native recovery is qualified.
export interface BrewSupervisor {
  readonly home: string
  readonly prefix: string
  readonly key: string
  readonly pid: number
  /** Run only the supplied fixed cask operation, offline, without elevation. */
  brew(args: readonly string[], cache: string, signal?: AbortSignal): Promise<void>
  /** Resolve only after subscribing to this process, before any save.
   * Reject on timeout, lost identity, EOF or cancellation. */
  observeExit(pid: number, signal: AbortSignal): Promise<{ exited: Promise<void> }>
  retain(candidate: BrewPackage): Promise<void>
  /** Hand off to recovery/health tracking; command success is not a healthy launch. */
  installed(candidate: BrewPackage): Promise<void>
  recoveryRequired(candidate: BrewPackage): Promise<void>
}

const item = `${brewTap}/${brewToken}`

function requireMatch(value: unknown): asserts value {
  if (!value) throw new Error('Homebrew installation evidence changed.')
}

/** A watcher receives only an attempt-specific drain receipt, never a command.
 * The owner must outlive the editor; do not await editor exit inside drained(). */
export class OfflineBrewOwner implements BrewInstallationOwner {
  private readonly supervisor: BrewSupervisor
  private pending?: Promise<void>

  constructor(supervisor: BrewSupervisor) {
    this.supervisor = supervisor
  }

  private async check(candidate: BrewPackage, afterExit = false, signal?: AbortSignal) {
    const { prefix, home, key, pid } = this.supervisor
    const { archive, archiveId, build, discovery } = candidate
    const cache = brewCache(candidate.profile)
    requireMatch(
      prefix === candidate.prefix &&
        pid === candidate.pid &&
        candidate.appDirectory === join(home, 'Applications', brewAppDirectory) &&
        candidate.profile === join(home, 'Library/Application Support', APP_NAME) &&
        archive === join(cache, 'downloads', brewArchiveName(build)) &&
        candidate.version === build.version &&
        candidate.source === discovery.installed &&
        candidate.expiresAt === discovery.expiresAt,
    )
    await privateDirectory(cache)
    await privateDirectory(join(cache, 'downloads'))
    const state = new DesktopUpdateStore(candidate.profile)
    await state.open()
    const { trusted, lastLaunch } = state.current
    requireMatch(
      lastLaunch === candidate.source &&
        trusted?.revision === discovery.revision &&
        trusted.digest === discovery.digest &&
        trusted.expiresAt === discovery.expiresAt,
    )
    const enrollment = new BrewEnrollment({
      home,
      prefix,
      key,
      pid,
      profile: candidate.profile,
      version: candidate.source,
      executable: join(candidate.appDirectory, brewApp, 'Contents/MacOS', APP_NAME),
    })
    if (afterExit) {
      await enrollment.checkAfterExit(build, discovery, candidate.id)
    } else {
      const current = await enrollment.authorize(build, discovery)
      requireMatch(
        current.id === candidate.id &&
          current.cask === candidate.cask &&
          current.cdhash === candidate.cdhash,
      )
    }
    const file = await verifyDesktopArchive(archive, build, signal)
    const current = await lstat(archive, { bigint: true })
    requireMatch(
      brewFileIdentity(file) === archiveId &&
        brewFileIdentity(current) === archiveId &&
        current.ctimeNs === file.ctimeNs &&
        file.nlink === 1n &&
        file.uid === BigInt(process.getuid!()) &&
        !(file.mode & 0o077n) &&
        (await realpath(archive)) === archive,
    )
    await checkBrewSpace(candidate, 0)
    const now = Date.now()
    requireMatch(now >= discovery.issuedAt && now < candidate.expiresAt)
  }

  async fetch(candidate: BrewPackage, signal: AbortSignal) {
    await this.check(candidate, false, signal)
    const cache = brewCache(candidate.profile)
    await brewShortcut(cache, candidate.version)
    signal.throwIfAborted()
    await this.supervisor.brew(['fetch', '--cask', item], cache, signal)
    requireMatch(await brewShortcut(cache, candidate.version, candidate.archive))
    await brewQuarantine(candidate.archive)
  }

  async watch(candidate: BrewPackage, attempt: string, deadline: number) {
    requireMatch(!this.pending)
    await this.check(candidate)
    const mark = await brewQuarantine(candidate.archive)
    const remaining = deadline - Date.now()
    requireMatch(Number.isSafeInteger(deadline) && remaining > 0 && remaining <= restartLifetime)
    const lock = brewLock(candidate.profile)
    const nonce = randomUUID()
    await settingsFiles.writeExclusive(lock, nonce)
    const id = brewFileIdentity(await lstat(lock, { bigint: true }))
    const owned = async () => {
      const current = await readBrewFile(lock, 128, true)
      requireMatch(current.id === id && current.bytes.toString() === nonce)
    }
    const unlock = async () => {
      await owned()
      await unlink(lock)
    }
    const stop = new AbortController()
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(remaining)])
    let active = true
    let cancelled: Promise<void> | undefined
    const cancel = async () => {
      if (!active) return cancelled
      active = false
      stop.abort()
      cancelled = unlock()
      return cancelled
    }
    let exited = false
    let exit: Promise<boolean>
    try {
      const observation = await this.supervisor.observeExit(candidate.pid, signal)
      exit = observation.exited.then(
        () => {
          exited = true
          return true
        },
        () => {
          exited = true
          return false
        },
      )
      await owned()
      requireMatch(!exited && !signal.aborted)
    } catch (error) {
      await cancel()
      throw error
    }
    // The editor might disappear without calling either method. Exit (or
    // timeout) before a receipt must retire the watch, never start an upgrade.
    const abandoned = () => {
      if (active) void cancel().catch(() => console.warn('Homebrew lock needs manual recovery.'))
    }
    void exit.then(abandoned)
    signal.addEventListener('abort', abandoned, { once: true })
    const drained = async (receipt: string) => {
      if (!active || receipt !== attempt || signal.aborted || exited) {
        await cancel()
        throw new Error('Invalid Homebrew shutdown receipt.')
      }
      active = false
      this.pending = (async () => {
        try {
          requireMatch(await exit)
          signal.throwIfAborted()
          await owned()
          await this.check(candidate, true, signal)
          requireMatch((await brewQuarantine(candidate.archive)) === mark)
          await this.supervisor.retain(candidate)
          await owned()
          await this.check(candidate, true, signal)
          requireMatch(
            await brewShortcut(brewCache(candidate.profile), candidate.version, candidate.archive),
          )
          requireMatch((await brewQuarantine(candidate.archive)) === mark)
          signal.throwIfAborted()
          const now = Date.now()
          requireMatch(
            now >= deadline - restartLifetime && now < Math.min(deadline, candidate.expiresAt),
          )
          await this.supervisor.brew(
            [
              'upgrade',
              '--cask',
              '--yes',
              '--no-quit',
              '--require-sha',
              `--appdir=${candidate.appDirectory}`,
              item,
            ],
            brewCache(candidate.profile),
          )
          const { home, prefix, key } = this.supervisor
          const installed = await inspectInstalledBrewCopy({
            home,
            prefix,
            key,
            version: candidate.version,
          })
          requireMatch(
            installed.release.cdhash === candidate.cdhash &&
              installed.release.cask === candidate.cask,
          )
          await brewQuarantine(join(candidate.appDirectory, brewApp))
          await owned()
          await this.supervisor.installed(candidate)
          await unlock()
        } catch (error) {
          // A failed command can already have replaced the app. Preserve the
          // lock, backup and receipt for reconciliation, never retry blindly.
          await this.supervisor.recoveryRequired(candidate)
          throw error
        }
      })()
      void this.pending.catch(() => {}) // The supervising process collects the result via settled().
    }
    return { drained, cancel }
  }

  settled() {
    if (!this.pending) throw new Error('No authorized Homebrew handoff.')
    return this.pending
  }
}
