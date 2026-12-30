import { readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  brewIdentity,
  brewToken,
  eligibleBrewVersion,
  enrollmentKey,
  verifyBrewIdentity,
} from '../../src/main/desktop-updates/homebrew/proof.ts'
import { desktopUpdateSource } from '../../src/main/desktop-updates/discovery/source.ts'
import { releaseSignature, signingArguments } from './release-signature.ts'

// Both hashes come from the same independently audited
// package, not from a network response, an installed cask or a user's receipt.
const { args, attended } = signingArguments(process.argv.slice(2))
const [config, pin, version, sha256, cdhash, output] = args
if (!output || args.length !== 6)
  throw new Error(
    'Usage: node scripts/release/mac-brew-enrollment.ts DESKTOP.json PUBLIC.der VERSION ZIP_SHA256 ARM64_CDHASH NEW_DIRECTORY < PRIVATE.pem',
  )
const discovery = JSON.parse(readFileSync(config, 'utf8'))
desktopUpdateSource(discovery)
const key = readFileSync(pin, 'base64')
const publicKey = enrollmentKey(key, discovery)
if (!eligibleBrewVersion(version)) throw Error('Not a managed release version.')
const { cask, payload } = brewIdentity(version, sha256, cdhash)
const signature = await releaseSignature(
  attended,
  'enrollment',
  payload,
  publicKey,
  `Homebrew identity ${version}\nZIP SHA-256: ${sha256}\nCDHash: ${cdhash}`,
  { config: discovery },
)
const proof = Buffer.concat([signature, payload])
verifyBrewIdentity(proof, version, key)

await mkdir(output, { mode: 0o700 })
await mkdir(join(output, 'Casks'))
await mkdir(join(output, 'Identities'))
await writeFile(join(output, 'Casks', `${brewToken}.rb`), cask, { flag: 'wx' })
await writeFile(join(output, 'Identities', `${version}.signed`), proof, { flag: 'wx' })
console.log(
  `Staged Homebrew registration files for ${version}. Nothing was published or installed.`,
)
