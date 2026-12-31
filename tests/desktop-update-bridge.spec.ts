import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  desktopFeedLifetime,
  verifyDesktopFeed,
} from '../src/main/desktop-updates/discovery/releases'
import { trialVersions } from '../src/main/desktop-updates/homebrew/layout'
import { parseSetupReview, signedSetupPayload } from '../src/main/desktop-updates/setup/proof'
import { dir, signedBundle } from './desktop-update-brew.helpers'

const tool = resolve('scripts/release/mac-bridge-trust.ts')
const version = '1.2.3'
const filename = `Irodori-${version}-macos-arm64.zip`
const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
const desktop = generateKeyPairSync('ed25519')
const enrollment = generateKeyPairSync('ed25519')
const setup = generateKeyPairSync('ed25519')
const der = (key: KeyObject) => key.export({ type: 'spki', format: 'der' })
const config = {
  minimumRevision: 12,
  publicKeys: [der(desktop.publicKey).toString('base64')],
  installation: 'manual',
}
const pins = {
  minimumRevision: config.minimumRevision,
  desktop: sha(der(desktop.publicKey)),
  enrollment: sha(der(enrollment.publicKey)),
  setup: sha(der(setup.publicKey)),
}
const policy = sha(JSON.stringify(pins))
let root: string
let trust: string
let build: string
let zip: string
let html: string

test.beforeEach(() => {
  root = mkdtempSync(join(realpathSync(tmpdir()), 'irodori-bridge-'))
  trust = join(root, 'trust')
  build = join(root, 'build')
  zip = join(build, filename)
  html = join(root, 'check.html')
  dir(trust)
  dir(build)
  writeFileSync(join(trust, 'desktop.json'), JSON.stringify(config))
  for (const [name, pair] of Object.entries({ desktop, enrollment, setup }))
    writeFileSync(join(trust, `${name}.der`), der(pair.publicKey))
})
test.afterEach(() => rmSync(root, { force: true, recursive: true }))

function cli(action: string, args: string[], input?: string | Buffer) {
  return execFileSync(process.execPath, [tool, action, trust, ...args], {
    cwd: root,
    encoding: 'utf8',
    stdio: 'pipe',
    input,
  })
}

test('independent fingerprints bind each restored public key to its role and revision floor', () => {
  const [values, digest] = cli('pins', []).trim().split('\nPolicy SHA-256: ')
  expect(JSON.parse(values)).toEqual(pins)
  expect(digest).toBe(policy)
  for (const [role, pair] of Object.entries({ desktop, enrollment, setup })) {
    const key = der(pair.publicKey)
    expect(cli('check-key', [policy, role], key)).toContain(`Matched ${role}`)
    expect(() => cli('check-key', [policy, role], Buffer.concat([key, Buffer.of(0)]))).toThrow()
  }
  expect(() => cli('check-key', [policy, 'desktop'], der(setup.publicKey))).toThrow(
    /Wrong restored/,
  )
  writeFileSync(join(trust, 'desktop.der'), der(setup.publicKey))
  expect(() => cli('pins', [])).toThrow(/disagree/)
  writeFileSync(join(trust, 'desktop.der'), der(desktop.publicKey))
  writeFileSync(join(trust, 'desktop.json'), JSON.stringify({ ...config, minimumRevision: 11 }))
  expect(() => cli('check-key', [policy, 'desktop'], der(desktop.publicKey))).toThrow(
    /floor changed/,
  )
  writeFileSync(join(trust, 'setup.der'), der(enrollment.publicKey))
  expect(() => cli('pins', [])).toThrow(/separate Setup key/)
})

test.describe('private Apple Silicon bridge', () => {
  test.skip(process.platform !== 'darwin' || process.arch !== 'arm64', 'Apple Silicon only.')

  function prepare() {
    const app = join(build, 'unpacked/Irodori.app')
    const main = join(app, 'Contents/Resources/app/out/main')
    dir(main)
    const marker = {
      config,
      enrollment: der(enrollment.publicKey).toString('base64'),
      publisher: der(setup.publicKey).toString('base64'),
    }
    writeFileSync(join(main, 'setup-bridge.json'), JSON.stringify(marker))
    // Inert signed bundle, with enough incompressible bytes for a partial second block.
    writeFileSync(join(main, 'index.js'), `// verify-irodori-setup ${JSON.stringify(marker)}`)
    writeFileSync(join(main, 'padding'), randomBytes(8 * 1024 ** 2))
    signedBundle(app, version)
    execFileSync('/usr/bin/ditto', [
      '--norsrc',
      '--noextattr',
      '--noacl',
      '-ck',
      '--keepParent',
      app,
      zip,
    ])
    const bytes = readFileSync(zip)
    const review = (hash = sha(bytes), target = version) =>
      cli('review', [policy, build, target, hash])
    const records = join(root, 'records')
    dir(records)
    const draft = join(records, `${filename}.bridge.review`)
    const proof = join(records, `${filename}.bridge.signed`)
    const signReview = (approval: string, signer = desktop.privateKey) =>
      cli(
        'sign',
        [policy, records, version, approval],
        signer.export({ format: 'pem', type: 'pkcs8' }),
      )
    const stage = (approval: string, target = html) =>
      cli('stage', [policy, build, version, approval, target])
    return { main, bytes, review, draft, proof, signReview, stage }
  }

  test('only an approved, sealed manual bridge can produce a separate checker', () => {
    const f = prepare()
    expect(() => f.review('ab'.repeat(32))).toThrow(/independently approved ZIP/)
    for (const target of ['0.3.14', '0.3.15', '0.3.16', ...trialVersions])
      expect(() => f.review(sha(f.bytes), target)).toThrow(/new stable Mac bridge/)
    expect(existsSync(zip + '.bridge.review')).toBe(false)
    f.review()
    copyFileSync(zip + '.bridge.review', f.draft)
    const data = readFileSync(f.draft)
    const approval = sha(data)
    const record = JSON.parse(data.toString())
    expect(record.policy).toBe(policy)
    expect(record.chunks).toEqual([
      sha(f.bytes.subarray(0, record.chunkSize)),
      sha(f.bytes.subarray(record.chunkSize)),
    ])
    expect(() => f.signReview('cd'.repeat(32))).toThrow(/review changed/)
    expect(() => f.signReview(approval, setup.privateKey)).toThrow(/Wrong bridge signer/)
    for (const patch of [
      { issuedAt: Date.now() - 1000, expiresAt: Date.now() - 1 },
      { expiresAt: record.issuedAt + desktopFeedLifetime + 1 },
      { version: '1.2.4' },
      { policy: 'cd'.repeat(32) },
      { chunks: record.chunks.slice(1) },
      { url: 'https://other.invalid/file.zip' },
      { extra: 'unexpected' },
    ]) {
      const bad = JSON.stringify({ ...record, ...patch })
      writeFileSync(f.draft, bad)
      expect(() => f.signReview(sha(bad))).toThrow()
      expect(existsSync(f.proof)).toBe(false)
    }
    writeFileSync(f.draft, data)
    f.signReview(approval)
    expect(() => f.signReview(approval)).toThrow(/EEXIST/)
    const proof = readFileSync(f.proof)
    expect(() => verifyDesktopFeed(proof, [desktop.publicKey], 1)).toThrow()
    expect(() => signedSetupPayload(proof, setup.publicKey)).toThrow()
    expect(() => parseSetupReview(proof.subarray(64), '27.0', 1)).toThrow()
    const signature = sign(null, data, enrollment.privateKey)
    writeFileSync(zip + '.bridge.signed', Buffer.concat([signature, data]))
    expect(() => f.stage(approval)).toThrow(/Invalid bridge signature/)
    writeFileSync(zip + '.bridge.signed', proof)
    expect(() => f.stage(approval, join(build, 'unsafe.html'))).toThrow(/outside trust/)
    symlinkSync(build, join(root, 'alias'))
    expect(() => f.stage(approval, join(root, 'alias/check.html'))).toThrow(/outside trust/)
    expect(() => f.stage('ab'.repeat(32))).toThrow(/review changed/)
    writeFileSync(zip, Buffer.alloc(f.bytes.length))
    expect(() => f.stage(approval)).toThrow(/ZIP mismatch/)
    expect(existsSync(html)).toBe(false)
    writeFileSync(zip, f.bytes)
    const message = f.stage(approval)
    const checker = readFileSync(html, 'utf8')
    expect(message).toContain(sha(checker))
    expect(checker).not.toContain(root)
    expect(checker).not.toContain('PRIVATE KEY')
    expect(checker).not.toContain('__SIGNED_RECORD__')
    expect(() => f.stage(approval)).toThrow(/EEXIST/)
    expect(readFileSync(html, 'utf8')).toBe(checker)
    expect(readdirSync(trust).sort()).toEqual([
      'desktop.der',
      'desktop.json',
      'enrollment.der',
      'setup.der',
    ])
    unlinkSync(zip + '.bridge.review')
    writeFileSync(join(f.main, 'index.js'), 'different')
    expect(() => f.review()).toThrow(/extraction differ/)
  })

  test('offline browser checks every block, rejects replacements and retires stale success', async ({
    page,
    context,
  }) => {
    const f = prepare()
    f.review()
    copyFileSync(zip + '.bridge.review', f.draft)
    const data = readFileSync(f.draft)
    f.signReview(sha(data))
    copyFileSync(f.proof, zip + '.bridge.signed')
    f.stage(sha(data))
    const requests: string[] = []
    await context.setOffline(true)
    page.on('request', (request) => {
      if (!request.url().startsWith('file:')) requests.push(request.url())
    })
    await page.goto(pathToFileURL(html).href)
    const picker = page.getByLabel(filename)
    const result = page.getByRole('status')
    await expect(picker).toBeEnabled()
    await picker.setInputFiles(zip)
    await expect(result).toHaveAttribute('data-state', 'ok')
    await picker.evaluate((element: HTMLInputElement) => {
      element.dispatchEvent(new Event('change'))
      document.querySelector('button')!.click()
    })
    await expect(result).toContainText('Choose the ZIP')
    await expect(page.getByRole('progressbar')).toHaveCount(0)
    for (const index of [0, f.bytes.length - 1]) {
      const buffer = Buffer.from(f.bytes)
      buffer[index] ^= 1
      await picker.setInputFiles({ name: filename, mimeType: 'application/zip', buffer })
      await expect(result).toHaveAttribute('data-state', 'error')
    }
    await picker.setInputFiles({ name: 'other.zip', mimeType: 'application/zip', buffer: f.bytes })
    await expect(result).toHaveAttribute('data-state', 'error')
    await picker.setInputFiles(zip)
    await expect(result).toHaveAttribute('data-state', 'ok')
    await page.clock.setFixedTime(new Date(JSON.parse(data.toString()).expiresAt))
    await expect(picker).toBeDisabled()
    await expect(result).toContainText('out of date')
    expect(requests).toEqual([])
  })
})
