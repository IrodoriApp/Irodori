// The launcher can select one private request. It cannot provide approval,
// choose the executable, override trust, or pass arguments to Terminal.
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { mkdir, open, rmdir, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, sep } from 'node:path'
import { maxDesktopFeedBytes } from '../../src/main/desktop-updates/discovery/releases.ts'
import { privateDirectory, readBrewFile } from '../../src/main/desktop-updates/homebrew/files.ts'
import { requestName } from './desktop-inventory.ts'

export const selectionLifetime = 120_000
const folder = 'pending-review'

export async function selectedRequest(kit: string, path: string, sha256: string) {
  assert(isAbsolute(path) && basename(path) === requestName && !/[\p{Cc}]/u.test(path))
  assert(!path.startsWith(kit + sep))
  await privateDirectory(dirname(path))
  const { bytes } = await readBrewFile(path, maxDesktopFeedBytes, true)
  assert(hash('sha256', bytes) === sha256, 'Selected request changed.')
  return bytes
}

export async function withSelection<T>(
  kit: string,
  path: string,
  sha256: string,
  launch: (receipt: string, created: number) => Promise<T>,
) {
  await privateDirectory(kit)
  const dir = join(kit, folder)
  await mkdir(dir, { mode: 0o700 })
  const identity = await privateDirectory(dir)
  try {
    const created = Date.now()
    const bytes = JSON.stringify({ path, sha256, created })
    assert(Buffer.byteLength(bytes) <= 4096)
    await writeFile(join(dir, 'selection.json'), bytes, { flag: 'wx', mode: 0o600 })
    return await launch(join(dir, 'displayed'), created)
  } finally {
    assert((await privateDirectory(dir)) === identity)
    for (const name of ['selection.json', 'displayed']) {
      await unlink(join(dir, name)).catch((error) => {
        if (error.code !== 'ENOENT') throw error
      })
    }
    await rmdir(dir)
  }
}

export async function claimSelection(kit: string, root: string, trust: string) {
  const dir = join(kit, folder)
  const identity = await privateDirectory(dir)
  const { bytes } = await readBrewFile(join(dir, 'selection.json'), 4096, true)
  const { path, sha256, created } = JSON.parse(bytes.toString())
  assert(bytes.equals(Buffer.from(JSON.stringify({ path, sha256, created }))))
  assert(
    Number.isSafeInteger(created) &&
      created <= Date.now() &&
      Date.now() - created < selectionLifetime,
  )
  assert(typeof path === 'string' && ![root, trust].some((base) => path.startsWith(base + sep)))
  assert(typeof sha256 === 'string')
  await selectedRequest(kit, path, sha256)
  assert((await privateDirectory(dir)) === identity)
  // Exclusive creation admits one reviewer. Only the native window writes
  // this receipt. The approval response travels on a different pipe.
  const receipt = await open(join(dir, 'displayed'), 'wx', 0o600)
  return { path, sha256, receipt }
}
