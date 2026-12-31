// Separate executable, not a mode of the release signer. Only generated
// data, new keys and the in-memory test provider can enter this rehearsal.
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir, userInfo } from 'node:os'
import { basename, join } from 'node:path'
import {
  desktopAsset,
  verifyDesktopFeed,
} from '../../../src/main/desktop-updates/discovery/releases.ts'
import { privateDirectory } from '../../../src/main/desktop-updates/homebrew/files.ts'
import { skyModelCredit } from '../../../src/shared/sky-model-license.ts'
import { fixtureArchive, fixtureMac } from '../../../tests/desktop-release-archive.helpers.ts'
import { fixture } from '../../../tests/desktop-release-vault.helpers.ts'
import { practiceVersion as version } from '../desktop-highlights.ts'
import { datedFeed, feedRequest, requestName } from '../desktop-inventory.ts'
import { nativeDialog, requestApproval } from '../mac-feed-kit.ts'
import { provisionSigner, signFeed } from '../mac-feed-signer.ts'
import { readReleasePolicy } from '../mac-release-policy.ts'
import { backupKeys, createKeys, requireOwnerTerminal } from '../mac-release-vault.ts'

const revision = 270

async function sample(directory: string) {
  const history = ['0.3.0', version].map((number) => ({
    version: number,
    title: 'Practice only',
    highlight: 'Not an application. Do not install or publish.',
    catalogVersion: 33,
    settingsVersion: 21,
    migrationWarning: null,
  }))
  const notes = JSON.stringify({ schema: 1, notice: skyModelCredit, history })
  const archive = fixtureArchive(directory, version, notes, fixtureMac)
  const asset = desktopAsset(version, 'darwin')
  const size = (await readFile(join(directory, basename(asset.url)))).length
  const builds = [{ ...archive, ...asset, installation: 'manual' as const, size }]
  const input = join(directory, requestName)
  const request = feedRequest(datedFeed({ revision, builds, history }, Date.now(), revision))
  await writeFile(input, request, { flag: 'wx', mode: 0o600 })
  return { input, request }
}

export async function practice(kit: string, show: typeof nativeDialog) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'irodori-feed-practice-'))
  const id = await privateDirectory(dir)
  const vault = fixture()
  try {
    const { input, request } = await sample(dir)
    const selected = JSON.parse(show(kit, 'choose', { directory: dir }).toString())
    if (selected === null) return false
    assert(selected === input, 'Select only the generated practice file.')
    const keys = join(dir, 'keys')
    const trust = join(dir, 'public')
    const policy = await createKeys(keys, vault.provider, revision)
    await backupKeys(keys, vault.provider, policy)
    const { account, vault: vaultId } = vault.provider
    await provisionSigner(keys, trust, {
      account,
      vault: vaultId,
      policy,
      kit: hash('sha256', 'practice'),
    })
    vault.calls.length = 0

    // Cancel must actually abort the signing path. The second review gets
    // its own challenge and must never reuse the first response.
    for (const step of ['cancel', 'sign'] as const) {
      let canceled = false
      try {
        const result = await signFeed(keys, trust, input, vault.provider, async (plan) => {
          const feed = JSON.parse(Buffer.from(plan.payload, 'base64').toString())
          assert(feedRequest(feed).equals(request) && plan.policy === policy)
          const approved = requestApproval(plan, (prompt) =>
            show(kit, 'review', { ...prompt, step }),
          )
          assert(step !== 'cancel' || !approved, 'Expected Cancel first.')
          canceled = !approved
          return approved
        })
        assert(step === 'sign' && result.revision === revision)
        const wire = await readFile(result.output)
        const feed = verifyDesktopFeed(wire, (await readReleasePolicy(trust)).keys, revision)
        assert(request.equals(feedRequest(feed)))
        show(kit, 'done', result)
        return true
      } catch (error) {
        if (!canceled || !(error instanceof Error) || !error.message.startsWith('Canceled before'))
          throw error
        assert.equal(vault.calls.length, 0)
        assert(!lstatSync(join(dir, `desktop-r${revision}.signed`), { throwIfNoEntry: false }))
        assert.equal(await readFile(join(keys, 'feed-signer/latest.json'), 'utf8'), 'null')
      }
    }
    return false
  } finally {
    for (const password of vault.passwords.values()) password.fill(0)
    assert((await privateDirectory(dir)) === id)
    await rm(dir, { recursive: true })
  }
}

async function main() {
  await requireOwnerTerminal()
  process.umask(0o077)
  const home = userInfo().homedir
  const kit = join(home, 'Irodori Signer Practice')
  assert(process.argv.length === 2 && process.execPath === join(kit, 'node'))
  assert(process.argv[1] === join(kit, 'practice.mjs'))
  assert(!process.getgroups!().includes(80))
  assert(!lstatSync(join(home, '.irodori-signing'), { throwIfNoEntry: false }))
  await privateDirectory(kit)
  console.log('Practice only. No 1Password access. First cancel, then approve the disposable test.')
  const passed = await practice(kit, nativeDialog)
  console.log(passed ? 'Practice passed. Temporary files removed.' : 'Practice canceled.')
}

if (import.meta.main) {
  main().catch(() => {
    console.error('Practice stopped. Use the isolated Standard account and the practice file only.')
    process.exitCode = 1
  })
}
