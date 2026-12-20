import { createPrivateKey, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  brewIdentity,
  brewToken,
  enrollmentKey,
  verifyBrewIdentity,
} from '../../src/main/desktop-update-brew-proof.ts'
import { desktopUpdateSource } from '../../src/main/desktop-update-source.ts'

// Offline release step. Both hashes come from the same independently audited
// package, not from a network response, an installed cask or a user's receipt.
const [config, pin, version, sha256, cdhash, output] = process.argv.slice(2)
if (!output || process.argv.length !== 8)
  throw new Error(
    'Usage: node scripts/release/mac-brew-enrollment.ts DESKTOP.json PUBLIC.der VERSION ZIP_SHA256 ARM64_CDHASH NEW_DIRECTORY < PRIVATE.pem',
  )
const discovery = JSON.parse(readFileSync(config, 'utf8'))
desktopUpdateSource(discovery)
const key = readFileSync(pin, 'base64')
enrollmentKey(key, discovery)
const { cask, payload } = brewIdentity(version, sha256, cdhash)
const signer = createPrivateKey(readFileSync(0))
if (signer.asymmetricKeyType !== 'ed25519') throw new Error('Expected an Ed25519 enrollment key.')
const proof = Buffer.concat([sign(null, payload, signer), payload])
verifyBrewIdentity(proof, version, key)

await mkdir(output, { mode: 0o700 })
await mkdir(join(output, 'Casks'))
await mkdir(join(output, 'Identities'))
await writeFile(join(output, 'Casks', `${brewToken}.rb`), cask, { flag: 'wx' })
await writeFile(join(output, 'Identities', `${version}.signed`), proof, { flag: 'wx' })
console.log(
  `Staged Homebrew registration files for ${version}. Nothing was published or installed.`,
)
