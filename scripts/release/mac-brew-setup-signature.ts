// Run from an independently trusted checkout, not from the installer or
// download directory. Never extract the archive or execute any of its code.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, createPrivateKey, sign, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { readBrewFile, supervisorEnvironment } from '../../src/main/desktop-update-brew-files.ts'
import { eligibleBrewVersion } from '../../src/main/desktop-update-brew-proof.ts'
import {
  parseSetupReview,
  readSetupTrust,
  setupArchiveName,
  setupKeys,
  signedSetupPayload,
  verifySetupArchive,
} from '../../src/main/desktop-update-setup-proof.ts'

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
const { minimumRevision, publisher: key } = setupKeys(await readSetupTrust(trust))
const archive = join(directory, setupArchiveName(version))
const proof = `${archive}.signed`
const { bytes: input } = await readBrewFile(signing ? `${archive}.review` : proof, 4096)
const payload = signing ? input : signedSetupPayload(input, key)
if (signing) {
  assert.equal(
    createHash('sha256').update(payload).digest('hex'),
    approval,
    'Setup review changed.',
  )
}

const product = execFileSync('/usr/bin/sw_vers', ['-productVersion'], {
  env: supervisorEnvironment,
  encoding: 'utf8',
  timeout: 5000,
})
const record = parseSetupReview(payload, product, minimumRevision)
assert(record.version === version && record.review === review, 'Wrong first-install review.')
const unchanged = await verifySetupArchive(archive, record)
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
