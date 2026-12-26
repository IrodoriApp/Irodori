// This module runs in the independent, offline Node process. Never import
// Electron here: the original editor and its entire bundle may be gone.
import { join } from 'node:path'
import { unlink } from 'node:fs/promises'
import { APP_NAME } from '../shared/app-identity'
import { verifyDesktopArchive } from './desktop-releases'
import {
  brewFileIdentity,
  BrewEnrollment,
  inspectInstalledBrewCopy,
  readBrewFile,
  verifyReplacedBrewCopy,
} from './desktop-update-brew'
import { channel, frames, supervisorRoot } from './desktop-update-brew-channel'
import {
  brewCache,
  brewLock,
  brewQuarantine,
  identifyBrewDownload,
  privateDirectory,
  retireBrewDownload,
  type BrewPackage,
  type BrewSlot,
} from './desktop-update-brew-installer'
import {
  checkBrewRevision,
  OfflineBrewOwner,
  type BrewSupervisor,
} from './desktop-update-brew-owner'
import { brewApp, brewAppDirectory } from './desktop-update-brew-proof'
import { brewArchiveName } from './desktop-update-download'
import { restartLifetime } from './desktop-update-install'
import { settingsFiles } from './resource-settings'

type Runtime = Pick<BrewSupervisor, 'home' | 'prefix' | 'key' | 'pid' | 'verifyBundle'> & {
  // Return true/false only for a known exit. Throw on uncertain termination:
  // a cask process can outlive its owner, so recovery must retain the veto.
  prepare(...args: Parameters<BrewSupervisor['prepare']>): Promise<{
    recheck(): Promise<void>
    execute(): Promise<boolean>
  }>
}
type Peer = ReturnType<typeof channel>
type LaunchPlan = BrewSlot &
  Pick<BrewPackage, 'cdhash' | 'source' | 'version'> &
  Omit<BrewPackage['discovery'], 'installed'> &
  Pick<BrewPackage['build'], 'size' | 'upgradeFrom'>

function check(value: unknown): asserts value {
  if (!value) throw Error('Homebrew supervisor refused the transaction.')
}

export async function superviseBrew(runtime: Runtime, operation: 'editor' | 'recover' | 'cleanup') {
  const { home, prefix, key, pid } = runtime
  const profile = join(home, 'Library/Application Support', APP_NAME)
  const root = supervisorRoot(profile)
  const bundle = join(home, 'Applications', brewAppDirectory, brewApp)
  await privateDirectory(root)
  let peer: Peer | undefined

  async function complete(native: Peer) {
    let reply = await native.read()
    // On independent recovery inspect only what is already installed. No
    // saved plan can ever request a transfer or execute Homebrew again.
    if (reply.event === 'inspect') {
      const plan = reply.plan as LaunchPlan
      const { source: installed, digest, revision, issuedAt, expiresAt, version, cdhash } = plan
      const discovery = { installed, digest, revision, issuedAt, expiresAt }
      await checkBrewRevision(profile, discovery)
      const build = await verifyReplacedBrewCopy(
        { home, prefix, key, profile, version },
        discovery,
        plan.upgradeFrom,
        plan.size,
        plan.id,
        cdhash,
      )
      const slot = await identifyBrewDownload(profile, plan.id, plan.archiveId)
      check(slot.receiptId === plan.receiptId && slot.directoryId === plan.directoryId)
      const archive = join(brewCache(profile), 'downloads', brewArchiveName(build))
      check(brewFileIdentity(await verifyDesktopArchive(archive, build)) === plan.archiveId)
      await brewQuarantine(archive)
      await runtime.verifyBundle(bundle, build, discovery)
      native.send('verified')
      reply = await native.read()
      if (reply.event === 'hello') {
        check(
          reply.version === version &&
            reply.cdhash === cdhash &&
            Number.isSafeInteger(reply.pid) &&
            Number(reply.pid) > 1,
        )
        const running = await inspectInstalledBrewCopy(
          { home, prefix, key, version },
          Number(reply.pid),
        )
        check(running.release.cdhash === cdhash)
        await runtime.verifyBundle(bundle, build, discovery)
        native.send('grant')
        reply = await native.read('finalize')
      }
    }
    const { version, marker, target, id, archiveId, directoryId, receiptId } = reply
    check(
      reply.event === 'finalize' &&
        typeof version === 'string' &&
        typeof marker === 'string' &&
        typeof target === 'string' &&
        typeof id === 'string' &&
        typeof archiveId === 'string' &&
        typeof directoryId === 'string' &&
        typeof receiptId === 'string',
    )
    const binding = new BrewEnrollment({
      home,
      prefix,
      profile,
      version,
      key,
      pid,
      executable: join(bundle, 'Contents/MacOS', APP_NAME),
    })
    await binding.commitBinding(marker)
    await retireBrewDownload(profile, target, { id, archiveId, directoryId, receiptId })
    native.send('committed')
    await native.read(reply.restored ? 'restored' : 'healthy')
  }

  try {
    if (operation !== 'editor') {
      const lock = brewLock(profile)
      const before = await readBrewFile(lock, 128, true)
      peer = channel(root, operation)
      await complete(peer)
      const after = await readBrewFile(lock, 128, true)
      check(before.id === after.id && before.bytes.equals(after.bytes))
      await unlink(lock)
      if (operation === 'cleanup') process.stdout.write('{"event":"cleaned"}\n')
      return
    }
    const incoming = frames(process.stdin)
    const { value: first, done } = await incoming.next()
    check(!done && first.candidate && typeof first.candidate === 'object')
    const candidate = first.candidate as BrewPackage
    check(candidate.pid === pid && candidate.profile === profile)
    const { attempt, deadline } = first
    const owner = new OfflineBrewOwner({
      ...runtime,
      async prepare(action, cache, signal) {
        const { recheck, execute } = await runtime.prepare(action, cache, signal)
        return async () => {
          // Finish the potentially slow inventory before the native deadline
          // check. A refusal here did not start a writer.
          await recheck()
          signal.throwIfAborted()
          if (action === 'fetch') return check(await execute())
          check(peer && typeof attempt === 'string')
          const writer = join(root, 'cask.running')
          await settingsFiles.writeExclusive(writer, attempt)
          const record = await readBrewFile(writer, 128, true)
          let uncertain = false
          try {
            peer.send('switch')
            await peer.read('permitted')
            signal.throwIfAborted()
            uncertain = true
            const success = await execute()
            uncertain = false
            check(success)
          } finally {
            if (!uncertain) {
              const current = await readBrewFile(writer, 128, true)
              check(current.id === record.id && current.bytes.equals(record.bytes))
              await unlink(writer)
            }
          }
        }
      },
      async observeExit(copy, attempt, deadline, signal) {
        const slot = await identifyBrewDownload(profile, copy.id, copy.archiveId)
        const native = channel(root, 'watch')
        peer = native
        const { digest, revision, issuedAt, expiresAt } = copy.discovery
        native.send({
          ...slot,
          pid,
          attempt,
          deadline,
          source: copy.source,
          version: copy.version,
          cdhash: copy.cdhash,
          digest,
          revision,
          issuedAt,
          expiresAt,
          upgradeFrom: copy.build.upgradeFrom,
          size: copy.build.size,
        })
        await native.read('armed')
        let resolve!: () => void
        let reject!: (error: unknown) => void
        const exited = new Promise<void>((ok, fail) => {
          resolve = ok
          reject = fail
        })
        const abort = () => {
          native.close()
          reject(Error('Exit watch cancelled.'))
        }
        signal.addEventListener('abort', abort, { once: true })
        return {
          exited,
          async drained() {
            signal.throwIfAborted()
            native.send(attempt)
            await native.read('accepted')
            void native.read('exited').then(() => {
              signal.removeEventListener('abort', abort)
              resolve()
            }, reject)
          },
        }
      },
      async retain() {
        check(peer)
        peer.send('retain')
        await peer.read('retained')
      },
      async installed() {
        check(peer)
        peer.send('installed')
        await complete(peer)
      },
      async recoveryRequired() {
        // The native journal and installation lock remain for reconciliation.
        peer?.close()
      },
    })
    const send = (event: string) => process.stdout.write(`${JSON.stringify({ event })}\n`)
    if (first.operation === 'fetch') {
      check(Object.keys(first).length === 2)
      const cancel = new AbortController()
      process.stdin.once('end', () => cancel.abort())
      process.stdin.resume()
      await owner.fetch(candidate, cancel.signal)
      send('fetched')
      return
    }
    check(
      first.operation === 'watch' &&
        Object.keys(first).length === 4 &&
        typeof attempt === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(attempt) &&
        typeof deadline === 'number' &&
        deadline - Date.now() <= restartLifetime,
    )
    const watch = await owner.watch(candidate, attempt, deadline)
    try {
      send('armed')
      const timer = setTimeout(() => process.stdin.destroy(), Math.max(0, deadline - Date.now()))
      const message = await incoming.next().finally(() => clearTimeout(timer))
      if (
        message.done ||
        message.value.event !== 'drained' ||
        message.value.attempt !== attempt ||
        Object.keys(message.value).length !== 2
      ) {
        await watch.cancel()
        if (!message.done) send('cancelled')
        return
      }
      await watch.drained(attempt)
      send('accepted')
      await owner.settled()
    } finally {
      await watch.cancel()
    }
  } finally {
    peer?.close()
    process.stdin.destroy()
  }
}
