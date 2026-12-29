// Run in a trusted, owner-controlled Terminal. Never called by the app or CI.
import { spawnSync } from 'node:child_process'
import { createPublicKey } from 'node:crypto'
import { supervisorEnvironment } from '../../src/main/desktop-updates/homebrew/files.ts'
import type { ReleaseRole } from './mac-release-policy.ts'
import {
  backupKeys,
  checkOfflineBackup,
  createKeys,
  macVault,
  rehearseRecovery,
  requireOwnerTerminal,
  restoreKeys,
  signingRoot,
} from './mac-release-vault.ts'

const [action, ...args] = process.argv.slice(2)
const usage = `Usage: node scripts/release/mac-release-keys.ts
  rehearse ACCOUNT_ID EMPTY_TEST_VAULT_ID
  create ACCOUNT_ID VAULT_ID MINIMUM_REVISION
  backup|check|restore ACCOUNT_ID VAULT_ID POLICY_SHA256
  offline-check BACKUP_DIRECTORY POLICY_SHA256 NEW_PUBLIC_TRUST`

function terminalMode(...args: string[]) {
  const result = spawnSync('/bin/stty', args, {
    env: supervisorEnvironment,
    stdio: ['inherit', 'pipe', 'ignore'],
    encoding: 'utf8',
  })
  if (result.status !== 0 || result.error) throw Error('Could not set the terminal input mode.')
  return result.stdout.trim()
}

// OpenSSL reads the encrypted PEM on stdin and asks for the passphrase
// directly on the controlling terminal. Only public output returns to Node.
function offlineKey(role: ReleaseRole, encrypted: string) {
  // OpenSSL can print its prompt just before it disables echo.
  const previous = terminalMode('-g')
  if (!previous) throw Error('Cannot save the current terminal mode.')
  try {
    terminalMode('-echo')
    process.stderr.write(`Checking ${role}. Use the matching offline passphrase.\n`)
    const result = spawnSync(
      '/opt/homebrew/bin/openssl',
      ['pkey', '-inform', 'PEM', '-check', '-pubout'],
      {
        cwd: '/',
        env: { ...supervisorEnvironment, OPENSSL_CONF: '/dev/null' },
        stdio: ['pipe', 'pipe', 'ignore'],
        input: encrypted,
        maxBuffer: 4096,
      },
    )
    if (result.error) throw Error('Could not run Homebrew OpenSSL for offline-check.')
    if (result.status !== 0) throw Error(`Unable to check the ${role} signing key.`)
    return createPublicKey(result.stdout)
  } finally {
    terminalMode(previous)
  }
}

async function main() {
  if (action === 'offline-check' && args.length === 3 && args.every(Boolean)) {
    const [backup, policy, destination] = args
    await requireOwnerTerminal()
    await checkOfflineBackup(backup, policy, destination, offlineKey)
    console.log('Verified all three offline keys. Wrote public build inputs only. Nothing signed.')
    return
  }
  const [account, vault, value] = args
  if (action === 'rehearse' && args.length === 2) {
    await rehearseRecovery(await macVault(account, vault))
    console.log('Rehearsal passed. Local copies removed. Retire the four TEST items in 1Password.')
    return
  }
  if (
    args.length !== 3 ||
    !['create', 'backup', 'check', 'restore'].includes(action) ||
    !(action === 'create' ? /^[1-9]\d*$/.test(value) : /^[a-f0-9]{64}$/.test(value))
  )
    throw Error(usage)
  const provider = await macVault(account, vault)
  const root = signingRoot()
  if (action === 'create') {
    const policy = await createKeys(root, provider, Number(value))
    console.log(
      `Created encrypted keys. NOT backed up. Record Policy SHA-256 separately: ${policy}`,
    )
  } else if (action === 'backup') {
    await backupKeys(root, provider, value)
    console.log('Backed up and read back all three keys. Test recovery from another device.')
  } else {
    await restoreKeys(action === 'restore' ? root : null, provider, value)
    console.log(
      action === 'restore'
        ? 'Restored encrypted keys and verified all three public roles. Nothing signed.'
        : 'Verified all three keys from the vault alone. No local keys written.',
    )
  }
}

await main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Key operation failed.')
  process.exitCode = 1
})
