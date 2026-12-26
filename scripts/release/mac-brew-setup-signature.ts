// Run from an independently trusted checkout, not from the installer or
// download directory. Never extract the archive or execute any of its code.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, createPrivateKey, sign, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { verifyDesktopArchive } from '../../src/main/desktop-releases.ts'
import {
  brewFile,
  readBrewFile,
  supervisorEnvironment,
} from '../../src/main/desktop-update-brew-files.ts'
import { eligibleBrewVersion, enrollmentKey } from '../../src/main/desktop-update-brew-proof.ts'
import { desktopPublicKey, desktopUpdateSource } from '../../src/main/desktop-update-source.ts'
import { setupArchiveName, setupPayload } from './mac-brew-setup-proof.ts'

const [action, policy, source, version, review, approval] = process.argv.slice(2)
const signing = action === 'sign'
assert(
  policy &&
    source &&
    review &&
    (signing ? process.argv.length === 8 : action === 'verify' && process.argv.length === 7),
  'Usage: node scripts/release/mac-brew-setup-signature.ts sign|verify TRUST DIRECTORY VERSION REVIEW_SHA256 [SETUP_REVIEW_SHA256]',
)
assert(process.platform === 'darwin' && process.arch === 'arm64' && process.getuid!() > 0)
assert(eligibleBrewVersion(version), 'Not a managed release version.')
const trust = resolve(policy)
const directory = resolve(source)
assert(
  trust !== directory && !trust.startsWith(directory + sep) && !directory.startsWith(trust + sep),
  'Use separate trust and download directories.',
)
const read = async (path: string, limit: number) => (await readBrewFile(path, limit)).bytes
const config = JSON.parse((await read(join(trust, 'desktop.json'), 4096)).toString())
const { minimumRevision } = desktopUpdateSource(config)
const enrollment = (await read(join(trust, 'enrollment.der'), 44)).toString('base64')
enrollmentKey(enrollment, config)
const publisher = (await read(join(trust, 'setup.der'), 44)).toString('base64')
assert(
  publisher !== enrollment && !config.publicKeys.includes(publisher),
  'Use a separate Setup key.',
)
const key = desktopPublicKey(publisher)
const archive = join(directory, setupArchiveName(version))
const proof = `${archive}.signed`
const input = await read(signing ? `${archive}.review` : proof, 4096)
const payload = signing ? input : input.subarray(64)
if (signing) {
  assert.equal(
    createHash('sha256').update(payload).digest('hex'),
    approval,
    'Setup review changed.',
  )
} else {
  assert(verify(null, payload, key, input.subarray(0, 64)), 'Invalid Setup signature.')
}

const record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload))
assert(setupPayload(record).equals(payload), 'Noncanonical setup review.')
assert(record.version === version && record.review === review, 'Wrong first-install review.')
assert(record.revision >= minimumRevision, 'Stale discovery revision.')
const product = execFileSync('/usr/bin/sw_vers', ['-productVersion'], {
  env: supervisorEnvironment,
  encoding: 'utf8',
  timeout: 5000,
})
assert(product.startsWith(`${record.macOS}.`), 'Setup catalog is for a different macOS version.')
const before = await brewFile(archive, record.size)
const checked = await verifyDesktopArchive(archive, record)
const unchanged = async () => {
  const current = await brewFile(archive, record.size)
  for (const info of [before, current])
    assert(
      checked.dev === info.dev && checked.ino === info.ino && checked.ctimeNs === info.ctimeNs,
      'Setup changed during verification.',
    )
  assert(Date.now() < record.expiresAt, 'Setup expired during verification.')
}
if (signing) {
  const signer = createPrivateKey(readFileSync(0))
  assert.equal(signer.asymmetricKeyType, 'ed25519')
  const signature = sign(null, payload, signer)
  assert(verify(null, payload, key, signature), 'Wrong Setup signer.')
  await unchanged()
  await writeFile(proof, Buffer.concat([signature, payload]), { flag: 'wx', mode: 0o600 })
  console.log(`Signed Setup ${version}, revision ${record.revision}. Nothing published.`)
} else {
  await unchanged()
  console.log(`Verified Setup ${version}, revision ${record.revision}, SHA-256 ${record.sha256}.`)
}
