// Offline release tools, not part of the editor. Only sign reads a private
// key. It consumes a small approved record, never an app, ZIP or build script.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, createPrivateKey, sign, verify } from 'node:crypto'
import { constants, readFileSync } from 'node:fs'
import { lstat, open, readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { desktopAsset, desktopFeedLifetime } from '../../src/main/desktop-releases.ts'
import {
  brewFile,
  readBrewFile,
  supervisorEnvironment,
} from '../../src/main/desktop-update-brew-files.ts'
import { codeRequirement, eligibleBrewVersion } from '../../src/main/desktop-update-brew-proof.ts'
import { maxBrewArchiveBytes } from '../../src/main/desktop-update-download.ts'
import { readSetupTrust, setupKeys } from '../../src/main/desktop-update-setup-proof.ts'

const sha = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex')
const encode = (value: unknown) => Buffer.from(JSON.stringify(value))
const hex = (value: string) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const chunkSize = 8 * 1024 ** 2
const recordLimit = 32 * 1024
const [action, root, expectedPolicy, directory, version, approval, destination] =
  process.argv.slice(2)
const usage = `Usage: node scripts/release/mac-bridge-trust.ts
  pins TRUST
  check-key TRUST POLICY_SHA256 desktop|enrollment|setup < PUBLIC.der
  review TRUST POLICY_SHA256 BUILD VERSION ZIP_SHA256
  sign TRUST POLICY_SHA256 RECORDS VERSION REVIEW_SHA256 < PRIVATE.pem
  stage TRUST POLICY_SHA256 DOWNLOAD VERSION REVIEW_SHA256 NEW_CHECKER.html`
const counts = new Map([
  ['pins', 2],
  ['check-key', 4],
  ['review', 6],
  ['sign', 6],
  ['stage', 7],
])
assert(root && counts.get(action) === process.argv.length - 2, usage)
const trust = await readSetupTrust(resolve(root))
const { keys, minimumRevision } = setupKeys(trust)
assert(keys.length === 1, 'Initial bridge requires one discovery key, not a rotation set.')
const desktop = trust.config.publicKeys[0]
const discovery = await readBrewFile(resolve(root, 'desktop.der'), 44)
assert(discovery.bytes.toString('base64') === desktop, 'Discovery key and desktop.json disagree.')
const fingerprints = {
  desktop: sha(discovery.bytes),
  enrollment: sha(Buffer.from(trust.enrollment, 'base64')),
  setup: sha(Buffer.from(trust.publisher, 'base64')),
}
const policy = sha(encode({ minimumRevision, ...fingerprints }))

// Web Crypto doesn't stream SHA-256. Sign ordered, fixed-size block digests
// alongside the ordinary whole-file digest so a browser needs only one block.
async function measure(path: string) {
  const before = await brewFile(path, maxBrewArchiveBytes)
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  const whole = createHash('sha256')
  const chunks: string[] = []
  const size = Number(before.size)
  const same = (info: typeof before) =>
    before.dev === info.dev && before.ino === info.ino && before.ctimeNs === info.ctimeNs
  try {
    assert(same(await file.stat({ bigint: true })), 'Bridge ZIP changed.')
    const block = Buffer.alloc(Math.min(chunkSize, size))
    for (let offset = 0; offset < size; offset += chunkSize) {
      const part = block.subarray(0, Math.min(chunkSize, size - offset))
      let n = 0
      while (n < part.length) {
        const { bytesRead } = await file.read(part, n, part.length - n, null)
        assert(bytesRead, 'Truncated bridge ZIP.')
        n += bytesRead
      }
      whole.update(part)
      chunks.push(sha(part))
    }
  } finally {
    await file.close()
  }
  const unchanged = async () => {
    assert(same(await brewFile(path, maxBrewArchiveBytes)), 'Bridge ZIP changed.')
  }
  await unchanged()
  return { size, sha256: whole.digest('hex'), chunks, unchanged }
}

// Check the wrapper's actual output, not merely a checksum next to the ZIP.
async function review(path: string) {
  assert(process.platform === 'darwin' && process.arch === 'arm64' && process.getuid!() > 0)
  const { inventory } = await import('./mac-brew-review.ts')
  const { size, sha256, chunks, unchanged } = await measure(path)
  assert(sha256 === approval, 'Not the independently approved ZIP.')
  const app = resolve(directory, 'unpacked/Irodori.app')
  const main = join(app, 'Contents/Resources/app/out/main')
  const tree = inventory(path, '--zip')
  assert.equal(inventory(app), tree, 'Bridge ZIP and extraction differ.')
  const seal = spawnSync('/usr/bin/codesign', ['-d', '--verbose=3', '--arch', 'arm64', app], {
    env: supervisorEnvironment,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: 30_000,
  })
  assert(seal.status === 0, 'Could not inspect the bridge seal.')
  const cdhash = /^CDHash=([a-f0-9]{40})$/m.exec(seal.stderr)?.[1]
  assert(cdhash, 'Missing arm64 CDHash.')
  execFileSync(
    '/usr/bin/codesign',
    ['--verify', '--deep', '--strict', '--arch', 'arm64', codeRequirement(version, cdhash), app],
    {
      env: supervisorEnvironment,
      timeout: 120_000,
    },
  )
  const marker = await readBrewFile(join(main, 'setup-bridge.json'), 4096)
  assert.deepEqual(JSON.parse(marker.bytes.toString()), trust, 'Wrong bridge policy.')
  const entry = await readBrewFile(join(main, 'index.js'), 16 * 1024 ** 2)
  for (const pin of [desktop, trust.enrollment, trust.publisher, 'verify-irodori-setup'])
    assert(entry.bytes.includes(pin), 'Missing bridge verifier or public pin.')
  const admission = await lstat(join(main, 'homebrew-admission.json')).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  assert(!admission, 'Not a manual bridge.')
  await unchanged()
  const issuedAt = Date.now()
  return { size, sha256, chunks, cdhash, tree, issuedAt, expiresAt: issuedAt + desktopFeedLifetime }
}

function payload(record: Awaited<ReturnType<typeof review>>) {
  const { size, sha256, chunks, cdhash, tree, issuedAt, expiresAt } = record
  assert(Number.isSafeInteger(size) && size > 0 && size <= maxBrewArchiveBytes && hex(sha256))
  assert(
    Array.isArray(chunks) && chunks.length === Math.ceil(size / chunkSize) && chunks.every(hex),
  )
  assert(typeof cdhash === 'string' && /^[0-9a-f]{40}$/.test(cdhash))
  assert(typeof tree === 'string' && /^[1-9]\d{0,4}:[0-9a-f]{64}$/.test(tree))
  const now = Date.now()
  assert(
    Number.isSafeInteger(issuedAt) &&
      Number.isSafeInteger(expiresAt) &&
      issuedAt > 0 &&
      issuedAt <= now &&
      now < expiresAt &&
      expiresAt - issuedAt <= desktopFeedLifetime,
    'Stale or invalid bridge approval.',
  )
  return encode({
    schema: 'irodori-manual-bridge-macos-arm64-v1',
    version,
    url: desktopAsset(version, 'darwin').url,
    policy,
    issuedAt,
    expiresAt,
    cdhash,
    tree,
    size,
    sha256,
    chunkSize,
    chunks,
  })
}

async function bridge() {
  assert(
    eligibleBrewVersion(version) && hex(approval),
    'Expected a new stable Mac bridge and SHA-256.',
  )
  const source = resolve(directory)
  const trusted = resolve(root)
  assert(
    (await realpath(source)) === source &&
      source !== trusted &&
      !source.startsWith(trusted + sep) &&
      !trusted.startsWith(source + sep),
    'Separate trust and release directories required.',
  )
  const filename = basename(desktopAsset(version, 'darwin').url)
  const archive = join(source, filename)
  const proof = `${archive}.bridge.signed`
  const draft = `${archive}.bridge.review`
  const output = async (path: string, data: Buffer | string) =>
    writeFile(path, data, { mode: 0o600, flag: 'wx' })
  if (action === 'review') {
    const bytes = payload(await review(archive))
    await output(draft, bytes)
    console.log(bytes.toString())
    console.log(`Bridge review SHA-256: ${sha(bytes)}`)
    return
  }
  const signing = action === 'sign'
  const { bytes } = await readBrewFile(signing ? draft : proof, recordLimit)
  const body = signing ? bytes : bytes.subarray(64)
  if (!signing)
    assert(verify(null, body, keys[0], bytes.subarray(0, 64)), 'Invalid bridge signature.')
  assert(sha(body) === approval, 'Bridge review changed.')
  const record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))
  assert(payload(record).equals(body), 'Wrong bridge version, policy or record format.')
  if (signing) {
    const signer = createPrivateKey(readFileSync(0))
    assert(signer.asymmetricKeyType === 'ed25519', 'Expected Ed25519 key.')
    const signature = sign(null, body, signer)
    assert(verify(null, body, keys[0], signature), 'Wrong bridge signer.')
    payload(record)
    await output(proof, Buffer.concat([signature, body]))
    console.log(`Signed bridge ${version}. Nothing published.`)
    return
  }
  const target = resolve(destination)
  assert(
    target.endsWith('.html') &&
      (await realpath(dirname(target))) === dirname(target) &&
      !target.startsWith(source + sep) &&
      !target.startsWith(trusted + sep),
    'Stage a new HTML file outside trust and downloads.',
  )
  const { size, sha256, chunks, unchanged } = await measure(archive)
  assert(size === record.size && sha256 === record.sha256, 'Bridge ZIP mismatch.')
  assert.deepEqual(chunks, record.chunks, 'Bridge block mismatch.')
  const template = (
    await readFile(join(import.meta.dirname, 'mac-bridge-check.html'), 'utf8')
  ).replaceAll('\r\n', '\n')
  const checker = template
    .replace('__PUBLIC_KEY__', desktop)
    .replace('__APPROVAL__', approval)
    .replace('__SIGNED_RECORD__', bytes.toString('base64'))
  const script = /<script>([\s\S]+?)<\/script>/.exec(checker)![1]
  const html = checker.replace(
    '__SCRIPT_HASH__',
    createHash('sha256').update(script).digest('base64'),
  )
  await unchanged()
  payload(record)
  await output(target, html)
  console.log(`Checker SHA-256: ${sha(html)}. Deliver independently. Nothing uploaded.`)
}

if (action === 'pins') {
  console.log(JSON.stringify({ minimumRevision, ...fingerprints }, null, 2))
  console.log(`Policy SHA-256: ${policy}`)
} else {
  assert(expectedPolicy === policy, 'Public key roles or revision floor changed.')
  if (action === 'check-key') {
    const role = directory
    assert(role === 'desktop' || role === 'enrollment' || role === 'setup', usage)
    assert(sha(readFileSync(0)) === fingerprints[role], 'Wrong restored public key.')
    console.log(`Matched ${role} public key.`)
  } else await bridge()
}
