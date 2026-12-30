import { createHash, verify } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  compareStableVersions,
  verifyDesktopArchive,
  verifyDesktopFeed,
} from '../../src/main/desktop-updates/discovery/releases.ts'
import {
  brewToken,
  brewUpgradePayload,
  eligibleBrewVersion,
  enrollmentKey,
  verifyBrewIdentity,
} from '../../src/main/desktop-updates/homebrew/proof.ts'
import { desktopUpdateSource } from '../../src/main/desktop-updates/discovery/source.ts'
import { releaseSignature, signingArguments } from './release-signature.ts'

// Stage one separately reviewed transition. Never infer an approved starting
// version from the latest tag, or sign a ZIP identified only by discovery.
const { args, attended } = signingArguments(process.argv.slice(2))
const [config, pin, feed, tap, archives, installed, target, output] = args
if (!output || args.length !== 8)
  throw new Error(
    'Usage: node scripts/release/mac-brew-upgrade.ts DESKTOP.json PUBLIC.der FEED TAP ARCHIVES FROM TO NEW_FILE < PRIVATE.pem',
  )
if (!eligibleBrewVersion(installed) || !eligibleBrewVersion(target))
  throw Error('Not a managed upgrade.')
const discovery = JSON.parse(await readFile(config, 'utf8'))
const { keys, minimumRevision } = desktopUpdateSource(discovery)
const key = await readFile(pin, 'base64')
const publicKey = enrollmentKey(key, discovery)
const bytes = await readFile(feed)
const { builds, history, revision, issuedAt, expiresAt } = verifyDesktopFeed(
  bytes,
  keys,
  minimumRevision,
)
const build = builds.find((b) => b.platform === 'darwin' && b.version === target)
if (!build || !history.some((entry) => entry.version === installed))
  throw new Error('Unknown source or target in desktop discovery.')
const identity = async (version: string) => {
  compareStableVersions(version, target)
  return verifyBrewIdentity(
    await readFile(join(tap, 'Identities', `${version}.signed`)),
    version,
    key,
  )
}
const from = await identity(installed)
const to = await identity(target)
const cask = await readFile(join(tap, 'Casks', `${brewToken}.rb`))
if (!cask.equals(Buffer.from(to.cask))) throw new Error('The cask does not match the reviewed ZIP.')
await verifyDesktopArchive(join(archives, basename(build.url)), build)
const digest = createHash('sha256').update(bytes).digest('hex')
const payload = brewUpgradePayload(
  { installed, digest, revision, issuedAt, expiresAt },
  build,
  from,
  to,
  Date.now(),
)
const signature = await releaseSignature(
  attended,
  'enrollment',
  payload,
  publicKey,
  `Homebrew upgrade ${installed} → ${target}, revision ${revision}\nFeed SHA-256: ${digest}`,
  { revision, config: discovery },
)
if (Date.now() >= expiresAt) throw Error('Upgrade expired while signing.')
if (!verify(null, payload, publicKey, signature)) throw new Error('Wrong upgrade signer.')
await writeFile(output, signature, { flag: 'wx' })
console.log(
  `Authorized ${installed} → ${target} for desktop revision ${revision}. Nothing published.`,
)
