import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { hash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  brewFile,
  privateDirectory,
  supervisorEnvironment,
} from '../../src/main/desktop-updates/homebrew/files.ts'
import { hashFile } from '../../src/main/export/files.ts'
import type { FeedReview } from './mac-feed-signer.ts'

export const kitName = 'Irodori Release Signer'
export const launcher = `${kitName}.command`
export const reviewLauncher = 'Review.command'

const originalFiles = [launcher, 'node', 'signer.mjs', 'review']
export const legacyKitDigest = (kit: string) => fingerprint(kit, originalFiles)
export const kitDigest = (kit: string) => fingerprint(kit, [...originalFiles, reviewLauncher])

// The owner records the fingerprint of the complete executable kit, never
// a checksum file supplied with a particular release request.
async function fingerprint(kit: string, files: string[]) {
  await privateDirectory(kit)
  const hashes = []
  for (const name of files) {
    const file = join(kit, name)
    const before = await brewFile(file, 256 * 1024 ** 2, true)
    const sha256 = await hashFile(file)
    const after = await brewFile(file, 256 * 1024 ** 2, true)
    assert(before.dev === after.dev && before.ino === after.ino && before.ctimeNs === after.ctimeNs)
    hashes.push(`${name} ${sha256}\n`)
  }
  return hash('sha256', hashes.join(''))
}

export function nativeDialog(
  kit: string,
  operation: 'choose' | 'review' | 'done',
  data = {},
  receipt?: number,
) {
  assert(receipt === undefined || operation === 'review')
  const input = JSON.stringify(data)
  assert(Buffer.byteLength(input) <= 512 * 1024)
  return execFileSync(
    join(kit, 'review'),
    [receipt === undefined ? operation : 'review-selected'],
    {
      input,
      env: supervisorEnvironment,
      cwd: kit,
      timeout: 10 * 60_000,
      maxBuffer: 16_384,
      stdio: ['pipe', 'pipe', 'ignore', receipt ?? 'ignore'],
    },
  )
}

export function requestApproval(
  plan: FeedReview,
  show: (prompt: FeedReview & { challenge: string }) => Buffer,
) {
  const challenge = randomUUID()
  const answer = show({ ...plan, challenge })
  return answer.equals(Buffer.from(`approve ${challenge} ${plan.sha256}\n`))
}
