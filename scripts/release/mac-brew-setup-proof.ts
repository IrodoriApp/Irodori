// Separate from the first-install proof inside Setup: the installer and its
// embedded keys are untrusted until the outer archive has been authenticated.
import assert from 'node:assert/strict'
import { eligibleBrewVersion } from '../../src/main/desktop-update-brew-proof.ts'
import { maxBrewArchiveBytes } from '../../src/main/desktop-update-download.ts'

export const catalogLifetime = 7 * 86400_000
export const setupArchiveName = (version: string) => `Irodori-Setup-${version}-private.zip`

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
