// Run from an independently trusted checkout, not from the installer or
// download directory. Never extract the archive or execute any of its code.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, verify } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import {
  readBrewFile,
  supervisorEnvironment,
} from '../../src/main/desktop-updates/homebrew/files.ts'
import { eligibleBrewVersion } from '../../src/main/desktop-updates/homebrew/proof.ts'
import {
  parseSetupReview,
  readSetupTrust,
  setupArchiveName,
  setupKeys,
  signedSetupPayload,
  verifySetupArchive,
} from '../../src/main/desktop-updates/setup/proof.ts'
import { releaseSignature, signingArguments } from './release-signature.ts'

const { args, attended } = signingArguments(process.argv.slice(2), process.argv[2])
const [action, policy, source, version, review, approval] = args
const signing = action === 'sign'
assert(
  policy &&
    source &&
    review &&
    (signing ? args.length === 6 : action === 'verify' && args.length === 5),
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
const trusted = await readSetupTrust(trust)
const { minimumRevision, publisher: key } = setupKeys(trusted)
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
  const signature = await releaseSignature(
    attended,
    'setup',
    payload,
    key,
    `Setup ${version}, macOS ${record.macOS}, revision ${record.revision}\nZIP SHA-256: ${record.sha256}`,
    { revision: record.revision, config: trusted.config, enrollment: trusted.enrollment },
  )
  assert(verify(null, payload, key, signature), 'Wrong Setup signer.')
  await unchanged()
  await writeFile(proof, Buffer.concat([signature, payload]), { flag: 'wx', mode: 0o600 })
  console.log(`Signed Setup ${version}, revision ${record.revision}. Nothing published.`)
} else {
  await unchanged()
  console.log(`Verified Setup ${version}, revision ${record.revision}, SHA-256 ${record.sha256}.`)
}
