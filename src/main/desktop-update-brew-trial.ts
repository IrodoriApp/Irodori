// Only the separately sealed trial editors use this transport. It supplies
// local bytes, not a new URL scheme, discovery policy or installer.
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { Readable } from 'node:stream'
import { desktopAsset, maxDesktopFeedBytes } from './desktop-releases'
import { brewFile, brewFileIdentity } from './desktop-update-brew'
import { trialVersions } from './desktop-update-brew-layout'
import { maxBrewArchiveBytes } from './desktop-update-download'
import { brewFeedName, desktopFeedEndpoint } from './desktop-update-source'

export function trialRequest(home: string, version: string): typeof fetch {
  const index = trialVersions.indexOf(version)
  if (index < 0) throw Error('Unknown trial editor.')
  const next = trialVersions[index + 1]
  const target = next ?? version
  const url = desktopAsset(target, 'darwin').url
  const refresh = new URL(brewFeedName, desktopFeedEndpoint).href
  return async (input, options) => {
    const metadata =
      input === desktopFeedEndpoint
        ? `${target}.signed`
        : next && input === refresh
          ? `${next}.json`
          : null
    if (!metadata && (!next || input !== url)) throw Error('Unexpected trial transfer.')
    const signal = options?.signal ?? undefined
    signal?.throwIfAborted()
    const path = join(home, 'inputs', metadata ?? basename(url))
    const before = await brewFile(path, metadata ? maxDesktopFeedBytes : maxBrewArchiveBytes, true)
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = await file.stat({ bigint: true })
      if (brewFileIdentity(info) !== brewFileIdentity(before) || info.ctimeNs !== before.ctimeNs)
        throw Error('Trial input changed.')
      const stream = file.createReadStream({ signal, end: Number(info.size) - 1 })
      // The Web adapter counts chunks, not bytes. Never queue a whole ZIP
      // while the cache writer is busy hashing or flushing a previous chunk.
      const body = Readable.toWeb(stream, { strategy: { highWaterMark: 1 } })
      return new Response(body as ReadableStream<Uint8Array>, {
        headers: { 'Content-Length': String(info.size) },
      })
    } catch (error) {
      await file.close()
      throw error
    }
  }
}
