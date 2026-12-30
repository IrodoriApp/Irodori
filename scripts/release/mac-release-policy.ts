import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { readBrewFile } from '../../src/main/desktop-updates/homebrew/files.ts'
import {
  readSetupTrust,
  setupKeys,
  type SetupTrust,
} from '../../src/main/desktop-updates/setup/proof.ts'

export const roles = ['desktop', 'enrollment', 'setup'] as const
export type ReleaseRole = (typeof roles)[number]

// Keep the first-download record identical whether the owner signs offline
// or uses the Mac's attended release workflow.
export function releasePolicy(trust: SetupTrust) {
  const { keys, minimumRevision } = setupKeys(trust)
  assert(keys.length === 1, 'Initial bridge requires one discovery key, not a rotation set.')
  const desktop = trust.config.publicKeys[0]
  const fingerprint = (der: string) => createHash('sha256').update(der, 'base64').digest('hex')
  const fingerprints = {
    desktop: fingerprint(desktop),
    enrollment: fingerprint(trust.enrollment),
    setup: fingerprint(trust.publisher),
  }
  const policy = createHash('sha256')
    .update(JSON.stringify({ minimumRevision, ...fingerprints }))
    .digest('hex')
  return { trust, desktop, minimumRevision, fingerprints, policy, keys }
}

export async function readReleasePolicy(root: string) {
  const record = releasePolicy(await readSetupTrust(root))
  const { bytes } = await readBrewFile(join(root, 'desktop.der'), 44)
  assert(bytes.toString('base64') === record.desktop, 'Discovery key and desktop.json disagree.')
  return record
}
