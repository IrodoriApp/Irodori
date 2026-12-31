// Public operator side. Only the fixed, separately pinned Terminal launcher
// crosses into the owner session. No access to the owner's signing directory.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { readBrewFile } from '../../src/main/desktop-updates/homebrew/files.ts'
import { datedFeed, feedRequest } from './desktop-inventory.ts'
import { selectedRequest, withSelection, selectionLifetime } from './mac-feed-handoff.ts'
import { kitDigest, kitName, reviewLauncher } from './mac-feed-kit.ts'

export async function openReview(
  kit: string,
  expectedKit: string,
  path: string,
  sha256: string,
  launch: (file: string) => void | Promise<void>,
) {
  assert((await kitDigest(kit)) === expectedKit, 'Check the installed signer fingerprint.')
  const bytes = await selectedRequest(kit, path, sha256)
  const request = JSON.parse(bytes.toString())
  assert(feedRequest(datedFeed(request, Date.now(), 1)).equals(bytes))
  return withSelection(kit, path, sha256, async (receipt, created) => {
    await launch(join(kit, reviewLauncher))
    const start = performance.now()
    while (performance.now() - start < selectionLifetime) {
      await wait(200)
      if (!lstatSync(receipt, { throwIfNoEntry: false })?.size) continue
      const { bytes: response } = await readBrewFile(receipt, 128, true)
      assert(response.toString() !== 'stopped\n', 'Signer stopped before showing a review.')
      const issuedAt = Number(response.toString().split(' ')[0])
      assert(Number.isSafeInteger(issuedAt) && issuedAt >= created && issuedAt <= Date.now())
      const feed = datedFeed(request, issuedAt, 1)
      const digest = hash('sha256', JSON.stringify(feed))
      assert(response.equals(Buffer.from(`${issuedAt} ${digest}\n`)), 'Unexpected review payload.')
      return {
        revision: feed.revision,
        sha256,
        payload: digest,
        expires: new Date(feed.expiresAt).toISOString(),
      }
    }
    throw Error('Review window unconfirmed. Check the owner session before retrying.')
  })
}

if (import.meta.main) {
  const [path, sha256, expectedKit] = process.argv.slice(2)
  assert(
    process.platform === 'darwin' && process.arch === 'arm64' && process.argv.length === 5,
    'Usage: node scripts/release/mac-feed-open.ts REQUEST REQUEST_SHA256 KIT_SHA256',
  )
  const kit = join(userInfo().homedir, kitName)
  const review = await openReview(kit, expectedKit, path, sha256, (file) => {
    execFileSync('/usr/bin/open', ['-g', '-b', 'com.apple.Terminal', file], { timeout: 15_000 })
  })
  console.log('Native review displayed and matched. Only the owner can approve.', review)
}
