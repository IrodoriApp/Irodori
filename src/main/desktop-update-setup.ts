// A manual editor can authenticate a future Setup download, not launch it.
// The only executable used here is the system ZIP reader, after authentication.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { desktopChanges, maxDesktopFeedBytes, verifyDesktopFeed } from './desktop-releases.ts'
import { verifyBrewReview } from './desktop-update-brew-feed.ts'
import { readBrewFile, supervisorEnvironment } from './desktop-update-brew-files.ts'
import { trialVersions } from './desktop-update-brew-layout.ts'
import { selectDesktopUpdate } from './desktop-update-runtime.ts'
import {
  parseSetupReview,
  setupKeys,
  signedSetupPayload,
  verifySetupArchive,
  type SetupTrust,
} from './desktop-update-setup-proof.ts'
import { brewFeedName } from './desktop-update-source.ts'

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

// Use the checked descriptor, not a filename that could be swapped in a
// writable download directory. Stream only fixed metadata entries to stdout.
async function member(fd: number, name: string, signal: AbortSignal, limit = maxDesktopFeedBytes) {
  signal.throwIfAborted()
  const root = 'Irodori Setup.app/Contents/Resources/media'
  const child = spawn('/usr/bin/unzip', ['-p', '/dev/fd/3', `${root}/${name}`], {
    stdio: ['ignore', 'pipe', 'ignore', fd],
    cwd: '/',
    env: supervisorEnvironment,
    signal,
    timeout: 5000,
  })
  const bytes = Buffer.alloc(limit)
  let length = 0
  child.stdout!.on('data', (chunk: Buffer) => {
    if (length + chunk.length <= bytes.length) chunk.copy(bytes, length)
    length += chunk.length
    if (length > bytes.length) child.kill()
  })
  const [code] = await once(child, 'close')
  assert(code === 0 && length > 0 && length <= bytes.length, 'Invalid Setup metadata.')
  return bytes.subarray(0, length)
}

export async function verifySetupDownload(
  path: string,
  trust: SetupTrust,
  installed: string,
  productVersion: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const { keys, minimumRevision, publisher } = setupKeys(trust)
  const proof = await readBrewFile(`${path}.signed`, 4096)
  const record = parseSetupReview(
    signedSetupPayload(proof.bytes, publisher),
    productVersion,
    minimumRevision,
  )
  const unchanged = await verifySetupArchive(path, record, signal)
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    await unchanged(await file.stat({ bigint: true }))
    const read = (name: string, limit?: number) => member(file.fd, name, signal, limit)
    const wire = await read('distribution/pages/updates/desktop-v1.signed')
    const feed = verifyDesktopFeed(wire, keys, minimumRevision)
    assert(
      feed.revision === record.revision &&
        feed.issuedAt <= record.issuedAt &&
        feed.expiresAt >= record.expiresAt &&
        !feed.history.some((entry) => trialVersions.includes(entry.version)),
      'Mismatched Setup release list.',
    )
    const runtime = { platform: 'darwin', arch: 'arm64', productVersion } as const
    const build = selectDesktopUpdate(feed, installed, runtime, 'manual')
    assert(build && build.version === record.version, 'No compatible forward Setup release.')
    const { revision, issuedAt, expiresAt } = feed
    const discovery = { revision, issuedAt, expiresAt, digest: digest(wire) }
    const review = verifyBrewReview(
      await read(`distribution/pages/updates/${brewFeedName}`),
      build,
      discovery,
      trust.enrollment,
    )
    const signed = await read('distribution/first-install/first-install.signed')
    assert(signed.equals(review.proof) && digest(signed.subarray(64)) === record.review)
    assert.deepEqual(review.config, trust.config, 'Setup changed the discovery policy.')
    // Setup must use the same policy we just verified. Embedded files are
    // only compared with trusted values, never used to authenticate anything.
    const json = async (name: string) =>
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await read(name, 4096)))
    assert.deepEqual(await json('trust/desktop.json'), trust.config)
    assert.equal((await read('trust/enrollment.der', 44)).toString('base64'), trust.enrollment)
    assert.deepEqual(await json('trust/pins.json'), {
      key: trust.enrollment,
      hashes: review.hashes,
    })
    const check = async () => {
      const current = await readBrewFile(`${path}.signed`, 4096)
      assert(current.id === proof.id && current.bytes.equals(proof.bytes), 'Setup proof changed.')
      await unchanged()
    }
    await check()
    return {
      version: build.version,
      discovery,
      installed: feed.history.find((entry) => entry.version === installed)!,
      changes: desktopChanges(feed.history, installed, build.version),
      check,
    }
  } finally {
    await file.close()
  }
}
