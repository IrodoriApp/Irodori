import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { AGENT_PREVIEW_LIMIT } from '../shared/agent'
import {
  AGENT_PRESET_STORE_VERSION,
  AGENT_PRESET_VERSION,
  agentPresetInstructions,
  validateStoredAgentPreset,
  validateCreateAgentPresetRequest,
  validateDuplicateAgentPresetRequest,
  validateUpdateAgentPresetRequest,
  type AgentPreset,
  type LocalAgentPreset,
  type AgentPresetImage,
  type AgentPresetPage,
  type CreateAgentPresetRequest,
  type DuplicateAgentPresetRequest,
  type StoredAgentPreset,
  type UpdateAgentPresetRequest,
} from '../shared/agent-presets'
import { DEFAULT_PRESET_APPEARANCE, mergePresetAppearance } from '../shared/preset-appearance'
import {
  exactPresetFields,
  presetName,
  presetNameKey,
  type EditingPreset,
  type PresetQuery,
  type PresetRevisionRequest,
} from '../shared/presets'
import { PresetCollection, PresetReadStore } from './preset-store'
import { FolderSources } from './folder-sources'
import type { AgentPresetAttachment } from './catalog/contracts'

function checkedJpeg(bytes: unknown, sha256: string): Buffer {
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.length > AGENT_PREVIEW_LIMIT ||
    bytes[0] !== 0xff ||
    bytes[1] !== 0xd8 ||
    bytes.at(-2) !== 0xff ||
    bytes.at(-1) !== 0xd9 ||
    createHash('sha256').update(bytes).digest('hex') !== sha256
  )
    throw new Error('The saved reference is missing or damaged. Replace or remove it.')
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

export type AgentPresetSelector =
  PresetRevisionRequest | { name: string; expectedStoreRevision: number }

function settingsIdentity({ id, name, revision, definition }: EditingPreset) {
  return { presetId: id, name, revision, groups: definition.groups }
}

/** Ignore metadata and set/key order. Preserve the order of curve points and other values. */
function definitionSha256({ definition }: EditingPreset) {
  const json = JSON.stringify(definition, (key, value) => {
    if (Array.isArray(value))
      return key === 'groups' || key === 'lensKinds' ? [...value].sort() : value
    if (value && typeof value === 'object')
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((field) => [field, value[field]]),
      )
    return value
  })
  return createHash('sha256').update(json).digest('hex')
}

export class AgentPresetReadStore extends PresetCollection<StoredAgentPreset> {
  protected readonly settings: PresetReadStore
  protected readonly sources: FolderSources

  constructor(db: DatabaseSync) {
    super(
      db,
      'agent_preset_store',
      'agent_presets',
      AGENT_PRESET_STORE_VERSION,
      validateStoredAgentPreset,
    )
    this.settings = new PresetReadStore(db)
    this.sources = new FolderSources(db)
  }
  override initialize() {
    super.initialize()
    // Keep references out of collection pages, startup validation and the preview cache.
    this.db.exec(`CREATE TABLE IF NOT EXISTS agent_preset_references (
      preset_id TEXT PRIMARY KEY REFERENCES agent_presets(id) ON DELETE CASCADE,
      jpeg BLOB NOT NULL CHECK (length(jpeg) BETWEEN 1 AND ${AGENT_PREVIEW_LIMIT})
    )`)
  }
  list(query?: PresetQuery): AgentPresetPage {
    const page = this.page(query)
    return { ...page, presets: page.presets.map((p) => this.summary(p)) }
  }
  protected readImage(preset: Pick<AgentPreset, 'id' | 'reference'>): AgentPresetImage {
    if (!preset.reference) throw new Error('This agent preset has no saved reference.')
    const row = this.db
      .prepare('SELECT jpeg FROM agent_preset_references WHERE preset_id = ? AND length(jpeg) <= ?')
      .get(preset.id, AGENT_PREVIEW_LIMIT)
    const jpeg = checkedJpeg(row?.jpeg, preset.reference.sha256)
    return { ...preset.reference, data: jpeg.toString('base64') }
  }
  revision() {
    return this.db.prepare('SELECT revision FROM agent_preset_store WHERE singleton = 1').get()!
      .revision as number
  }

  private snapshot<T>(read: () => T): T {
    this.db.exec('BEGIN')
    try {
      return read()
    } finally {
      this.db.exec('ROLLBACK')
    }
  }

  protected resolve(
    { settingsPreset: approved, sourceLocation, ...saved }: StoredAgentPreset,
    local = false,
  ): {
    preset: LocalAgentPreset
    settingsPreset?: EditingPreset
  } {
    const preset: LocalAgentPreset = saved
    // A folder can be removed and opened under a new device ID. Keep the captured
    // revision and JPEG metadata intact and match only the same portable original.
    if (local && sourceLocation) {
      const { folderId, photoId, sha256 } = sourceLocation
      const matches = this.sources
        .byPortableSource(folderId, photoId, sha256)
        .map((entry) => entry.photoId)
        .filter((id) => id !== preset.source?.photoId)
      if (matches.length) preset.reopenedSourceIds = matches
    }
    if (!approved) return { preset }
    const { definitionSha256: digest, ...identity } = approved
    const settingsPreset = this.settings.find(approved.presetId)
    return {
      preset: {
        ...preset,
        settingsPreset: {
          ...(settingsPreset ? settingsIdentity(settingsPreset) : identity),
          approvedRevision: approved.revision,
          status: !settingsPreset
            ? 'missing'
            : definitionSha256(settingsPreset) === digest
              ? 'current'
              : 'changed',
        },
      },
      settingsPreset,
    }
  }

  get(id: string) {
    return this.snapshot(() => this.resolve(this.read(id), true).preset)
  }

  /** Freeze the linked definition, instructions and optional JPEG in the same read transaction. */
  readForUse(selector: AgentPresetSelector) {
    return this.snapshot(() => {
      let stored: StoredAgentPreset
      if ('name' in selector) {
        if (selector.expectedStoreRevision !== this.revision())
          throw new Error(
            'Agent Presets changed during this request. Confirm the name in a new prompt.',
          )
        const key = presetNameKey(presetName(selector.name))
        const row = this.db.prepare('SELECT id FROM agent_presets WHERE name_key = ?').get(key)
        if (!row) throw new Error('No exact Agent Preset match. Ask for the full name.')
        stored = this.read(row.id as string)
      } else {
        stored = this.expected(selector.presetId, selector.expectedPresetRevision)
      }
      const { preset, settingsPreset } = this.resolve(stored, true)
      const link = preset.settingsPreset
      if (link?.status === 'missing')
        throw new Error(
          `The Settings preset “${link.name}” is missing. Relink or detach it before use.`,
        )
      if (link?.status === 'changed')
        throw new Error(
          `The Settings preset “${link.name}” changed. Review revision ${link.revision} or detach it before use.`,
        )
      return {
        preset,
        ...(settingsPreset && { settingsPreset }),
        ...(preset.reference && { reference: this.readImage(preset) }),
      }
    })
  }

  reference(request: PresetRevisionRequest): AgentPresetImage {
    if (!exactPresetFields(request, ['presetId', 'expectedPresetRevision']))
      throw new Error('Invalid agent preset reference request.')
    return this.snapshot(() =>
      this.readImage(this.expected(request.presetId, request.expectedPresetRevision)),
    )
  }
}

/** Resolve the source revision and write the new record in the same writer transaction. */
export class AgentPresetMutations extends AgentPresetReadStore {
  private save(
    preset: StoredAgentPreset,
    { source, reference }: AgentPresetAttachment,
    settingsPreset?: PresetRevisionRequest | null,
    before?: StoredAgentPreset,
  ) {
    if (settingsPreset === null) delete preset.settingsPreset
    else if (settingsPreset) {
      const settings = this.settings.get(settingsPreset.presetId)
      if (settings.revision !== settingsPreset.expectedPresetRevision)
        throw new Error(
          'Settings preset revision conflict. Review the current preset before saving.',
        )
      preset.settingsPreset = {
        ...settingsIdentity(settings),
        definitionSha256: definitionSha256(settings),
      }
    }
    if (source !== undefined) {
      preset.source = source
      const entry = this.sources.get(source.photoId)
      if (entry?.portableFolderId)
        preset.sourceLocation = {
          folderId: entry.portableFolderId,
          photoId: entry.portablePhotoId,
          sha256: entry.sourceHash,
        }
      else delete preset.sourceLocation
    }
    let jpeg: Buffer | undefined
    if (reference === null) delete preset.reference
    else if (reference !== undefined) {
      const { data, ...metadata } = reference
      if (typeof data !== 'string' || data.length > 4 * Math.ceil(AGENT_PREVIEW_LIMIT / 3))
        throw new Error('Invalid agent preset reference image.')
      jpeg = checkedJpeg(Buffer.from(data, 'base64'), metadata.sha256)
      preset.reference = metadata
    }
    if (before) this.replace(preset, before)
    else this.insert(preset)
    if (jpeg)
      this.db
        .prepare('INSERT OR REPLACE INTO agent_preset_references (preset_id, jpeg) VALUES (?, ?)')
        .run(preset.id, jpeg)
    else if (reference === null)
      this.db.prepare('DELETE FROM agent_preset_references WHERE preset_id = ?').run(preset.id)
    return this.resolve(preset).preset
  }
  create(request: CreateAgentPresetRequest, capture: AgentPresetAttachment = {}) {
    validateCreateAgentPresetRequest(request)
    const now = new Date().toISOString()
    return this.save(
      {
        kind: 'agent-preset',
        version: AGENT_PRESET_VERSION,
        id: randomUUID(),
        revision: 1,
        createdAt: now,
        updatedAt: now,
        name: presetName(request.name),
        instructions: agentPresetInstructions(request.instructions),
        appearance: mergePresetAppearance(DEFAULT_PRESET_APPEARANCE, request.appearance),
      },
      capture,
      request.settingsPreset,
    )
  }
  duplicate(request: DuplicateAgentPresetRequest) {
    validateDuplicateAgentPresetRequest(request)
    const preset = this.expected(request.presetId, request.expectedPresetRevision)
    const now = new Date().toISOString()
    // Copy an existing approval verbatim, even when it needs review or relinking.
    return this.save(
      {
        ...preset,
        id: randomUUID(),
        revision: 1,
        name: presetName(request.name),
        createdAt: now,
        updatedAt: now,
      },
      {
        reference: preset.reference ? this.readImage(preset) : undefined,
      },
    )
  }
  update(request: UpdateAgentPresetRequest, capture: AgentPresetAttachment = {}) {
    validateUpdateAgentPresetRequest(request, capture.reference !== undefined)
    const before = this.expected(request.presetId, request.expectedPresetRevision)
    return this.save(
      {
        ...before,
        name: request.name === undefined ? before.name : presetName(request.name),
        instructions:
          request.instructions === undefined
            ? before.instructions
            : agentPresetInstructions(request.instructions),
        appearance: mergePresetAppearance(before.appearance, request.appearance),
        revision: before.revision + 1,
        updatedAt: new Date().toISOString(),
      },
      capture,
      request.settingsPreset,
      before,
    )
  }
  delete(request: PresetRevisionRequest) {
    if (!exactPresetFields(request, ['presetId', 'expectedPresetRevision']))
      throw new Error('Invalid agent preset deletion.')
    this.remove(request.presetId, request.expectedPresetRevision)
  }
}
