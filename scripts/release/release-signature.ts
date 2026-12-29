// Keep the offline stdin contract. The alternative has to be requested
// explicitly on a signing command, never via an environment variable.
import { createPrivateKey, sign, type KeyObject } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { brewTrial } from '../../src/main/desktop-updates/homebrew/layout.ts'
import type { ReleaseRole } from './mac-release-policy.ts'
import type { SigningChecks } from './mac-release-vault.ts'

export function signingArguments(argv: string[], action?: string) {
  const flag = argv.indexOf('--1password')
  if (flag < 0) return { args: argv }
  const [account, vault, policy] = argv.slice(flag + 1)
  if (
    brewTrial ||
    (action !== undefined && action !== 'sign') ||
    flag !== argv.length - 4 ||
    ![account, vault].every((id) => /^[a-zA-Z0-9]{26}$/.test(id)) ||
    !/^[a-f0-9]{64}$/.test(policy)
  )
    throw Error(
      'Expected a signing command followed by --1password ACCOUNT_ID VAULT_ID POLICY_SHA256.',
    )
  return { args: argv.slice(0, flag), attended: { account, vault, policy } }
}

export async function releaseSignature(
  attended: ReturnType<typeof signingArguments>['attended'],
  role: ReleaseRole,
  payload: Buffer,
  expected: KeyObject,
  description: string,
  checks?: SigningChecks,
) {
  if (attended) {
    const { macVault, signingRoot, signWithVault } = await import('./mac-release-vault.ts')
    return signWithVault(
      signingRoot(),
      await macVault(attended.account, attended.vault),
      attended.policy,
      role,
      payload,
      expected,
      description,
      checks,
    )
  }
  const pem = readFileSync(0)
  try {
    const key = createPrivateKey(pem)
    if (key.asymmetricKeyType !== 'ed25519') throw Error('Expected an Ed25519 signing key.')
    return sign(null, payload, key)
  } finally {
    pem.fill(0)
  }
}
