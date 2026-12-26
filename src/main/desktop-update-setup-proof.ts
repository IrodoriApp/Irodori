// Separate from the first-install proof inside Setup: the installer and its
// embedded keys are untrusted until the outer archive has been authenticated.
import assert from 'node:assert/strict'
import { verify, type KeyObject } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { basename, join } from 'node:path'
import { verifyDesktopArchive } from './desktop-releases.ts'
import { brewFile, readBrewFile } from './desktop-update-brew-files.ts'
import { eligibleBrewVersion, enrollmentKey } from './desktop-update-brew-proof.ts'
import { maxBrewArchiveBytes } from './desktop-update-download.ts'
import {
  desktopPublicKey,
  desktopUpdateSource,
  type DesktopUpdateConfig,
} from './desktop-update-source.ts'

export const catalogLifetime = 7 * 86400_000
export const setupArchiveName = (version: string) => `Irodori-Setup-${version}-private.zip`

export interface SetupTrust {
  config: DesktopUpdateConfig
  enrollment: string
  publisher: string
}

export function setupKeys({ config, enrollment, publisher }: SetupTrust) {
  const discovery = desktopUpdateSource(config)
  enrollmentKey(enrollment, config)
  assert(
    publisher !== enrollment && !config.publicKeys.includes(publisher),
    'Use a separate Setup key.',
  )
  return { ...discovery, publisher: desktopPublicKey(publisher) }
}

// Build and offline CLI inputs only. Never copy the trust directory or read
// it from a recipient's profile or selected download.
export async function readSetupTrust(root: string): Promise<SetupTrust> {
  const read = async (name: string, limit: number) =>
    (await readBrewFile(join(root, name), limit)).bytes
  const config = JSON.parse((await read('desktop.json', 4096)).toString())
  const enrollment = (await read('enrollment.der', 44)).toString('base64')
  const publisher = (await read('setup.der', 44)).toString('base64')
  const trust = { config, enrollment, publisher }
  setupKeys(trust)
  return trust
}

interface SetupReview {
  version: string
  macOS: string
  review: string
  revision: number
  issuedAt: number
  expiresAt: number
  size: number
  sha256: string
}

export function setupPayload(record: SetupReview) {
  const { version, macOS, review, revision, issuedAt, expiresAt, size, sha256 } = record
  const digest = (value: string) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
  assert(eligibleBrewVersion(version) && (macOS === '26' || macOS === '27'), 'Wrong setup target.')
  assert(digest(review) && digest(sha256), 'Invalid setup digest.')
  assert(
    Number.isSafeInteger(size) && size > 0 && size <= maxBrewArchiveBytes,
    'Invalid setup size.',
  )
  assert(Number.isSafeInteger(revision) && revision > 0, 'Invalid setup revision.')
  const now = Date.now()
  assert(
    Number.isSafeInteger(issuedAt) &&
      Number.isSafeInteger(expiresAt) &&
      issuedAt > 0 &&
      issuedAt <= now &&
      now < expiresAt &&
      expiresAt - issuedAt <= catalogLifetime,
    'Stale or invalid setup review.',
  )
  return Buffer.from(
    JSON.stringify({
      schema: 'irodori-setup-macos-arm64-v1',
      version,
      macOS,
      review,
      revision,
      issuedAt,
      expiresAt,
      size,
      sha256,
    }),
  )
}

export function signedSetupPayload(bytes: Buffer, publisher: KeyObject) {
  const payload = bytes.subarray(64)
  assert(
    bytes.length > 64 &&
      bytes.length <= 4096 &&
      verify(null, payload, publisher, bytes.subarray(0, 64)),
    'Invalid Setup signature.',
  )
  return payload
}

export function parseSetupReview(payload: Buffer, product: string, minimumRevision: number) {
  const record: SetupReview = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload))
  assert(setupPayload(record).equals(payload), 'Noncanonical setup review.')
  assert(record.revision >= minimumRevision, 'Stale discovery revision.')
  assert(product.startsWith(`${record.macOS}.`), 'Setup catalog is for a different macOS version.')
  return record
}

// Keep the identity check available to callers crossing an async boundary
// (signing stdin, reading metadata or waiting for the user's Finder choice).
export async function verifySetupArchive(path: string, record: SetupReview, signal?: AbortSignal) {
  assert.equal(basename(path), setupArchiveName(record.version), 'Unexpected Setup filename.')
  const before = await brewFile(path, record.size)
  const checked = await verifyDesktopArchive(path, record, signal)
  const unchanged = async (opened?: BigIntStats) => {
    const info = opened ?? (await brewFile(path, record.size))
    signal?.throwIfAborted()
    assert(
      checked.dev === info.dev && checked.ino === info.ino && checked.ctimeNs === info.ctimeNs,
      'Setup changed during verification.',
    )
    assert(Date.now() >= record.issuedAt && Date.now() < record.expiresAt, 'Setup expired.')
  }
  await unchanged(before)
  await unchanged()
  return unchanged
}
