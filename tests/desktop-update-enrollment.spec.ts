import { expect, test } from '@playwright/test'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { generateKeyPairSync, sign } from 'node:crypto'
import { once } from 'node:events'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrewEnrollment } from '../src/main/desktop-update-brew'
import {
  brewIdentity,
  enrollmentKey,
  verifyBrewIdentity,
} from '../src/main/desktop-update-brew-proof'
import { verifyDesktopFeed } from '../src/main/desktop-releases'
import { config, feed, signed } from './desktop-updates.helpers'

const version = '1.2.3'
const archive = 'ab'.repeat(32)
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const der = publicKey.export({ type: 'spki', format: 'der' })
const key = der.toString('base64')
const seal = (bytes: Buffer) => Buffer.concat([sign(null, bytes, privateKey), bytes])
const dir = (path: string) => mkdirSync(path, { mode: 0o700, recursive: true })
let root: string
test.beforeEach(() => {
  root = mkdtempSync(join(realpathSync(tmpdir()), 'irodori-registration-'))
})
test.afterEach(() => rmSync(root, { force: true, recursive: true }))

test('the offline signer stages only a fixed recipe and an independent enrollment proof', () => {
  const pin = join(root, 'public.der')
  const discovery = join(root, 'public.json')
  const destination = join(root, 'out')
  const cdhash = 'f7'.repeat(20)
  writeFileSync(pin, der)
  writeFileSync(discovery, JSON.stringify(config))
  const stage = () =>
    execFileSync(
      process.execPath,
      [
        'scripts/release/mac-brew-enrollment.ts',
        discovery,
        pin,
        version,
        archive,
        cdhash,
        destination,
      ],
      { input: privateKey.export({ type: 'pkcs8', format: 'pem' }), stdio: 'pipe' },
    )
  stage()
  expect(readdirSync(destination, { recursive: true }).sort()).toEqual([
    'Casks',
    'Casks/irodori.rb',
    'Identities',
    'Identities/1.2.3.signed',
  ])
  const proof = readFileSync(join(destination, 'Identities/1.2.3.signed'))
  const result = verifyBrewIdentity(proof, version, key)
  expect(result.cdhash).toBe(cdhash)
  expect(result.cask).toBe(readFileSync(join(destination, 'Casks/irodori.rb'), 'utf8'))
  expect(result.cask).toContain(
    'url "https://github.com/VaclavKlima/Irodori/releases/download/v1.2.3/Irodori-1.2.3-macos-arm64.zip"',
  )
  expect(result.cask).toContain(`sha256 "${archive}"`)
  expect(result.cask).toContain('app "Irodori.app"')
  expect(stage).toThrow(/EEXIST/)
  expect(() => verifyDesktopFeed(proof, [publicKey], 1)).toThrow()
  expect(() => verifyBrewIdentity(signed(feed()), version, config.publicKeys[0])).toThrow()
  expect(() => enrollmentKey(config.publicKeys[0], config)).toThrow(/independent/)
  expect(() => enrollmentKey(key, null)).toThrow(/independent/)
  expect(() => verifyBrewIdentity(proof, version, config.publicKeys[0])).toThrow(/signature/)
  expect(() => verifyBrewIdentity(proof, '1.2.4', key)).toThrow(/Mismatched/)
  expect(() =>
    verifyBrewIdentity(seal(Buffer.concat([result.payload, Buffer.from(' ')])), version, key),
  ).toThrow()
  for (const v of ['0.3.11', '1.2.3-beta', '../1.2.3', '1.2.3\n'])
    expect(() => brewIdentity(v, archive, cdhash)).toThrow()
  expect(() => brewIdentity(version, 'not a digest', cdhash)).toThrow()
  expect(() => brewIdentity(version, archive, 'invalid')).toThrow()
})

// Use a disposable, ad-hoc signed non-GUI process. No Homebrew command,
// installed editor, LaunchServices, profile, or connection to a feed is needed.
async function fixture(run: (f: ReturnType<typeof setup>) => Promise<void>) {
  const f = setup()
  const closed = once(f.child, 'close')
  try {
    await once(f.child, 'spawn')
    await run(f)
  } finally {
    f.child.stdin.end()
    await closed
  }
}

function setup() {
  const home = join(root, 'home')
  const prefix = join(root, 'prefix')
  const profile = join(home, 'Library/Application Support/Irodori')
  const apps = join(home, 'Applications/Irodori (Homebrew)')
  const bundle = join(apps, 'Irodori.app')
  const executable = join(bundle, 'Contents/MacOS/Irodori')
  const marker = join(profile, 'homebrew-enrollment.json')
  const room = join(prefix, 'Caskroom/irodori')
  const link = join(room, version, 'Irodori.app')
  const meta = join(room, '.metadata')
  const saved = join(meta, version, '20261220010101.000/Casks')
  const receipt = join(meta, 'INSTALL_RECEIPT.json')
  const settings = join(meta, 'config.json')
  const tap = join(prefix, 'Library/Taps/vaclavklima/homebrew-irodori')
  const recipe = join(tap, 'Casks/irodori.rb')
  const identities = join(tap, 'Identities')
  const pins = join(prefix, 'var/homebrew/pinned_casks')
  for (const path of [
    profile,
    join(bundle, 'Contents/MacOS'),
    join(bundle, 'Contents/Resources'),
    join(prefix, 'bin'),
    join(room, version),
    saved,
    join(tap, 'Casks'),
    identities,
    pins,
  ])
    dir(path)
  writeFileSync(join(prefix, 'bin/brew'), 'must not run', { mode: 0o700 })
  writeFileSync(
    join(bundle, 'Contents/Info.plist'),
    JSON.stringify({
      CFBundleExecutable: 'Irodori',
      CFBundleIdentifier: 'io.github.vaclavklima.Irodori',
      CFBundlePackageType: 'APPL',
      CFBundleVersion: version,
      CFBundleShortVersionString: version,
      LSMinimumSystemVersion: '26.0',
    }),
  )
  execFileSync('/usr/bin/plutil', ['-convert', 'xml1', join(bundle, 'Contents/Info.plist')])
  copyFileSync('/bin/cat', executable)
  chmodSync(executable, 0o755)
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', bundle], {
    stdio: 'pipe',
  })
  const display = spawnSync('/usr/bin/codesign', ['-d', '--verbose=3', '--arch', 'arm64', bundle], {
    encoding: 'utf8',
  })
  expect(display.status, display.stderr).toBe(0)
  const cdhash = /^CDHash=([a-f0-9]{40})$/m.exec(display.stderr)![1]
  function publish(v: string, hash = cdhash) {
    const identity = brewIdentity(v, archive, hash)
    writeFileSync(recipe, identity.cask)
    writeFileSync(join(identities, `${v}.signed`), seal(identity.payload))
  }
  publish(version)
  symlinkSync(bundle, link)
  // Homebrew 7.0.18 Cask::Tab and Cask::Config, simple app-only artifact.
  const tab = {
    homebrew_version: '7.0.18',
    loaded_from_api: false,
    loaded_from_internal_api: false,
    installed_on_request: true,
    arch: 'arm64',
    uninstall_flight_blocks: false,
    runtime_dependencies: {},
    uninstall_artifacts: [{ app: ['Irodori.app'] }],
    source: { tap: 'vaclavklima/irodori', path: recipe, tap_git_head: 'a1'.repeat(20), version },
  }
  writeFileSync(receipt, JSON.stringify(tab))
  writeFileSync(settings, JSON.stringify({ explicit: { appdir: apps } }))
  writeFileSync(join(saved, 'irodori.json'), '{}')
  const child = spawn(executable, [], { stdio: ['pipe', 'ignore', 'ignore'], timeout: 20_000 })
  const copy = { home, prefix, profile, executable, version, pid: child.pid!, key }
  const registration = new BrewEnrollment(copy)
  return {
    registration,
    copy,
    child,
    bundle,
    profile,
    marker,
    receipt,
    tab,
    room,
    link,
    saved,
    settings,
    recipe,
    pins,
    publish,
  }
}

test.describe('Apple Silicon installation evidence', () => {
  test.skip(process.platform !== 'darwin' || process.arch !== 'arm64', 'Apple Silicon only.')
  const current = () => true
  const confirm = async () => true

  test('only explicit review binds this copy; an authenticated tap refresh is not an upgrade', async () => {
    await fixture(async ({ registration, copy, marker, profile, publish, receipt }) => {
      const original = readFileSync(receipt)
      expect(await registration.registered()).toBe(false)
      await registration.review(async () => false, current)
      let open = true
      await registration.review(
        async () => {
          open = false
          return true
        },
        () => open,
      )
      expect(readdirSync(profile)).toEqual([])
      await registration.review(async (registered) => {
        expect(registered).toBe(false)
        return true
      }, current)
      expect(lstatSync(marker).mode & 0o777).toBe(0o600)
      expect(readFileSync(marker, 'utf8')).not.toContain(root)
      publish('1.2.4', 'f7'.repeat(20))
      const reopened = new BrewEnrollment(copy)
      expect(await reopened.registered()).toBe(true)
      await reopened.review(async (registered) => {
        expect(registered).toBe(true)
        return true
      }, current)
      expect(readdirSync(profile)).toEqual([])
      expect(readFileSync(receipt)).toEqual(original)
    })
  })

  test('manual copies, other processes, isolated profiles, stale versions and untrusted pins fail closed', async () => {
    await fixture(async ({ copy, marker, registration, publish }) => {
      for (const change of [
        { executable: join(copy.home, 'Applications/Irodori.app/Contents/MacOS/Irodori') },
        { pid: process.pid },
        { profile: root },
        { version: '0.3.11' },
        { key: config.publicKeys[0] },
      ])
        await expect(
          new BrewEnrollment({ ...copy, ...change }).review(confirm, current),
        ).rejects.toThrow()
      publish(version, 'ee'.repeat(20))
      await expect(registration.review(confirm, current)).rejects.toThrow()
      expect(existsSync(marker)).toBe(false)
    })
  })

  test('a receipt must identify one requested, versioned app from our exact tap and destination', async () => {
    await fixture(async ({ tab, registration, receipt, settings, marker }) => {
      for (const change of [
        { homebrew_version: '6.9.9' },
        { homebrew_version: '8.0.0' },
        { installed_on_request: false },
        { arch: 'x86_64' },
        { loaded_from_api: true },
        { uninstall_flight_blocks: true },
        { uninstall_artifacts: [...tab.uninstall_artifacts, { app: ['Other.app'] }] },
        { runtime_dependencies: { formula: [{}] } },
        ...[
          { version: '1.2.4' },
          { tap: 'third/party' },
          { path: root },
          { tap_git_head: null },
        ].map((patch) => ({ source: { ...tab.source, ...patch } })),
      ]) {
        writeFileSync(receipt, JSON.stringify({ ...tab, ...change }))
        await expect(registration.review(confirm, current)).rejects.toThrow()
      }
      writeFileSync(receipt, JSON.stringify(tab))
      writeFileSync(settings, JSON.stringify({ explicit: { appdir: '/Applications' } }))
      await expect(registration.review(confirm, current)).rejects.toThrow()
      expect(existsSync(marker)).toBe(false)
    })
  })

  test('a change to the signed recipe during review invalidates the action', async () => {
    await fixture(async ({ registration, publish, marker }) => {
      await expect(
        registration.review(async () => {
          publish('1.2.4', 'b2'.repeat(20))
          return true
        }, current),
      ).rejects.toThrow()
      expect(existsSync(marker)).toBe(false)
      publish('1.2.2')
      await expect(registration.review(confirm, current)).rejects.toThrow()
      expect(existsSync(marker)).toBe(false)
    })
  })

  test('unexpected links, residue, a pinned cask and unsigned Ruby changes stop before confirmation', async () => {
    await fixture(async ({ registration, link, room, receipt, pins, recipe, saved, bundle }) => {
      let prompts = 0
      const refuse = () =>
        expect(
          registration.review(async () => {
            prompts++
            return true
          }, current),
        ).rejects.toThrow()
      const alias = join(root, 'alias')
      symlinkSync(bundle, alias)
      unlinkSync(link)
      symlinkSync(alias, link)
      await refuse()
      unlinkSync(link)
      symlinkSync(bundle, link)
      for (const path of [join(room, '1.2.2'), join(saved, 'irodori.rb'), join(pins, 'irodori')]) {
        symlinkSync(room, path)
        await refuse()
        unlinkSync(path)
      }
      const linked = join(root, 'other')
      linkSync(receipt, linked)
      await refuse()
      unlinkSync(linked)
      chmodSync(receipt, 0o666)
      await refuse()
      chmodSync(receipt, 0o600)
      writeFileSync(recipe, readFileSync(recipe, 'utf8') + '# changed\n')
      await refuse()
      expect(prompts).toBe(0)
    })
  })

  test('a receipt swapped during or after consent cannot transfer ownership', async () => {
    await fixture(async ({ registration, receipt, marker }) => {
      const replace = () => {
        copyFileSync(receipt, join(root, 'new'))
        renameSync(join(root, 'new'), receipt)
      }
      await expect(
        registration.review(async () => {
          replace()
          return true
        }, current),
      ).rejects.toThrow()
      expect(existsSync(marker)).toBe(false)
      await registration.review(confirm, current)
      const saved = readFileSync(marker)
      replace()
      await expect(registration.registered()).rejects.toThrow()
      await expect(registration.review(confirm, current)).rejects.toThrow()
      expect(readFileSync(marker)).toEqual(saved)
    })
  })

  test('a registration never follows a profile change or overwrites unknown state', async () => {
    await fixture(async ({ registration, marker, profile }) => {
      await registration.review(confirm, current)
      const saved = readFileSync(marker)
      const old = join(root, 'old-profile')
      renameSync(profile, old)
      dir(profile)
      writeFileSync(marker, saved, { mode: 0o600 })
      await expect(registration.registered()).rejects.toThrow()
      unlinkSync(marker)
      symlinkSync(join(old, 'homebrew-enrollment.json'), marker)
      await expect(registration.review(confirm, current)).rejects.toThrow()
      expect(readFileSync(marker)).toEqual(saved)
      unlinkSync(marker)
      writeFileSync(marker, 'unrelated', { mode: 0o600 })
      await expect(registration.review(confirm, current)).rejects.toThrow()
      expect(readFileSync(marker, 'utf8')).toBe('unrelated')
    })
  })
})
