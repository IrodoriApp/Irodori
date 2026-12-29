import { expect, test } from '@playwright/test'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, createPrivateKey, createPublicKey, randomBytes, verify } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { roles, type ReleaseRole } from '../scripts/release/mac-release-policy'
import {
  backupKeys,
  checkOfflineBackup,
  createKeys,
  rehearseRecovery,
  restoreKeys,
  signWithVault,
  type Vault,
} from '../scripts/release/mac-release-vault'
import { signingArguments } from '../scripts/release/release-signature'
import { readSetupTrust } from '../src/main/desktop-updates/setup/proof'

// No external provider, account or real key directory in these tests.
const account = 'a'.repeat(26)
const vault = 'v'.repeat(26)
const filename = 'irodori-signing.json'
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

function fixture() {
  const passwords = new Map<string, Buffer>()
  const calls: string[][] = []
  const prompts: string[] = []
  const documents = new Map<string, Buffer>()
  const returned: Buffer[] = []
  const provider: Vault = {
    account,
    vault,
    approve: async (summary, word) => {
      prompts.push(`${summary}\n${word}`)
      return true
    },
    run(args) {
      calls.push(args)
      const [kind, command] = args
      if (kind === 'read') {
        expect(command).toBe('--no-newline')
        expect(args[2]).toMatch(
          /^op:\/\/v{26}\/Irodori (TEST )?(desktop|enrollment|setup) [a-f0-9]{64}\/password$/,
        )
        const key = passwords.get(args[2].split('/')[3])
        if (!key) return null
        const value = Buffer.from(key)
        returned.push(value)
        return value
      }
      expect(args[args.indexOf('--vault') + 1]).toBe(vault)
      if (command === 'list') {
        expect(args).toContain('--include-archive')
        expect(args).toContain('--format=json')
        return Buffer.from(JSON.stringify([...(kind === 'item' ? passwords : documents).keys()]))
      }
      if (kind === 'document' && command === 'get') {
        const item = documents.get(args[2])
        if (!item) return null
        return Buffer.from(item)
      }
      expect(command).toBe('create')
      const title = args[args.indexOf('--title') + 1]
      if (kind === 'item') {
        expect(args).toContain('--category=Login')
        expect(args).toContain('--generate-password=letters,digits,48')
        passwords.set(title, Buffer.from(randomBytes(24).toString('hex')))
      } else {
        expect(kind).toBe('document')
        // The real CLI does not treat Node's child-process socket as piped input.
        const path = args[2]
        expect(isAbsolute(path)).toBe(true)
        expect(basename(path)).toBe(filename)
        expect(statSync(dirname(path)).mode & 0o777).toBe(0o700)
        expect(statSync(path).mode & 0o777).toBe(0o600)
        documents.set(title, readFileSync(path))
      }
      return Buffer.from('created')
    },
  }
  return { provider, calls, prompts, passwords, documents, returned }
}

let root: string
let mac: string
let replacement: string
test.beforeEach(() => {
  root = mkdtempSync(join(realpathSync(tmpdir()), 'release-keys-'))
  mac = join(root, 'mac')
  replacement = join(root, 'replacement')
})
test.afterEach(() => rmSync(root, { force: true, recursive: true }))

function key(role: ReleaseRole) {
  return createPublicKey({
    key: readFileSync(join(mac, 'trust', `${role}.der`)),
    format: 'der',
    type: 'spki',
  })
}

test('the owner rehearsal cannot supply release credentials or replace an existing vault', async () => {
  const f = fixture()
  await rehearseRecovery(f.provider)
  expect(f.prompts).toHaveLength(3)
  expect(f.prompts.every((summary) => summary.includes('TEST items stay'))).toBe(true)
  const names = [...f.passwords.keys(), ...f.documents.keys()]
  expect(names).toHaveLength(4)
  expect(names.every((name) => name.startsWith('Irodori TEST '))).toBe(true)
  await expect(restoreKeys(mac, f.provider, names[0].slice(-64))).rejects.toThrow(
    /download the backup Document/,
  )
  await expect(rehearseRecovery(f.provider)).rejects.toThrow(/already contains/)
  expect(f.calls.some((args) => ['edit', 'delete'].includes(args[1]))).toBe(false)
  expect(existsSync(mac)).toBe(false)
})

test('a replacement Mac recovers the original three signers from the vault alone', async () => {
  const f = fixture()
  const policy = await createKeys(mac, f.provider, 7)
  const publicKeys = roles.map(key)
  const bundle = readFileSync(join(mac, filename))
  const pins = execFileSync(process.execPath, [
    'scripts/release/mac-bridge-trust.ts',
    'pins',
    join(mac, 'trust'),
  ])
  expect(pins.toString()).toContain(`Policy SHA-256: ${policy}`)
  expect(f.passwords.size).toBe(3)
  expect(f.documents.size).toBe(0)
  const payload = Buffer.from('disposable recovery rehearsal')
  const attempt = (path: string) =>
    signWithVault(path, f.provider, policy, 'desktop', payload, publicKeys[0], 'test')
  await expect(attempt(mac)).rejects.toThrow(/download the backup Document/)
  await backupKeys(mac, f.provider, policy)
  expect(f.documents.size).toBe(1)
  expect(f.documents.get(`Irodori backup ${policy}`)).toEqual(bundle)
  const before = await attempt(mac)
  rmSync(mac, { recursive: true })
  expect(readdirSync(root)).toEqual([])
  await restoreKeys(null, f.provider, policy)
  expect(readdirSync(root)).toEqual([])
  await restoreKeys(replacement, f.provider, policy)
  expect(statSync(replacement).mode & 0o777).toBe(0o700)
  expect(statSync(join(replacement, filename)).mode & 0o777).toBe(0o600)
  expect(readFileSync(join(replacement, filename))).toEqual(bundle)
  expect(await attempt(replacement)).toEqual(before)
  for (const [index, role] of roles.entries()) {
    const sig = await signWithVault(
      replacement,
      f.provider,
      policy,
      role,
      payload,
      publicKeys[index],
      'test',
    )
    expect(verify(null, payload, publicKeys[index], sig)).toBe(true)
    expect(f.prompts.at(-1)).toContain(`SIGN ${hash(payload).slice(0, 8)}`)
    expect(f.calls.at(-1)?.[2]).toContain(`Irodori ${role} ${policy}/password`)
  }
  const output = JSON.stringify({ calls: f.calls, prompts: f.prompts, bundle: bundle.toString() })
  for (const passphrase of f.passwords.values())
    expect(output.includes(passphrase.toString())).toBe(false)
  expect(output.includes('BEGIN PRIVATE KEY')).toBe(false)
  expect(f.returned.every((bytes) => bytes.every((byte) => byte === 0))).toBe(true)
})

function offlineReader(passwords: Map<string, Buffer>, policy: string) {
  return (role: ReleaseRole, encrypted: string) =>
    createPublicKey(
      createPrivateKey({
        key: encrypted,
        format: 'pem',
        passphrase: passwords.get(`Irodori ${role} ${policy}`),
      }),
    )
}

test('an offline copy and separate passwords reconstruct exactly the public inputs for the bridge build', async () => {
  const f = fixture()
  const policy = await createKeys(mac, f.provider, 7)
  const trust = join(mac, 'trust')
  const expected = await readSetupTrust(trust)
  const pins = (path: string) =>
    execFileSync(process.execPath, ['scripts/release/mac-bridge-trust.ts', 'pins', path])
  const original = pins(trust)
  const offline = join(root, 'offline')
  mkdirSync(offline, { mode: 0o700 })
  const copy = readFileSync(join(mac, filename))
  writeFileSync(join(offline, filename), copy, { mode: 0o600 })
  writeFileSync(join(offline, 'unrelated'), 'never transfer this')
  const paper = new Map(f.passwords)
  rmSync(mac, { recursive: true })
  f.passwords.clear()
  f.calls.length = 0
  const derive = offlineReader(paper, policy)
  await checkOfflineBackup(offline, policy, replacement, derive)
  expect(f.calls).toEqual([])
  expect(readdirSync(replacement).sort()).toEqual([
    'desktop.der',
    'desktop.json',
    'enrollment.der',
    'setup.der',
  ])
  expect(await readSetupTrust(replacement)).toEqual(expected)
  expect(pins(replacement)).toEqual(original)
  expect(readFileSync(join(offline, filename))).toEqual(copy)
  await expect(checkOfflineBackup(offline, policy, replacement, derive)).rejects.toThrow(
    /already exists/,
  )
})

test('offline verification refuses unsafe copies, wrong credentials and policy substitutions before writing', async () => {
  const f = fixture()
  const policy = await createKeys(mac, f.provider, 7)
  const offline = join(root, 'offline')
  mkdirSync(offline, { mode: 0o700 })
  const file = join(offline, filename)
  const bytes = readFileSync(join(mac, filename))
  const derive = offlineReader(f.passwords, policy)
  const check = () => checkOfflineBackup(offline, policy, replacement, derive)
  symlinkSync(join(mac, filename), file)
  await expect(check()).rejects.toThrow()
  rmSync(file)
  writeFileSync(file, bytes, { mode: 0o600 })
  await expect(checkOfflineBackup(offline, policy, join(offline, 'trust'), derive)).rejects.toThrow(
    /separate/,
  )
  await expect(checkOfflineBackup(offline, '0'.repeat(64), replacement, derive)).rejects.toThrow(
    /recorded policy/,
  )
  const record = JSON.parse(bytes.toString())
  writeFileSync(file, JSON.stringify({ ...record, minimumRevision: 1 }))
  await expect(check()).rejects.toThrow(/recorded policy/)
  writeFileSync(file, bytes)
  chmodSync(file, 0o644)
  await expect(check()).rejects.toThrow()
  chmodSync(file, 0o600)
  f.passwords.set(`Irodori setup ${policy}`, Buffer.alloc(48, 65))
  await expect(check()).rejects.toThrow()
  expect(existsSync(replacement)).toBe(false)
  const denied = spawnSync(
    process.execPath,
    ['scripts/release/mac-release-keys.ts', 'offline-check', offline, policy, replacement],
    { input: 'not an interactive terminal\n', encoding: 'utf8' },
  )
  expect(denied.status).not.toBe(0)
  expect(denied.stderr).toContain('interactive Terminal')
  expect(denied.stdout).toBe('')
  expect(existsSync(replacement)).toBe(false)
})

test('wrong credentials, altered backups and an untrusted replacement cannot publish a key set', async () => {
  const f = fixture()
  const policy = await createKeys(mac, f.provider, 7)
  await backupKeys(mac, f.provider, policy)
  const title = `Irodori backup ${policy}`
  const original = f.documents.get(title)!
  const restore = () => restoreKeys(replacement, f.provider, policy)
  const backup = JSON.parse(original.toString())
  for (const bad of [
    Buffer.alloc(4097),
    Buffer.from('invalid'),
    Buffer.from(JSON.stringify({ ...backup, minimumRevision: 8 })),
    Buffer.from(
      JSON.stringify({ ...backup, keys: { ...backup.keys, setup: backup.keys.desktop } }),
    ),
    Buffer.from(JSON.stringify({ ...backup, keys: { ...backup.keys, setup: 'not encrypted' } })),
  ]) {
    f.documents.set(title, bad)
    await expect(restore()).rejects.toThrow()
    expect(existsSync(replacement)).toBe(false)
  }
  f.documents.set(title, original)
  const password = `Irodori enrollment ${policy}`
  f.passwords.set(password, Buffer.alloc(48, 65))
  await expect(restore()).rejects.toThrow(/Unable to unlock/)
  f.passwords.delete(password)
  await expect(restore()).rejects.toThrow(/read the enrollment passphrase/)
  expect(existsSync(replacement)).toBe(false)
  await expect(createKeys(replacement, f.provider, 7)).rejects.toThrow(/already contains/)
  await expect(backupKeys(mac, f.provider, policy)).rejects.toThrow(/already contains/)
  await expect(restoreKeys(mac, f.provider, policy)).rejects.toThrow(/already exists/)
  symlinkSync(mac, replacement)
  await expect(restore()).rejects.toThrow(/already exists/)
  expect(readFileSync(join(mac, filename))).toEqual(original)
})

test('approval is explicit, role-bound, and cannot be supplied by a pipe', async () => {
  const f = fixture()
  const cancel = { ...f.provider, approve: async () => false }
  await expect(createKeys(mac, cancel, 7)).rejects.toThrow(/Canceled/)
  expect(f.calls).toEqual([])
  const policy = await createKeys(mac, f.provider, 7)
  f.calls.length = 0
  await expect(backupKeys(mac, cancel, policy)).rejects.toThrow(/Canceled/)
  await expect(restoreKeys(null, cancel, policy)).rejects.toThrow(/Canceled/)
  const payload = Buffer.from('test')
  const sign = (v: Vault, expected = key('desktop'), revision = 7) =>
    signWithVault(mac, v, policy, 'desktop', payload, expected, 'test', { revision })
  await expect(sign(cancel)).rejects.toThrow(/Canceled/)
  await expect(sign(f.provider, key('setup'))).rejects.toThrow()
  await expect(sign(f.provider, key('desktop'), 6)).rejects.toThrow()
  await expect(backupKeys(mac, f.provider, '0'.repeat(64))).rejects.toThrow()
  const config = JSON.parse(readFileSync(join(mac, 'trust/desktop.json'), 'utf8'))
  await expect(
    signWithVault(mac, f.provider, policy, 'enrollment', payload, key('enrollment'), 'test', {
      config: { ...config, minimumRevision: 1 },
    }),
  ).rejects.toThrow()
  await expect(
    signWithVault(mac, f.provider, policy, 'setup', payload, key('setup'), 'test', {
      config,
      enrollment: config.publicKeys[0],
    }),
  ).rejects.toThrow()
  expect(f.calls).toEqual([])
  const args = ['--1password', account, vault, policy]
  expect(signingArguments(['sign', ...args], 'sign').attended).toEqual({ account, vault, policy })
  expect(() => signingArguments(['verify', ...args], 'verify')).toThrow()
  expect(() => signingArguments([...args, 'extra'])).toThrow()
  expect(() => signingArguments(['--1password', account, 'bad/name', policy])).toThrow()
  expect(signingArguments(['sign'])).toEqual({ args: ['sign'] })
  const denied = spawnSync(
    process.execPath,
    ['scripts/release/mac-release-keys.ts', 'check', account, vault, policy],
    { input: 'CHECK\n', encoding: 'utf8' },
  )
  expect(denied.status).not.toBe(0)
  expect(denied.stderr).toContain('interactive Terminal')
  expect(denied.stdout).toBe('')
  const identity = spawnSync(
    process.execPath,
    [
      'scripts/release/mac-brew-enrollment.ts',
      join(mac, 'trust/desktop.json'),
      join(mac, 'trust/enrollment.der'),
      '1.2.3',
      'ab'.repeat(32),
      'cd'.repeat(20),
      replacement,
      ...args,
    ],
    { input: 'SIGN\n', encoding: 'utf8' },
  )
  expect(identity.status).not.toBe(0)
  expect(identity.stderr).toContain('interactive Terminal')
  expect(existsSync(replacement)).toBe(false)
})

test('upload reads only the approved encrypted snapshot and removes it before read-back', async () => {
  const f = fixture()
  const policy = await createKeys(mac, f.provider, 7)
  const original = join(mac, filename)
  const verified = readFileSync(original)
  let snapshot = ''
  await backupKeys(
    mac,
    {
      ...f.provider,
      run(args) {
        if (args[1] === 'create') {
          snapshot = args[2]
          expect(dirname(dirname(snapshot))).toBe(mac)
          writeFileSync(original, 'unverified replacement')
        }
        if (args[1] === 'get') expect(existsSync(dirname(snapshot))).toBe(false)
        return f.provider.run(args)
      },
    },
    policy,
  )
  expect(f.documents.get(`Irodori backup ${policy}`)).toEqual(verified)
  expect(readFileSync(original, 'utf8')).toBe('unverified replacement')
  expect(readdirSync(mac).sort()).toEqual([filename, 'trust'])
})

test('a failed backup names the step without leaking arguments or retrying the upload', async () => {
  const f = fixture()
  const policy = await createKeys(mac, f.provider, 7)
  const original = readFileSync(join(mac, filename))
  for (const [command, operation] of [
    ['list', 'list documents in the selected vault'],
    ['--no-newline', 'read the desktop passphrase'],
    ['create', 'upload the encrypted backup Document'],
    ['get', 'download the backup Document'],
  ]) {
    let uploads = 0
    const failing: Vault = {
      ...f.provider,
      run(args) {
        if (args[1] === 'create') {
          uploads++
          expect(readFileSync(args[2])).toEqual(original)
        }
        return args[1] === command ? null : f.provider.run(args)
      },
    }
    await expect(backupKeys(mac, failing, policy)).rejects.toMatchObject({
      message: `1Password could not ${operation}.`,
    })
    expect(uploads).toBe(['create', 'get'].includes(command) ? 1 : 0)
    expect(readdirSync(mac).sort()).toEqual([filename, 'trust'])
    expect(readFileSync(join(mac, filename))).toEqual(original)
  }
  // The write succeeded but the download failed: never create a second Document.
  await expect(backupKeys(mac, f.provider, policy)).rejects.toThrow(/already contains/)
  await restoreKeys(null, f.provider, policy)
})

test('backup must round-trip; no unsafe key file or changed payload reaches a signature', async () => {
  const f = fixture()
  const policy = await createKeys(mac, f.provider, 7)
  const badRead: Vault = {
    ...f.provider,
    run: (args) => (args[1] === 'get' ? Buffer.from('changed') : f.provider.run(args)),
  }
  await expect(backupKeys(mac, badRead, policy)).rejects.toThrow(/Backup read-back differs/)
  const data = Buffer.from('approved')
  const sign = (v: Vault) => signWithVault(mac, v, policy, 'desktop', data, key('desktop'), 'test')
  await expect(sign(badRead)).rejects.toThrow()
  await expect(
    sign({
      ...f.provider,
      approve: async () => {
        data[0] ^= 1
        return true
      },
    }),
  ).rejects.toThrow()
  const path = join(mac, filename)
  const original = readFileSync(path)
  const changed = JSON.parse(original.toString())
  changed.keys.setup = 'plaintext'
  writeFileSync(path, JSON.stringify(changed))
  await expect(sign(f.provider)).rejects.toThrow()
  writeFileSync(path, original)
  chmodSync(path, 0o644)
  await expect(sign(f.provider)).rejects.toThrow()
})
