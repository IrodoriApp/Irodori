import type { DatabaseSync } from 'node:sqlite'
import { COLLECTION_CHUNK_SIZE, CollectionChangedError } from '../shared/collections'
import {
  PRESET_STORE_VERSION,
  exactPresetFields,
  presetNameKey,
  validateEditingPreset,
  validatePresetId,
  validatePresetRevision,
  type EditingPreset,
  type PresetPage,
  type PresetQuery,
  type PresetSummary,
} from '../shared/presets'
import { DEFAULT_PRESET_APPEARANCE } from '../shared/preset-appearance'

type NamedPreset = Omit<PresetSummary, 'groups'>

/** Both collections use identical ordering, paging and revision checks. Table names are fixed by the store. */
export abstract class PresetCollection<T extends NamedPreset> {
  protected constructor(
    protected db: DatabaseSync,
    private store: 'preset_store' | 'agent_preset_store',
    private rows: 'edit_presets' | 'agent_presets',
    private version: number,
    private validate: (value: unknown) => asserts value is T,
  ) {}

  validateExisting() {
    try {
      const tables = this.db
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN (?, ?)")
        .all(this.store, this.rows)
      if (!tables.length) return
      const state = this.db.prepare(`SELECT * FROM ${this.store}`).all() as {
        singleton: number
        version: number
        revision: number
      }[]
      const legacy = this.store === 'preset_store' && state[0]?.version === 1
      if (
        tables.length !== 2 ||
        state.length !== 1 ||
        state[0].singleton !== 1 ||
        (!legacy && state[0].version !== this.version) ||
        !Number.isSafeInteger(state[0].revision) ||
        state[0].revision < 0
      )
        throw new Error('Invalid preset store version.')
      for (const row of this.db
        .prepare(`SELECT id, name_key, data FROM ${this.rows}`)
        .iterate() as Iterable<{ id: string; name_key: string; data: string }>) {
        const p = JSON.parse(row.data)
        if (legacy) validateEditingPreset(p, true)
        else this.validate(p)
        if (p.id !== row.id || presetNameKey(p.name) !== row.name_key)
          throw new Error('Invalid preset index.')
      }
    } catch (cause) {
      const label = this.store === 'preset_store' ? 'preset' : 'agent preset'
      throw new Error(`This ${label} store format is unsupported. Its library was preserved.`, {
        cause,
      })
    }
  }

  /** Only the startup transaction can create tables. */
  initialize() {
    this.db
      .exec(`CREATE TABLE IF NOT EXISTS ${this.store} (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), version INTEGER NOT NULL, revision INTEGER NOT NULL);
      INSERT OR IGNORE INTO ${this.store} VALUES (1, ${this.version}, 0);
      CREATE TABLE IF NOT EXISTS ${this.rows} (id TEXT PRIMARY KEY, name_key TEXT NOT NULL UNIQUE, data TEXT NOT NULL);`)
    const state = this.db.prepare(`SELECT version FROM ${this.store} WHERE singleton = 1`).get()
    if (state?.version !== this.version) this.migrate(state?.version)
  }

  protected migrate(version: unknown) {
    throw new Error(`Unsupported preset store version ${String(version)}.`)
  }

  protected findById(id: string): T | undefined {
    validatePresetId(id)
    const row = this.db.prepare(`SELECT data FROM ${this.rows} WHERE id = ?`).get(id) as
      { data: string } | undefined
    if (!row) return undefined
    const preset = JSON.parse(row.data)
    this.validate(preset)
    return preset
  }

  protected read(id: string): T {
    const preset = this.findById(id)
    if (!preset) throw new Error('This preset is unavailable. Refresh the presets list.')
    return preset
  }

  protected page(query: PresetQuery = {}) {
    if (
      !exactPresetFields(query, [], ['search', 'offset', 'expectedStoreRevision', 'anchorId']) ||
      (query.search !== undefined &&
        (typeof query.search !== 'string' || query.search.length > 500)) ||
      (query.offset !== undefined && (!Number.isSafeInteger(query.offset) || query.offset < 0)) ||
      (query.expectedStoreRevision !== undefined &&
        (!Number.isSafeInteger(query.expectedStoreRevision) || query.expectedStoreRevision < 0))
    )
      throw new Error('Invalid preset query.')
    if (query.anchorId !== undefined) validatePresetId(query.anchorId)
    // A read transaction freezes the count, ordering revision and chunk together.
    this.db.exec('BEGIN')
    try {
      const { revision } = this.db
        .prepare(`SELECT revision FROM ${this.store} WHERE singleton = 1`)
        .get() as { revision: number }
      if (query.expectedStoreRevision !== undefined && query.expectedStoreRevision !== revision)
        throw new CollectionChangedError()
      const search = presetNameKey(query.search?.trim() ?? ''),
        where = 'instr(name_key, ?) > 0',
        total = (
          this.db
            .prepare(`SELECT COUNT(*) AS count FROM ${this.rows} WHERE ${where}`)
            .get(search) as { count: number }
        ).count,
        rows = this.db
          .prepare(
            `SELECT data FROM ${this.rows} WHERE ${where} ORDER BY name_key, id LIMIT ? OFFSET ?`,
          )
          .all(search, COLLECTION_CHUNK_SIZE, query.offset ?? 0) as { data: string }[]
      const anchor =
        query.anchorId &&
        (this.db
          .prepare(`SELECT id, name_key FROM ${this.rows} WHERE id = ? AND ${where}`)
          .get(query.anchorId, search) as { id: string; name_key: string } | undefined)
      const anchorIndex = anchor
        ? (
            this.db
              .prepare(
                `SELECT COUNT(*) AS count FROM ${this.rows} WHERE ${where} AND (name_key < ? OR (name_key = ? AND id < ?))`,
              )
              .get(search, anchor.name_key, anchor.name_key, anchor.id) as { count: number }
          ).count
        : null
      return {
        total,
        storeRevision: revision,
        anchorIndex,
        presets: rows.map((row) => JSON.parse(row.data) as T),
      }
    } finally {
      this.db.exec('ROLLBACK')
    }
  }

  protected summary({ id, name, revision, createdAt, updatedAt, appearance }: T): NamedPreset {
    return { id, name, revision, createdAt, updatedAt, appearance }
  }

  /** Mutations run only inside the dedicated catalog writer's transaction. */
  private unique(name: string, except?: string) {
    const row = this.db
      .prepare(`SELECT id FROM ${this.rows} WHERE name_key = ?`)
      .get(presetNameKey(name)) as { id: string } | undefined
    if (row && row.id !== except) throw new Error('A preset with this name already exists.')
  }
  private changed() {
    this.db.exec(`UPDATE ${this.store} SET revision = revision + 1 WHERE singleton = 1`)
  }
  protected insert(preset: T) {
    this.validate(preset)
    if (preset.revision !== 1) throw new Error('A new preset must start at revision 1.')
    this.unique(preset.name)
    this.db
      .prepare(`INSERT INTO ${this.rows} VALUES (?, ?, ?)`)
      .run(preset.id, presetNameKey(preset.name), JSON.stringify(preset))
    this.changed()
    return preset
  }
  protected replace(preset: T, before: T) {
    this.validate(preset)
    if (
      preset.id !== before.id ||
      preset.revision !== before.revision + 1 ||
      preset.createdAt !== before.createdAt
    )
      throw new Error('Invalid preset replacement.')
    this.unique(preset.name, preset.id)
    this.db
      .prepare(`UPDATE ${this.rows} SET name_key = ?, data = ? WHERE id = ?`)
      .run(presetNameKey(preset.name), JSON.stringify(preset), preset.id)
    this.changed()
    return preset
  }
  protected expected(id: string, revision: number) {
    validatePresetRevision(revision)
    const p = this.read(id)
    if (p.revision !== revision)
      throw new Error('Preset revision conflict. Refresh the preset before trying again.')
    return p
  }
  protected remove(id: string, revision: number) {
    this.expected(id, revision)
    this.db.prepare(`DELETE FROM ${this.rows} WHERE id = ?`).run(id)
    this.changed()
  }
}

export class PresetReadStore extends PresetCollection<EditingPreset> {
  constructor(db: DatabaseSync) {
    super(db, 'preset_store', 'edit_presets', PRESET_STORE_VERSION, validateEditingPreset)
  }
  get(id: string) {
    return this.read(id)
  }
  find(id: string) {
    return this.findById(id)
  }
  protected override migrate(version: unknown) {
    if (version !== 1) return super.migrate(version)
    const update = this.db.prepare('UPDATE edit_presets SET data = ? WHERE id = ?')
    for (const row of this.db.prepare('SELECT id, data FROM edit_presets').iterate() as Iterable<{
      id: string
      data: string
    }>) {
      const preset = JSON.parse(row.data)
      validateEditingPreset(preset, true)
      const migrated: EditingPreset = {
        ...preset,
        appearance: preset.appearance ?? { ...DEFAULT_PRESET_APPEARANCE },
      }
      validateEditingPreset(migrated)
      update.run(JSON.stringify(migrated), row.id)
    }
    this.db
      .prepare('UPDATE preset_store SET version = ? WHERE singleton = 1')
      .run(PRESET_STORE_VERSION)
  }
  list(query?: PresetQuery): PresetPage {
    const page = this.page(query)
    return {
      ...page,
      presets: page.presets.map((p) => ({ ...this.summary(p), groups: p.definition.groups })),
    }
  }
}

export class PresetMutations extends PresetReadStore {
  create(preset: EditingPreset) {
    return this.insert(preset)
  }
  update(preset: EditingPreset, expectedPresetRevision: number) {
    return this.replace(preset, this.expected(preset.id, expectedPresetRevision))
  }
  delete(id: string, revision: number) {
    this.remove(id, revision)
  }
}
