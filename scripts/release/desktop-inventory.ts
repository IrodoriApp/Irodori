// The offline CLI and the unprivileged request writer use the same inventory.
// The signing app never runs this checkout or imports a key from a request.
import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  compareStableVersions,
  desktopAsset,
  desktopFeedLifetime,
  maxDesktopFeedBytes,
  validateDesktopFeed,
  verifyDesktopArchive,
  type DesktopBuild,
  type DesktopFeed,
  type QualifiedArchive,
} from '../../src/main/desktop-updates/discovery/releases.ts'
import { legacySkyModelNotice } from '../../src/shared/sky-model-license.ts'
import { desktopHistory, requireReleaseHistory } from './desktop-highlights.ts'

export const requestName = 'desktop.irodorifeed'

// Neither the signing clock nor the authority to change a role, key, URL or
// installation type comes from the machine that prepared the request.
export function feedRequest({ revision, builds, history }: DesktopFeed) {
  return Buffer.from(
    JSON.stringify({ schema: 'irodori-feed-request-v1', revision, builds, history }),
  )
}

export function datedFeed(
  { revision, builds, history }: Pick<DesktopFeed, 'revision' | 'builds' | 'history'>,
  issuedAt: number,
  floor: number,
) {
  const feed: DesktopFeed = {
    schema: 'irodori-desktop-v1',
    revision,
    issuedAt,
    expiresAt: issuedAt + desktopFeedLifetime,
    notice: legacySkyModelNotice,
    history,
    builds,
  }
  validateDesktopFeed(feed, floor, issuedAt)
  requireReleaseHistory(history)
  assert(Buffer.byteLength(JSON.stringify(feed)) + 64 <= maxDesktopFeedBytes, 'Feed too large.')
  return feed
}

export async function prepareFeed(inventory: string) {
  const { revision, qualified }: { revision: number; qualified: QualifiedArchive[] } = JSON.parse(
    await readFile(inventory, 'utf8'),
  )
  if (!Array.isArray(qualified) || !qualified.length) throw new Error('Empty desktop inventory.')
  const builds: DesktopBuild[] = []
  for (const archive of qualified) {
    const asset = desktopAsset(archive.version, archive.platform)
    if (
      Object.keys(archive).some(
        (key) => !['version', 'platform', 'upgradeFrom', 'requirements', 'sha256'].includes(key),
      )
    )
      throw new Error('Unexpected qualification field.')
    const path = join(dirname(inventory), basename(asset.url))
    const build: DesktopBuild = {
      ...archive,
      ...asset,
      installation: 'manual',
      size: (await stat(path)).size,
    }
    await verifyDesktopArchive(path, build)
    builds.push(build)
  }
  builds.sort(
    (a, b) => compareStableVersions(a.version, b.version) || a.platform.localeCompare(b.platform),
  )
  const history = desktopHistory(await readFile('CHANGELOG.md', 'utf8'), builds.at(-1)!.version)
  return datedFeed({ revision, builds, history }, Date.now(), 1)
}
