// The JSON is just bounded transport for existing, separately authenticated
// bytes. No network-provided path, URL, Ruby or key becomes an instruction.
import { createHash, verify } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { maxDesktopFeedBytes, type DesktopBuild } from './desktop-releases.ts'
import { brewTrial } from './desktop-update-brew-layout.ts'
import {
  brewTap,
  brewToken,
  brewUpgradePayload,
  checkSupervisorPins,
  enrollmentKey,
  eligibleBrewVersion,
  verifyBrewIdentity,
  type SupervisorPins,
} from './desktop-update-brew-proof.ts'
import { brewRuntimePins } from './desktop-update-brew-runtime-pins.ts'
import { checkBrewArchive } from './desktop-update-download.ts'
import type { Discovery } from './desktop-update-install.ts'
import {
  desktopPublicKey,
  desktopUpdateSource,
  type DesktopUpdateConfig,
} from './desktop-update-source.ts'

const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')

function check(value: unknown): asserts value {
  if (!value) throw Error('Invalid Homebrew refresh evidence.')
}

export function brewFeed(proof: Buffer, version: string, files: Map<string, Buffer>) {
  const identity = files.get(`Identities/${version}.signed`)
  check(identity && eligibleBrewVersion(version))
  const upgrades = Object.fromEntries(
    [...files]
      .filter(([name]) => name.startsWith('Upgrades/'))
      .map(([name, bytes]) => [name, bytes.toString('base64')]),
  )
  const wire = Buffer.from(
    JSON.stringify({
      proof: proof.toString('base64'),
      identity: identity.toString('base64'),
      upgrades,
    }),
  )
  check(wire.length <= maxDesktopFeedBytes)
  return wire
}

function decode(value: unknown) {
  check(typeof value === 'string')
  const bytes = Buffer.from(value, 'base64')
  check(bytes.toString('base64') === value)
  return bytes
}

// Setup authenticates the same review as a refresh, but a manual editor
// has no enrolled source and must never receive an upgrade authorization.
export function verifyBrewReview(
  wire: Buffer,
  build: DesktopBuild,
  discovery: Omit<Discovery, 'installed'>,
  key: string,
  hashes?: SupervisorPins,
) {
  checkBrewArchive(build)
  check(wire.length <= maxDesktopFeedBytes && eligibleBrewVersion(build.version))
  const json = (bytes: Buffer) =>
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  const envelope = json(wire)
  const proof = decode(envelope.proof)
  const signer = desktopPublicKey(key)
  const body = proof.subarray(64)
  check(proof.length > 64 && verify(null, body, signer, proof.subarray(0, 64)))
  const record = json(body)
  const config: DesktopUpdateConfig = record.config
  check(desktopUpdateSource(config).minimumRevision <= discovery.revision)
  enrollmentKey(key, config)
  checkSupervisorPins(record.supervisor.hashes)
  const identity = decode(envelope.identity)
  const target = verifyBrewIdentity(identity, build.version, key)
  const { digest: feedDigest, revision, issuedAt, expiresAt } = discovery
  // Persist only the publisher's exact envelope, not arbitrary fields or
  // unrelated data hidden among the authorizations for other source versions.
  const upgrades = Object.entries(record.files).filter(([name]) => name.startsWith('Upgrades/'))
  const files = new Map([[`Identities/${target.version}.signed`, identity]])
  for (const [name, hash] of upgrades) {
    const data = decode(envelope.upgrades[name])
    check(data.length === 64 && digest(data) === hash)
    files.set(name, data)
  }
  check(brewFeed(proof, target.version, files).equals(wire))
  check(
    typeof record.inventory === 'string' &&
      /^[1-9]\d{0,4}:[a-f0-9]{64}$/.test(record.inventory) &&
      record.schema === 'irodori-brew-first-install-v1' &&
      record.tap === brewTap &&
      record.version === target.version &&
      record.url === build.url &&
      record.size === build.size &&
      record.sha256 === target.sha256 &&
      target.sha256 === build.sha256 &&
      record.cdhash === target.cdhash &&
      isDeepStrictEqual(record.discovery, { digest: feedDigest, revision, issuedAt, expiresAt }) &&
      record.supervisor.key === key &&
      record.supervisor.trial === (brewTrial ? true : undefined) &&
      (!hashes || isDeepStrictEqual(record.supervisor.hashes, hashes)) &&
      isDeepStrictEqual(record.runtime, brewRuntimePins) &&
      record.files[`Identities/${target.version}.signed`] === digest(identity) &&
      record.files[`Casks/${brewToken}.rb`] === digest(Buffer.from(target.cask)),
  )
  return {
    target,
    identity,
    proof,
    files,
    signer,
    inventory: record.inventory as string,
    config,
    hashes: record.supervisor.hashes as SupervisorPins,
  }
}

export function verifyBrewRefresh(
  wire: Buffer,
  build: DesktopBuild,
  discovery: Discovery,
  from: ReturnType<typeof verifyBrewIdentity>,
  key: string,
  hashes?: SupervisorPins,
) {
  const { target, identity, files, signer, inventory, config } = verifyBrewReview(
    wire,
    build,
    discovery,
    key,
    hashes,
  )
  const signature = files.get(`Upgrades/${discovery.installed}-${build.version}.sig`)
  const payload = brewUpgradePayload(discovery, build, from, target, Date.now())
  check(signature && verify(null, payload, signer, signature))
  return { target, identity, payload, inventory, config }
}
