// Owner-operated release tooling only. The password manager stores three
// separate passphrases and, on explicit request, one encrypted recovery file.
import { spawnSync } from 'node:child_process'
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
  type KeyObject,
} from 'node:crypto'
import { lstatSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir, userInfo } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { isDeepStrictEqual } from 'node:util'
import {
  privateDirectory,
  readBrewFile,
  supervisorEnvironment,
} from '../../src/main/desktop-updates/homebrew/files.ts'
import type { DesktopUpdateConfig } from '../../src/main/desktop-updates/discovery/source.ts'
import { readReleasePolicy, releasePolicy, roles, type ReleaseRole } from './mac-release-policy.ts'

export interface Vault {
  account: string
  vault: string
  rehearsal?: true
  run: (args: string[]) => Buffer | null
  approve: (summary: string, word: string) => Promise<boolean>
}

export const signingRoot = () => join(userInfo().homedir, '.irodori-signing')
const filename = 'irodori-signing.json'
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const publicKey = (key: KeyObject) => key.export({ type: 'spki', format: 'der' })
const title = (vault: Vault, role: ReleaseRole | 'backup', policy: string) =>
  `Irodori ${vault.rehearsal ? 'TEST ' : ''}${role} ${policy}`
const reference = (vault: Vault, role: ReleaseRole, policy: string) =>
  `op://${vault.vault}/${title(vault, role, policy)}/password`

function requireValid(value: unknown): asserts value {
  if (!value) throw Error('Invalid release key or recovery policy.')
}

function checkPolicy(policy: string) {
  requireValid(/^[a-f0-9]{64}$/.test(policy))
}

async function confirm(vault: Vault, summary: string, word: string) {
  for (const id of [vault.account, vault.vault]) requireValid(/^[a-zA-Z0-9]{26}$/.test(id))
  const heading = vault.rehearsal ? 'Rehearsal only. TEST items stay in this vault.\n' : ''
  const message = `${heading}${summary}\nAccount: ${vault.account}\nVault: ${vault.vault}`
  if (!(await vault.approve(message, word))) throw Error('Canceled before this vault operation.')
}

export async function requireOwnerTerminal() {
  if (
    process.platform !== 'darwin' ||
    process.arch !== 'arm64' ||
    !process.stdin.isTTY ||
    !process.stderr.isTTY ||
    process.env.CI ||
    process.env.DELTA_SCRATCH_DIR ||
    process.env.NODE_OPTIONS ||
    process.execArgv.length ||
    process.getuid!() === 0 ||
    process.getuid!() !== process.geteuid!() ||
    (await lstat('/dev/console')).uid !== process.getuid!()
  )
    throw Error('Use an interactive Terminal on the signed-in Apple Silicon Mac.')
}

// No account discovery, service tokens, shell interpolation or configurable
// executables. Never forward provider output or exceptions to the terminal.
export async function macVault(account: string, vault: string): Promise<Vault> {
  await requireOwnerTerminal()
  const op = await realpath('/opt/homebrew/bin/op')
  const requirement =
    'anchor apple generic and identifier "com.1password.op" and ' +
    'certificate leaf[subject.OU] = "2BUA8C4S2C" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'
  return {
    account,
    vault,
    async approve(summary, word) {
      const reader = createInterface({ input: process.stdin, output: process.stderr })
      try {
        const answer = await reader.question(
          `${summary}\nType ${word} to proceed, or Return to cancel: `,
        )
        return answer === word
      } finally {
        reader.close()
      }
    },
    run(args) {
      const checked = spawnSync(
        '/usr/bin/codesign',
        ['--verify', '--strict', '--arch', 'arm64', `-R=${requirement}`, op],
        { env: supervisorEnvironment, stdio: 'ignore', timeout: 10_000 },
      )
      if (checked.status !== 0) throw Error('Cannot verify 1Password CLI.')
      const result = spawnSync(op, ['--account', account, '--cache=false', '--no-color', ...args], {
        env: {
          ...supervisorEnvironment,
          HOME: userInfo().homedir,
          OP_BIOMETRIC_UNLOCK_ENABLED: 'true',
        },
        cwd: '/',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 90_000,
        maxBuffer: 32 * 1024,
      })
      if (result.status !== 0 || result.error) {
        result.stdout?.fill(0)
        return null
      }
      return result.stdout
    },
  }
}

// Name the failed step, never the arguments, provider output or document contents.
function request(vault: Vault, operation: string, ...args: string[]) {
  const result = vault.run(args)
  if (!result) throw Error(`1Password could not ${operation}.`)
  return result
}

function withPassword<T>(
  vault: Vault,
  role: ReleaseRole,
  policy: string,
  use: (passphrase: Buffer) => T,
) {
  const password = request(
    vault,
    `read the ${role} passphrase`,
    'read',
    '--no-newline',
    reference(vault, role, policy),
  )
  try {
    requireValid(password.length === 48 && password.every(isAlphanumeric))
    return use(password)
  } finally {
    password.fill(0)
  }
}

function isAlphanumeric(byte: number) {
  return (byte >= 48 && byte <= 57) || (byte >= 65 && byte <= 90) || (byte >= 97 && byte <= 122)
}

interface Backup {
  schema: 'irodori-signing-keys-v1'
  minimumRevision: number
  keys: Record<ReleaseRole, string>
}

function encode(backup: Backup) {
  return Buffer.from(JSON.stringify(backup))
}

function decode(data: Buffer): Backup {
  requireValid(data.length <= 4096)
  const parsed = parse(data)
  requireValid(parsed?.keys)
  const { schema, minimumRevision, keys } = parsed
  requireValid(schema === 'irodori-signing-keys-v1')
  requireValid(Number.isSafeInteger(minimumRevision) && minimumRevision > 0)
  const { desktop, enrollment, setup } = keys
  const backup = { schema, minimumRevision, keys: { desktop, enrollment, setup } }
  requireValid(encode(backup).equals(data))
  for (const role of roles) {
    const pem = backup.keys[role]
    requireValid(
      typeof pem === 'string' &&
        /^-----BEGIN ENCRYPTED PRIVATE KEY-----\n[A-Za-z0-9+/=\n]+\n-----END ENCRYPTED PRIVATE KEY-----\n$/.test(
          pem,
        ),
    )
  }
  return backup
}

function parse(bytes: Buffer) {
  try {
    return JSON.parse(bytes.toString('utf8'))
  } catch {
    // A JSON parser's default error can quote sensitive provider output.
    throw Error('Invalid 1Password response or backup.')
  }
}

function unlock(vault: Vault, role: ReleaseRole, policy: string, encrypted: string) {
  return withPassword(vault, role, policy, (passphrase) => {
    try {
      const key = createPrivateKey({ key: encrypted, format: 'pem', passphrase })
      requireValid(key.asymmetricKeyType === 'ed25519')
      return key
    } catch {
      throw Error(`Unable to unlock the ${role} signing key.`)
    }
  })
}

function publicTrust(pins: Record<ReleaseRole, Buffer>, minimumRevision: number) {
  return {
    config: {
      minimumRevision,
      publicKeys: [pins.desktop.toString('base64')],
      installation: 'manual' as const,
    },
    enrollment: pins.enrollment.toString('base64'),
    publisher: pins.setup.toString('base64'),
  }
}

type ReadPublicKey = (role: ReleaseRole, encrypted: string) => KeyObject

// Derive the public keys from the restored private keys. Neither the vault
// nor a new computer gets to choose a replacement for the owner's policy.
function verifyRecovery(backup: Backup, policy: string, derive: ReadPublicKey) {
  const pins = {} as Record<ReleaseRole, Buffer>
  for (const role of roles) {
    const key = derive(role, backup.keys[role])
    requireValid(key.type === 'public' && key.asymmetricKeyType === 'ed25519')
    pins[role] = publicKey(key)
  }
  const trust = publicTrust(pins, backup.minimumRevision)
  if (releasePolicy(trust).policy !== policy)
    throw Error('Recovered public keys or revision floor differ from the recorded policy.')
  return { pins, trust, policy }
}

function recover(vault: Vault, policy: string, data: Buffer) {
  return verifyRecovery(decode(data), policy, (role, encrypted) =>
    createPublicKey(unlock(vault, role, policy, encrypted)),
  )
}

async function newDestination(root: string) {
  requireValid((await realpath(dirname(root))) === dirname(root))
  const existing = await lstat(root).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (existing) throw Error('Destination already exists. Never overwrite or regenerate it.')
}

async function writeTrust(
  root: string,
  { pins, trust, policy }: ReturnType<typeof verifyRecovery>,
) {
  await mkdir(root, { mode: 0o700 })
  await privateDirectory(root)
  const write = (path: string, bytes: Buffer | string) =>
    writeFile(join(root, path), bytes, { flag: 'wx', mode: 0o600, flush: true })
  for (const role of roles) await write(`${role}.der`, pins[role])
  await write('desktop.json', JSON.stringify(trust.config))
  requireValid((await readReleasePolicy(root)).policy === policy)
}

async function save(root: string, data: Buffer, recovered: ReturnType<typeof recover>) {
  await mkdir(root, { mode: 0o700 })
  await privateDirectory(root)
  await writeTrust(join(root, 'trust'), recovered)
  // The encrypted file is the last step. A partial set cannot sign.
  await writeFile(join(root, filename), data, { flag: 'wx', mode: 0o600, flush: true })
}

// No local key set or vault needed. Read only the encrypted recovery file,
// never copy directory contents or let the backup supply the trusted policy.
export async function checkOfflineBackup(
  directory: string,
  policy: string,
  destination: string,
  derive: ReadPublicKey,
) {
  checkPolicy(policy)
  const source = resolve(directory)
  const target = resolve(destination)
  const local = signingRoot()
  for (const path of [source, target])
    if (path === local || path.startsWith(local + sep))
      throw Error('Use a separate offline backup, not the signing directory.')
  if (target === source || target.startsWith(source + sep))
    throw Error('Keep public build inputs separate from the backup.')
  await newDestination(target)
  await privateDirectory(source)
  const { bytes } = await readBrewFile(join(source, filename), 4096, true)
  const recovered = verifyRecovery(decode(bytes), policy, derive)
  await writeTrust(target, recovered)
}

// Never turn a lost Mac or a failed sync into a second set of credentials.
// Check only metadata in the explicitly selected, dedicated vault.
function requireEmpty(vault: Vault, kind: 'item' | 'document') {
  const entries = parse(
    request(
      vault,
      `list ${kind}s in the selected vault`,
      kind,
      'list',
      '--vault',
      vault.vault,
      '--include-archive',
      '--format=json',
    ),
  )
  if (!Array.isArray(entries) || entries.length !== 0) {
    const next = vault.rehearsal ? 'Use a new empty test vault.' : 'Check or restore instead.'
    throw Error(`Vault already contains items or backups. ${next}`)
  }
}

export async function createKeys(root: string, vault: Vault, minimumRevision: number) {
  requireValid(Number.isSafeInteger(minimumRevision) && minimumRevision > 0)
  await newDestination(root)
  await confirm(
    vault,
    `Create three NEW signing keys and Login items. Floor: ${minimumRevision}`,
    'CREATE',
  )
  requireEmpty(vault, 'item')
  const pins = {} as Record<ReleaseRole, Buffer>
  const secrets = {} as Record<ReleaseRole, KeyObject>
  for (const role of roles) {
    const pair = generateKeyPairSync('ed25519')
    pins[role] = publicKey(pair.publicKey)
    secrets[role] = pair.privateKey
  }
  const { policy } = releasePolicy(publicTrust(pins, minimumRevision))
  const keys = {} as Record<ReleaseRole, string>
  const passwords = new Set<string>()
  for (const role of roles) {
    request(
      vault,
      `create the ${role} Login`,
      'item',
      'create',
      '--category=Login',
      '--vault',
      vault.vault,
      '--title',
      title(vault, role, policy),
      '--generate-password=letters,digits,48',
    ).fill(0)
    keys[role] = withPassword(vault, role, policy, (passphrase) => {
      const digest = hash(passphrase)
      requireValid(!passwords.has(digest))
      passwords.add(digest)
      return secrets[role]
        .export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase })
        .toString()
    })
  }
  const data = encode({ schema: 'irodori-signing-keys-v1', minimumRevision, keys })
  await save(root, data, recover(vault, policy, data))
  return policy
}

async function localPolicy(root: string, policy: string) {
  checkPolicy(policy)
  await privateDirectory(root)
  const record = await readReleasePolicy(join(root, 'trust'))
  requireValid(record.policy === policy)
  return record
}

async function localKeys(root: string, policy: string) {
  const record = await localPolicy(root, policy)
  const { bytes } = await readBrewFile(join(root, filename), 4096, true)
  const backup = decode(bytes)
  requireValid(backup.minimumRevision === record.minimumRevision)
  return { bytes, record, backup }
}

const download = (vault: Vault, policy: string) =>
  request(
    vault,
    'download the backup Document',
    'document',
    'get',
    title(vault, 'backup', policy),
    '--vault',
    vault.vault,
  )

export async function backupKeys(root: string, vault: Vault, policy: string) {
  const { bytes } = await localKeys(root, policy)
  await confirm(
    vault,
    `Upload all three ENCRYPTED keys to the same vault.\nPolicy: ${policy}`,
    'BACKUP',
  )
  requireEmpty(vault, 'document')
  recover(vault, policy, bytes)
  // `op document create -` rejects Node's socket-backed stdin. Give op a
  // private snapshot of the verified ciphertext, not the mutable original.
  const staging = await mkdtemp(join(root, '.upload-'))
  try {
    await privateDirectory(staging)
    const path = join(staging, filename)
    await writeFile(path, bytes, { flag: 'wx', mode: 0o600 })
    request(
      vault,
      'upload the encrypted backup Document',
      'document',
      'create',
      path,
      '--vault',
      vault.vault,
      '--title',
      title(vault, 'backup', policy),
    ).fill(0)
  } finally {
    await rm(staging, { recursive: true })
  }
  const copy = download(vault, policy)
  if (!copy.equals(bytes)) throw Error('Backup read-back differs from the verified encrypted file.')
  recover(vault, policy, copy)
}

export async function restoreKeys(root: string | null, vault: Vault, policy: string) {
  checkPolicy(policy)
  if (root) await newDestination(root)
  const action = root ? 'RESTORE' : 'CHECK'
  await confirm(vault, `${action} three backed-up signing keys.\nPolicy: ${policy}`, action)
  const data = download(vault, policy)
  const recovered = recover(vault, policy, data)
  if (root) await save(root, data, recovered)
}

// Owner-only integration check. Use the actual provider, but never the
// signing directory or production item titles. Never delete vault items.
export async function rehearseRecovery(provider: Vault) {
  const vault: Vault = { ...provider, rehearsal: true }
  const temp = await mkdtemp(join(await realpath(tmpdir()), 'irodori-signing-'))
  const root = join(temp, 'keys')
  try {
    const policy = await createKeys(root, vault, 1)
    await backupKeys(root, vault, policy)
    await rm(root, { recursive: true })
    await restoreKeys(root, vault, policy)
    await localKeys(root, policy)
  } finally {
    await rm(temp, { recursive: true })
  }
}

export interface SigningChecks {
  revision?: number
  config?: DesktopUpdateConfig
  enrollment?: string
  // The feed signer rechecks the approved inputs and reserves its revision
  // after any interactive 1Password delay, before a signature can exist.
  beforeSign?: () => Promise<void>
}

export async function signWithVault(
  root: string,
  vault: Vault,
  policy: string,
  role: ReleaseRole,
  payload: Buffer,
  expected: KeyObject,
  description: string,
  checks: SigningChecks = {},
) {
  requireValid(!vault.rehearsal)
  const record = await localPolicy(root, policy)
  requireValid(
    expected.type === 'public' && hash(publicKey(expected)) === record.fingerprints[role],
  )
  if (checks.revision !== undefined) {
    requireValid(checks.revision >= record.minimumRevision)
    if (
      role === 'desktop' &&
      !checks.beforeSign &&
      lstatSync(join(root, 'feed-signer'), { throwIfNoEntry: false })
    )
      throw Error('Use the configured feed signer to preserve the desktop revision record.')
  }
  if (checks.config) requireValid(isDeepStrictEqual(checks.config, record.trust.config))
  if (checks.enrollment) requireValid(checks.enrollment === record.trust.enrollment)
  const data = Buffer.from(payload)
  const digest = hash(data)
  await confirm(
    vault,
    `Sign ${description}\nRole: ${role}\nPolicy: ${policy}\nPayload SHA-256: ${digest}`,
    `SIGN ${digest.slice(0, 8)}`,
  )
  // Even the encrypted local key file stays closed until the owner approves.
  const { bytes, backup } = await localKeys(root, policy)
  // Don't pin a key in a release until it has a byte-identical recovery copy.
  if (!download(vault, policy).equals(bytes))
    throw Error('The backed-up keys do not match this Mac. Stop and check recovery.')
  const key = unlock(vault, role, policy, backup.keys[role])
  requireValid(createPublicKey(key).equals(expected))
  if (checks.beforeSign) await checks.beforeSign()
  requireValid(data.equals(payload))
  const signature = sign(null, data, key)
  requireValid(verify(null, payload, expected, signature))
  return signature
}
