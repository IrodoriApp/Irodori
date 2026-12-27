// Run in a trusted, owner-controlled Terminal. Never called by the app or CI.
import {
  backupKeys,
  createKeys,
  macVault,
  rehearseRecovery,
  restoreKeys,
  signingRoot,
} from './mac-release-vault.ts'

const [action, account, vault, value] = process.argv.slice(2)
const usage = `Usage: node scripts/release/mac-release-keys.ts
  rehearse ACCOUNT_ID EMPTY_TEST_VAULT_ID
  create ACCOUNT_ID VAULT_ID MINIMUM_REVISION
  backup|check|restore ACCOUNT_ID VAULT_ID POLICY_SHA256`

async function main() {
  if (action === 'rehearse' && process.argv.length === 5) {
    await rehearseRecovery(await macVault(account, vault))
    console.log('Rehearsal passed. Local copies removed. Retire the four TEST items in 1Password.')
    return
  }
  if (
    process.argv.length !== 6 ||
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
