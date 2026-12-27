import { createHash } from 'node:crypto'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  compareStableVersions,
  desktopAsset,
  desktopFeedLifetime,
  validateDesktopFeed,
  verifyDesktopArchive,
  verifyDesktopFeed,
  type DesktopBuild,
  type DesktopFeed,
  type QualifiedArchive,
} from '../../src/main/desktop-releases.ts'
import { trialVersions } from '../../src/main/desktop-update-brew-layout.ts'
import {
  desktopUpdateSource,
  type DesktopUpdateConfig,
} from '../../src/main/desktop-update-source.ts'
import { skyModelNotice } from '../../src/shared/sky-model-license.ts'
import { desktopHistory } from './desktop-highlights.ts'
import { stagePages } from './desktop-pages.ts'
import { releaseSignature, signingArguments } from './release-signature.ts'

// Rebuild the entire supported inventory, not a diff against an untrusted public
// feed. Only the maintainer's reviewed pins qualify files for signing.
async function prepareFeed(inventory: string): Promise<DesktopFeed> {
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
  const issuedAt = Date.now()
  const feed: DesktopFeed = {
    schema: 'irodori-desktop-v1',
    revision,
    issuedAt,
    expiresAt: issuedAt + desktopFeedLifetime,
    notice: skyModelNotice,
    history: desktopHistory(await readFile('CHANGELOG.md', 'utf8'), builds.at(-1)!.version),
    builds,
  }
  validateDesktopFeed(feed, 1, issuedAt)
  return feed
}

// Validate the exact public bytes using the same rules as the app. A DER
// decoder alone can accept trailing data that must never enter a build.
async function publicConfig(revision: number, paths: string[]): Promise<DesktopUpdateConfig> {
  const publicKeys = await Promise.all(paths.map((path) => readFile(path, 'base64')))
  return { minimumRevision: revision, publicKeys, installation: 'manual' }
}

const { args, attended } = signingArguments(process.argv.slice(2), process.argv[2])
const [action, input, keyPath, destination, ...extra] = args
if (
  !input ||
  !keyPath ||
  !destination ||
  !['config', 'sign', 'verify', 'stage-pages'].includes(action) ||
  (action === 'config'
    ? !destination.endsWith('.json') || extra.length > 3
    : extra.length !== (action === 'stage-pages' ? 1 : 0))
)
  throw new Error(
    'Usage: node scripts/release/desktop-feed.ts config MIN_REVISION PUBLIC.der NEW_CONFIG.json [OTHER_PUBLIC.der ...]\n' +
      '       node scripts/release/desktop-feed.ts sign INVENTORY PUBLIC.der NEW_FEED < PRIVATE.pem\n' +
      '       node scripts/release/desktop-feed.ts verify FEED PUBLIC.der|CONFIG.json ARCHIVE_DIRECTORY\n' +
      '       node scripts/release/desktop-feed.ts stage-pages FEED PUBLIC.der|CONFIG.json ARCHIVE_DIRECTORY NEW_PAGES_ROOT',
  )

if (action === 'config') {
  if (!/^[1-9]\d*$/.test(input)) throw new Error('Expected a positive revision floor.')
  const config = await publicConfig(Number(input), [keyPath, ...extra])
  desktopUpdateSource(config)
  await writeFile(destination, JSON.stringify(config, null, 2) + '\n', { flag: 'wx' })
  for (const encoded of config.publicKeys)
    console.log(
      `Public SPKI SHA-256: ${createHash('sha256').update(encoded, 'base64').digest('hex')}`,
    )
} else if (action === 'sign') {
  const { keys } = desktopUpdateSource(await publicConfig(1, [keyPath]))
  const feed = await prepareFeed(input)
  if (attended && feed.history.some((entry) => trialVersions.includes(entry.version)))
    throw Error('Trial versions cannot enter the signed release history.')
  const payload = Buffer.from(JSON.stringify(feed))
  const summary = feed.builds.map(
    (b) =>
      `${b.platform} ${b.version} from ${b.upgradeFrom} ${JSON.stringify(b.requirements)} ${b.sha256}`,
  )
  const signature = await releaseSignature(
    attended,
    'desktop',
    payload,
    keys[0],
    `desktop revision ${feed.revision}, expires ${new Date(feed.expiresAt).toISOString()}\n${summary.join('\n')}`,
    { revision: feed.revision },
  )
  const bytes = Buffer.concat([signature, payload])
  verifyDesktopFeed(bytes, keys, feed.revision)
  await writeFile(destination, bytes, { flag: 'wx' })
  console.log(`Signed desktop revision ${feed.revision} with ${feed.builds.length} builds.`)
} else {
  const config = keyPath.endsWith('.json')
    ? JSON.parse(await readFile(keyPath, 'utf8'))
    : await publicConfig(1, [keyPath])
  const { keys, minimumRevision } = desktopUpdateSource(config)
  const bytes = await readFile(input)
  const feed = verifyDesktopFeed(bytes, keys, minimumRevision)
  for (const build of feed.builds)
    await verifyDesktopArchive(join(destination, basename(build.url)), build)
  if (action === 'stage-pages') {
    await stagePages(extra[0], bytes)
    console.log(`Staged desktop revision ${feed.revision} for GitHub Pages. Nothing was published.`)
  } else console.log(JSON.stringify(feed, null, 2))
}
