import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { skyModelNotice } from '../shared/sky-model-license.ts'
import {
  compareStableVersions,
  highlightsFile,
  maxDesktopFeedBytes,
  validateDesktopHistory,
  type DesktopRelease,
} from './desktop-releases.ts'
import { settingsFiles } from './resource-settings.ts'
import type { Discovery } from './desktop-update-install.ts'

export async function checkBrewRevision(profile: string, discovery: Discovery) {
  const state = new DesktopUpdateStore(profile)
  await state.open()
  const { trusted, lastLaunch } = state.current
  if (
    lastLaunch !== discovery.installed ||
    trusted?.revision !== discovery.revision ||
    trusted.digest !== discovery.digest ||
    trusted.expiresAt !== discovery.expiresAt
  )
    throw Error('Homebrew installation evidence changed.')
}

interface UpdateState {
  schema: 1
  automatic: boolean
  skipped: string | null
  checkedAt: number
  trusted: { revision: number; digest: string; expiresAt: number } | null
  lastLaunch: string | null
  notesFrom: string | null
}

export async function bundledHistory(appPath: string, version: string): Promise<DesktopRelease[]> {
  const file = join(appPath, highlightsFile)
  const notes = JSON.parse(await settingsFiles.read(file, maxDesktopFeedBytes))
  validateDesktopHistory(notes.history)
  if (
    notes.schema !== 1 ||
    notes.notice !== skyModelNotice ||
    notes.history.at(-1).version !== version
  )
    throw new Error('Invalid bundled release highlights.')
  return notes.history
}

function validate(state: UpdateState) {
  const { schema, automatic, skipped, checkedAt, trusted, lastLaunch, notesFrom } = state
  if (
    schema !== 1 ||
    Object.keys(state).length !== 7 ||
    typeof automatic !== 'boolean' ||
    !Number.isSafeInteger(checkedAt) ||
    checkedAt < 0 ||
    (trusted !== null &&
      (Object.keys(trusted).length !== 3 ||
        !Number.isSafeInteger(trusted.revision) ||
        trusted.revision < 1 ||
        !Number.isSafeInteger(trusted.expiresAt) ||
        trusted.expiresAt < 1 ||
        typeof trusted.digest !== 'string' ||
        !/^[a-f0-9]{64}$/.test(trusted.digest)))
  )
    throw new Error('Invalid desktop update settings.')
  for (const version of [skipped, lastLaunch, notesFrom])
    if (version !== null) compareStableVersions(version, '0.3.0')
}

/** One small device-local record, never a cached or renderer-supplied offer. */
export class DesktopUpdateStore {
  private readonly path: string
  private tail = Promise.resolve()
  private state: UpdateState = {
    schema: 1,
    automatic: true,
    skipped: null,
    checkedAt: 0,
    trusted: null,
    lastLaunch: null,
    notesFrom: null,
  }

  constructor(profile: string) {
    this.path = join(profile, 'desktop-updates.json')
  }

  get current(): Readonly<UpdateState> {
    return this.state
  }

  async open() {
    try {
      const state = JSON.parse(await settingsFiles.read(this.path, 4096))
      validate(state)
      this.state = state
    } catch (error) {
      // Never reset a damaged rollback barrier or opt-out to fresh-install defaults.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }

  // Verification spans the file picker, hashing and a native review sheet.
  // Don't overwrite or rely on a profile replaced while the sheet was open.
  async checkCurrent() {
    await this.drain()
    const saved = JSON.parse(await settingsFiles.read(this.path, 4096))
    if (!isDeepStrictEqual(saved, this.state)) throw Error('Desktop update settings changed.')
  }

  save(change: Partial<UpdateState>) {
    const write = this.tail.then(async () => {
      const next = { ...this.state, ...change }
      validate(next)
      const temporary = `${this.path}.${randomUUID()}.tmp`
      await settingsFiles.writeExclusive(temporary, `${JSON.stringify(next)}\n`)
      try {
        await settingsFiles.rename(temporary, this.path)
      } catch (error) {
        await settingsFiles.remove(temporary).catch(() => undefined)
        throw error
      }
      this.state = next
    })
    this.tail = write.catch(() => undefined)
    return write
  }

  drain() {
    return this.tail
  }
}
