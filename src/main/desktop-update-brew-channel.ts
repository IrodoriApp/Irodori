import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { brewFile, brewFileIdentity, readBrewFile } from './desktop-update-brew'
import { brewTrial } from './desktop-update-brew-layout'
import {
  privateDirectory,
  type BrewInstallationOwner,
  type BrewPackage,
} from './desktop-update-brew-installer'

export const supervisorRoot = (profile: string) => join(profile, 'homebrew-supervisor')
export const supervisorEnvironment = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C' }

export type SupervisorPins = Record<'node' | 'owner.mjs' | 'irodori-brew', string>

// Call only after strict verification of the signed bundle. This is a
// compatibility check, not a way to provision trust from a downloaded file.
export async function verifyAdmissionProtocol(root: string, bundle: string, key: string) {
  const file = await readBrewFile(
    join(bundle, 'Contents/Resources/app/out/main/homebrew-admission.json'),
    1024,
  )
  const admission = JSON.parse(file.bytes.toString())
  if (
    admission.protocol !== 1 ||
    admission.key !== key ||
    !admission.hashes ||
    admission.trial !== (brewTrial ? true : undefined)
  )
    throw Error('The installed editor does not support this supervisor.')
  await verifySupervisor(root, admission.hashes)
}

export async function verifySupervisor(root: string, pins: SupervisorPins) {
  await privateDirectory(root)
  for (const name of ['node', 'owner.mjs', 'irodori-brew'] as const) {
    const path = join(root, name)
    const before = await brewFile(path, 256 * 1024 ** 2, true)
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const digest = createHash('sha256')
      const opened = await file.stat({ bigint: true })
      if (
        brewFileIdentity(before) !== brewFileIdentity(opened) ||
        (before.mode & 0o7777n) !== (name === 'owner.mjs' ? 0o600n : 0o700n)
      )
        throw Error('Unexpected supervisor file.')
      for await (const chunk of file.createReadStream({
        autoClose: false,
        end: Number(before.size),
      }))
        digest.update(chunk)
      const after = await brewFile(path, 256 * 1024 ** 2, true)
      if (
        brewFileIdentity(before) !== brewFileIdentity(after) ||
        before.ctimeNs !== after.ctimeNs ||
        digest.digest('hex') !== pins[name]
      )
        throw Error('Homebrew supervisor did not match this build.')
    } finally {
      await file.close()
    }
  }
}

// Each pipe belongs to one operation. Unknown messages, partial frames and
// EOF are failures, never shorthand for a completed drain or a healthy app.
export async function* frames(input: Readable): AsyncGenerator<Record<string, unknown>> {
  let pending = Buffer.alloc(0)
  for await (const chunk of input) {
    pending = Buffer.concat([pending, chunk])
    let end
    while ((end = pending.indexOf(10)) >= 0) {
      if (end > 16_384) throw Error('Oversize supervisor message.')
      const message = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(pending.subarray(0, end)),
      )
      if (!message || typeof message !== 'object' || Array.isArray(message))
        throw Error('Invalid supervisor message.')
      pending = pending.subarray(end + 1)
      yield message
    }
    if (pending.length > 16_384) throw Error('Oversize supervisor message.')
  }
  if (pending.length) throw Error('Truncated supervisor message.')
}

export function channel(
  root: string,
  operation: 'owner' | 'retire' | 'watch' | 'admit' | 'recover' | 'cleanup',
) {
  const owner = operation === 'owner' || operation === 'retire'
  const child = spawn(
    join(root, owner ? 'node' : 'irodori-brew'),
    owner ? (operation === 'retire' ? ['owner.mjs', '--cleanup'] : ['owner.mjs']) : [operation],
    {
      cwd: root,
      env: supervisorEnvironment,
      detached: owner,
      stdio: ['pipe', 'pipe', 'ignore'],
    },
  )
  const messages = frames(child.stdout)
  const timeout = setTimeout(() => child.kill(), 10 * 60_000)
  timeout.unref()
  child.once('close', () => clearTimeout(timeout))
  child.on('error', () => child.stdout.destroy())
  child.stdin.on('error', () => child.stdout.destroy())
  const close = () => {
    clearTimeout(timeout)
    child.stdin.end()
    child.stdout.destroy()
    if (owner) child.unref()
  }
  const read = async (expected?: string) => {
    try {
      const { done, value } = await messages.next()
      if (done || (expected && value.event !== expected))
        throw Error(`Missing ${expected ?? 'supervisor'} response.`)
      return value
    } catch (error) {
      close()
      throw error
    }
  }
  return {
    read,
    close,
    send(value: unknown) {
      if (!child.stdin.writable) throw Error('Supervisor disconnected.')
      child.stdin.write(`${JSON.stringify(value)}\n`)
    },
  }
}

/** Editor end of the one-shot channel. The only post-arm message that can
 * outlive this process is a matching receipt from the strict shutdown path. */
export class DetachedBrewOwner implements BrewInstallationOwner {
  constructor(
    private readonly root: string,
    private readonly verify: () => Promise<void>,
  ) {}

  async fetch(candidate: BrewPackage, signal: AbortSignal) {
    await this.verify()
    signal.throwIfAborted()
    const peer = channel(this.root, 'owner')
    signal.addEventListener('abort', peer.close, { once: true })
    try {
      peer.send({ operation: 'fetch', candidate })
      await peer.read('fetched')
      signal.throwIfAborted()
    } finally {
      signal.removeEventListener('abort', peer.close)
      peer.close()
    }
  }

  async watch(candidate: BrewPackage, attempt: string, deadline: number) {
    await this.verify()
    const peer = channel(this.root, 'owner')
    peer.send({ operation: 'watch', candidate, attempt, deadline })
    await peer.read('armed')
    let active = true
    const finish = async (receipt?: string) => {
      if (!active) {
        if (receipt) throw Error('Homebrew handoff already consumed.')
        return
      }
      active = false
      try {
        peer.send(receipt === attempt ? { event: 'drained', attempt } : { event: 'cancel' })
        await peer.read(receipt === attempt ? 'accepted' : 'cancelled')
        if (receipt !== undefined && receipt !== attempt) throw Error('Wrong handoff receipt.')
      } finally {
        peer.close()
      }
    }
    return { drained: finish, cancel: () => finish() }
  }
}

export async function admitBrewEditor(root: string, version: string) {
  let gate = channel(root, 'admit')
  let reply = await gate.read()
  if (reply.event === 'cleanup') {
    gate.close()
    // A normal start can retry terminal cleanup only, never dispatch or
    // restore an app. Recheck admission rather than trusting cleanup as a grant.
    const retry = channel(root, 'retire')
    await retry.read('cleaned')
    retry.close()
    gate = channel(root, 'admit')
    reply = await gate.read()
  }
  if (reply.event === 'normal') {
    gate.close()
    return undefined
  }
  if (
    reply.event !== 'allowed' ||
    reply.version !== version ||
    typeof reply.grant !== 'string' ||
    !/^[0-9a-f]{32}$/.test(reply.grant)
  ) {
    gate.close()
    throw Error('This editor is not the expected Homebrew launch.')
  }
  // This callback is reached only from DesktopUpdates.start after the
  // restored workspace, library and essential helpers have been checked.
  return async () => {
    try {
      gate.send({
        event: 'healthy',
        grant: reply.grant,
        library: true,
        workspace: true,
        helpers: true,
      })
      await gate.read('healthy')
    } finally {
      gate.close()
    }
  }
}
