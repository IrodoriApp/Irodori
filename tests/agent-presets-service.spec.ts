import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import sharp from 'sharp'
import { agentPresetSettings, type AgentPresetImage } from '../src/shared/agent-presets'
import { AGENT_PREVIEW_LIMIT } from '../src/shared/agent'
import { COLLECTION_CHUNK_SIZE, CollectionChangedError } from '../src/shared/collections'
import { DEFAULT_PRESET_APPEARANCE } from '../src/shared/preset-appearance'
import { transferFixture } from './edit-transfer.helpers'
import { setup } from './library.helpers'
import { AgentPresetBatchStore } from '../src/main/agent/preset-batch-store'
import { AgentPresetRun } from '../src/main/agent/preset-use'

const night = {
  name: 'Night streets',
  instructions: 'Keep night scenes dark.\n\n  Protect the highlights.',
}

test('offline management without photos persists independent copies and rejects stale operations', async () => {
  const t = await transferFixture(0)
  try {
    expect(t.library.listAgentPresets()).toEqual({
      presets: [],
      total: 0,
      storeRevision: 0,
      anchorIndex: null,
    })
    const original = await t.library.createAgentPreset({
      name: ' Night streets ',
      instructions: night.instructions.replaceAll('\n', '\r\n'),
    })
    expect(original).toMatchObject({ ...night, revision: 1, appearance: DEFAULT_PRESET_APPEARANCE })
    const source = { presetId: original.id, expectedPresetRevision: 1 }
    await expect(t.library.createAgentPreset({ ...night, name: 'ＮIGHT STREETS' })).rejects.toThrow(
      'already exists',
    )
    await expect(t.library.duplicateAgentPreset({ ...source, name: night.name })).rejects.toThrow(
      'already exists',
    )

    const first = t.library.updateAgentPreset({
      ...source,
      appearance: { icon: 'night', color: 'blue' },
    })
    const conflicting = t.library.updateAgentPreset({ ...source, name: 'Concurrent rename' })
    await expect(conflicting).rejects.toThrow('revision conflict')
    const marked = await first
    expect(marked).toMatchObject({ ...night, revision: 2, createdAt: original.createdAt })
    await expect(t.library.duplicateAgentPreset({ ...source, name: 'Stale' })).rejects.toThrow(
      'revision conflict',
    )
    await expect(t.library.deleteAgentPreset(source)).rejects.toThrow('revision conflict')
    expect(t.events.filter((e) => e.agentPresetsChanged)).toHaveLength(2)
    expect(t.library.listAgentPresets().storeRevision).toBe(2)

    await t.restart()
    expect(t.library.getAgentPreset(original.id)).toEqual(marked)
    const copy = await t.library.duplicateAgentPreset({
      presetId: original.id,
      expectedPresetRevision: 2,
      name: 'Twilight',
    })
    expect(copy).toMatchObject({
      name: 'Twilight',
      revision: 1,
      appearance: marked.appearance,
      instructions: marked.instructions,
    })
    expect(copy.id).not.toEqual(original.id)
    const edited = await t.library.updateAgentPreset({
      presetId: copy.id,
      expectedPresetRevision: 1,
      name: 'Dusk',
      instructions: 'Preserve warm shadows.',
      appearance: { color: 'amber' },
    })
    expect(edited).toMatchObject({
      revision: 2,
      name: 'Dusk',
      instructions: 'Preserve warm shadows.',
      appearance: { icon: 'night', color: 'amber' },
    })
    expect(t.library.getAgentPreset(original.id)).toEqual(marked)
    await t.library.deleteAgentPreset({ presetId: original.id, expectedPresetRevision: 2 })
    expect(t.events.filter((e) => e.agentPresetsChanged)).toHaveLength(5)
    await t.restart()
    expect(() => t.library.getAgentPreset(original.id)).toThrow('preset is unavailable')
    expect(t.library.getAgentPreset(copy.id)).toEqual(edited)
    expect(t.library.listAgentPresets()).toMatchObject({ total: 1, storeRevision: 5 })
  } finally {
    await t.close()
  }
})

test('agent definitions cannot alter settings presets, photo edits or the edit clipboard', async () => {
  const t = await transferFixture(1)
  try {
    const history = await t.library.getEditHistory(t.ids[0])
    const settings = await t.library.createPreset({
      name: night.name,
      source: { mode: 'photo', photoId: t.ids[0], groups: ['light'] },
    })
    const before = t.library.listPresets()
    // Reopen a settings-only catalog from before Agent Presets existed.
    await t.library.close()
    const db = new DatabaseSync(join(t.root, 'library/catalog.sqlite'))
    try {
      db.exec(
        'DROP TABLE agent_preset_references; DROP TABLE agent_presets; DROP TABLE agent_preset_store',
      )
    } finally {
      db.close()
    }
    await t.restart()
    expect(t.library.listAgentPresets()).toMatchObject({ total: 0, storeRevision: 0 })
    const clipboard = await t.library.copyEdits(t.ids[0])
    const preset = await t.library.createAgentPreset(night)
    await expect(
      t.library.deleteAgentPreset({ presetId: settings.id, expectedPresetRevision: 1 }),
    ).rejects.toThrow('preset is unavailable')
    await expect(
      t.library.deletePreset({ presetId: preset.id, expectedPresetRevision: 1 }),
    ).rejects.toThrow('preset is unavailable')
    await t.library.deleteAgentPreset({ presetId: preset.id, expectedPresetRevision: 1 })
    expect(t.library.listPresets()).toEqual(before)
    expect(t.library.getPreset(settings.id)).toEqual(settings)
    expect(t.library.getEditClipboard()).toEqual(clipboard)
    expect(await t.library.getEditHistory(t.ids[0])).toEqual(history)
    expect(t.events.filter((e) => e.presetsChanged)).toHaveLength(1)
    await t.originalsUnchanged()
  } finally {
    await t.close()
  }
})

/** Exercise the catalog boundary independently of the managed rendering path. */
async function fixtureReference(
  t: Awaited<ReturnType<typeof transferFixture>>,
  index = 0,
): Promise<AgentPresetImage> {
  const { photoId, revision, settings } = await t.library.getEdits(t.ids[index])
  const { data, info } = await sharp(join(t.root, 'photos', `Photo-${index}.png`))
    .resize({ width: index === 0 ? 8 : 4 })
    .jpeg({ quality: 80 })
    .toBuffer({ resolveWithObject: true })
  return {
    photoId,
    expectedRevision: revision,
    settings: agentPresetSettings(settings),
    width: info.width,
    height: info.height,
    sha256: createHash('sha256').update(data).digest('hex'),
    data: data.toString('base64'),
  }
}

test('a linked definition survives metadata changes, requires approval of new values and freezes with the JPEG', async () => {
  const t = await transferFixture(1)
  try {
    const source = {
      mode: 'explicit' as const,
      settingsVersion: 12 as const,
      groups: ['color' as const],
      values: { saturation: 8, vibrance: 20 },
    }
    const settings = await t.library.createPreset({ name: 'Japan Colors', source })
    const settingsPreset = { presetId: settings.id, expectedPresetRevision: 1 }
    const reference = await fixtureReference(t)
    const agent = await t.library.catalogCommands.command({
      operation: 'agent-preset.create',
      payload: { request: { ...night, settingsPreset }, reference },
    })
    const identity = { presetId: agent.id, expectedPresetRevision: 1 }
    expect(agent.settingsPreset).toEqual({
      presetId: settings.id,
      name: settings.name,
      groups: source.groups,
      approvedRevision: 1,
      revision: 1,
      status: 'current',
    })
    expect(t.library.listAgentPresets().presets[0]).not.toHaveProperty('settingsPreset')
    await t.restart()
    expect(t.library.getAgentPreset(agent.id)).toEqual(agent)
    const renamed = await t.library.updatePreset({
      ...settingsPreset,
      name: 'Japan palette',
      appearance: { color: 'amber' },
    })
    const frozen = t.library.readAgentPresetUse(identity)
    expect(frozen.preset.settingsPreset).toMatchObject({
      status: 'current',
      name: renamed.name,
      revision: 2,
      approvedRevision: 1,
    })
    await t.library.updatePreset({
      presetId: settings.id,
      expectedPresetRevision: 2,
      source: { ...source, values: { vibrance: 20, saturation: 8 } },
    })
    expect(t.library.getAgentPreset(agent.id).settingsPreset?.status).toBe('current')
    const changed = await t.library.updatePreset({
      presetId: settings.id,
      expectedPresetRevision: 3,
      source: { ...source, values: { saturation: 8, vibrance: 12 } },
    })
    const review = t.library.getAgentPreset(agent.id)
    expect(review.settingsPreset).toMatchObject({
      status: 'changed',
      revision: 4,
      approvedRevision: 1,
      name: renamed.name,
    })
    expect(() => t.library.readAgentPresetUse(identity)).toThrow(/review revision 4/i)
    expect(t.library.getAgentPresetReference(identity)).toEqual(reference)
    await expect(
      t.library.updateAgentPreset({ ...identity, name: 'Stale', settingsPreset }),
    ).rejects.toThrow(/revision conflict/i)
    expect(t.library.getAgentPreset(agent.id)).toEqual(review)
    const copy = await t.library.duplicateAgentPreset({ ...identity, name: 'Copy' })
    expect(copy.settingsPreset).toEqual(review.settingsPreset)
    const approved = await t.library.updateAgentPreset({
      ...identity,
      settingsPreset: { presetId: settings.id, expectedPresetRevision: 4 },
    })
    expect(approved.settingsPreset).toMatchObject({ status: 'current', approvedRevision: 4 })
    expect(
      t.library.readAgentPresetUse({ ...identity, expectedPresetRevision: 2 }).settingsPreset,
    ).toEqual(changed)
    expect(t.library.getAgentPreset(copy.id).settingsPreset?.status).toBe('changed')
    expect(frozen.settingsPreset).toEqual(renamed)
    expect(frozen.reference).toEqual(reference)
    expect(frozen.preset.revision).toBe(1)
  } finally {
    await t.close()
  }
})

test('a deleted Settings preset stays missing after same-name recreation until relinked or detached', async () => {
  const t = await transferFixture(0)
  try {
    const spec = {
      name: 'Japan Colors',
      source: {
        mode: 'explicit' as const,
        settingsVersion: 12 as const,
        groups: ['color' as const],
        values: { saturation: 2, vibrance: 6 },
      },
    }
    const settings = await t.library.createPreset(spec)
    const settingsPreset = { presetId: settings.id, expectedPresetRevision: 1 }
    const agent = await t.library.createAgentPreset({ ...night, settingsPreset })
    const identity = { presetId: agent.id, expectedPresetRevision: 1 }
    const frozen = t.library.readAgentPresetUse(identity)
    await t.library.deletePreset(settingsPreset)
    const replacement = await t.library.createPreset(spec)
    await t.restart()
    expect(replacement.id).not.toBe(settings.id)
    const missing = { ...agent.settingsPreset, status: 'missing' }
    expect(t.library.getAgentPreset(agent.id).settingsPreset).toEqual(missing)
    expect(() => t.library.readAgentPresetUse(identity)).toThrow(/missing.*relink or detach/i)
    await expect(
      t.library.createAgentPreset({ ...night, name: 'Missing', settingsPreset }),
    ).rejects.toThrow(/unavailable/i)
    const copy = await t.library.duplicateAgentPreset({ ...identity, name: 'Copy' })
    expect(copy.settingsPreset).toEqual(missing)
    const edited = await t.library.updateAgentPreset({
      ...identity,
      instructions: 'Adapt exposure.',
    })
    expect(edited.settingsPreset).toEqual(missing)
    const linked = await t.library.updateAgentPreset({
      presetId: agent.id,
      expectedPresetRevision: 2,
      settingsPreset: { presetId: replacement.id, expectedPresetRevision: 1 },
    })
    expect(linked.settingsPreset).toMatchObject({ presetId: replacement.id, status: 'current' })
    const detached = await t.library.updateAgentPreset({
      presetId: copy.id,
      expectedPresetRevision: 1,
      settingsPreset: null,
    })
    expect(detached).not.toHaveProperty('settingsPreset')
    await t.restart()
    expect(t.library.readAgentPresetUse({ presetId: copy.id, expectedPresetRevision: 2 })).toEqual({
      preset: detached,
    })
    expect(
      t.library.readAgentPresetUse({ presetId: agent.id, expectedPresetRevision: 3 })
        .settingsPreset,
    ).toEqual(replacement)
    expect(frozen).toEqual({ preset: agent, settingsPreset: settings })
    expect(t.library.getPreset(replacement.id)).toEqual(replacement)
  } finally {
    await t.close()
  }
})

test('references survive source removal and restart, with independent cleanup and frozen reads', async () => {
  const t = await transferFixture(2)
  const db = new DatabaseSync(join(t.root, 'library/catalog.sqlite'))
  const count = () =>
    db.prepare('SELECT count(*) AS total FROM agent_preset_references').get()?.total
  try {
    const first = await fixtureReference(t)
    const second = await fixtureReference(t, 1)
    expect(second.sha256).not.toEqual(first.sha256)
    const original = await t.library.catalogCommands.command({
      operation: 'agent-preset.create',
      payload: { request: night, reference: first },
    })
    expect(original.source).toEqual({ photoId: first.photoId, expectedRevision: 0 })
    expect(original.reference).not.toHaveProperty('data')
    expect(t.library.listAgentPresets().presets[0]).not.toHaveProperty('reference')
    const identity = { presetId: original.id, expectedPresetRevision: 1 }
    await t.library.updateEdits(first.photoId, { exposureEv: 0.75 }, 0)
    expect(t.library.getAgentPresetReference(identity)).toEqual(first)
    await t.library.catalogCommands.command({
      operation: 'removal.finish',
      payload: { id: first.photoId },
    })
    await t.restart()
    const held = t.library.getAgentPresetReference(identity)
    expect(held).toEqual(first)
    const copy = await t.library.duplicateAgentPreset({ ...identity, name: 'Album copy' })
    const duplicate = { presetId: copy.id, expectedPresetRevision: 1 }
    expect(count()).toBe(2)
    await t.library.catalogCommands.command({
      operation: 'agent-preset.update',
      payload: { request: identity, reference: second },
    })
    expect(count()).toBe(2)
    expect(() => t.library.getAgentPresetReference(identity)).toThrow('revision conflict')
    expect(t.library.getAgentPresetReference({ ...identity, expectedPresetRevision: 2 })).toEqual(
      second,
    )
    expect(t.library.getAgentPresetReference(duplicate)).toEqual(first)
    await t.library.deleteAgentPreset({ ...identity, expectedPresetRevision: 2 })
    expect(count()).toBe(1)
    expect(t.library.getAgentPresetReference(duplicate)).toEqual(first)
    const removed = await t.library.updateAgentPreset(duplicate, null)
    expect(removed).not.toHaveProperty('reference')
    expect(removed.source).toEqual(original.source)
    expect(count()).toBe(0)
    expect(held).toEqual(first)
    await t.originalsUnchanged()
  } finally {
    db.close()
    await t.close()
  }
})

test('a reopened source stays protected without excluding a separate copy of the same bytes', async () => {
  const { root, service, close } = await setup()
  const batches = new AgentPresetBatchStore(root, () => {})
  try {
    const album = join(root, 'album')
    const copy = join(root, 'copy')
    for (const dir of [album, copy]) {
      await mkdir(dir)
      await copyFile('tests/fixtures/photos/alpine-lake.jpg', join(dir, 'lake.jpg'))
    }
    await service.openPaths([album])
    const [original] = service.list().photos
    await service.updateEdits(original.id, { vibrance: 12 }, 0)
    const palette = await service.createPreset({
      name: 'Alpine colors',
      source: { mode: 'photo', photoId: original.id, groups: ['color'] },
    })
    const source = { photoId: original.id, expectedRevision: 1 }
    const saved = await service.catalogCommands.command({
      operation: 'agent-preset.create',
      payload: {
        request: { ...night, settingsPreset: { presetId: palette.id, expectedPresetRevision: 1 } },
        source,
      },
    })
    expect(saved).not.toHaveProperty('sourceLocation')
    const identity = { presetId: saved.id, expectedPresetRevision: 1 }
    const folder = original.folderId!
    await service.removeFolder(folder, service.prepareFolderRemoval(folder).token)
    const duplicate = await service.duplicateAgentPreset({ ...identity, name: 'Album copy' })
    await service.openPaths([copy])
    const [other] = service.list().photos
    await service.openPaths([album])
    const restored = service.list().photos.find((photo) => photo.id !== other.id)!
    expect(restored.id).not.toBe(original.id)
    expect(service.getAgentPreset(duplicate.id)).toMatchObject({
      source,
      reopenedSourceIds: [restored.id],
    })
    const snapshot = service.readAgentPresetUse(identity)
    expect(snapshot.preset).toEqual({ ...saved, reopenedSourceIds: [restored.id] })
    expect(() => AgentPresetRun.forBatch(snapshot, { photoId: restored.id, revision: 1 })).toThrow(
      'protect the original',
    )
    const plan = await batches.prepare(
      { ...identity, photoIds: [restored.id, other.id] },
      snapshot,
      (ids) => service.inspectAgentBatch(ids, snapshot.settingsPreset),
    )
    expect(plan.photos[0].unavailable).toMatch(/protected/i)
    expect(plan.photos[1].unavailable).toBeUndefined()
    expect((await service.getEdits(restored.id)).settings.vibrance).toBe(12)
  } finally {
    batches.close()
    await close()
  }
})

test('stale, invalid and failed captures cannot change a preset, its image or its collection revision', async () => {
  const t = await transferFixture(1)
  const db = new DatabaseSync(join(t.root, 'library/catalog.sqlite'))
  try {
    const reference = await fixtureReference(t)
    const preset = await t.library.catalogCommands.command({
      operation: 'agent-preset.create',
      payload: { request: night, reference },
    })
    const page = t.library.listAgentPresets()
    const request = { presetId: preset.id, expectedPresetRevision: 1, name: 'Updated' }
    const replace = (image: AgentPresetImage) =>
      t.library.catalogCommands.command({
        operation: 'agent-preset.update',
        payload: { request, reference: image },
      })
    await expect(replace({ ...reference, sha256: 'a'.repeat(64) })).rejects.toThrow('damaged')
    await expect(
      replace({ ...reference, data: Buffer.alloc(AGENT_PREVIEW_LIMIT + 1).toString('base64') }),
    ).rejects.toThrow('reference')
    db.exec(
      "CREATE TRIGGER reject_reference BEFORE INSERT ON agent_preset_references BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    )
    await expect(replace(reference)).rejects.toThrow('disk full')
    db.exec('DROP TRIGGER reject_reference')
    await t.library.updateEdits(reference.photoId, { contrast: 10 }, 0)
    await expect(replace(reference)).rejects.toThrow('fresh')
    await expect(
      t.library.catalogCommands.command({
        operation: 'agent-preset.create',
        payload: { request: { ...night, name: 'Stale text' }, source: preset.source },
      }),
    ).rejects.toThrow('fresh')
    expect(t.library.listAgentPresets()).toEqual(page)
    expect(t.library.getAgentPreset(preset.id)).toEqual(preset)
    expect(
      t.library.getAgentPresetReference({ presetId: preset.id, expectedPresetRevision: 1 }),
    ).toEqual(reference)
  } finally {
    db.close()
    await t.close()
  }
})

test('damaged and missing copies remain replaceable and removable without hiding the instructions', async () => {
  const t = await transferFixture(1)
  const db = new DatabaseSync(join(t.root, 'library/catalog.sqlite'))
  try {
    const reference = await fixtureReference(t)
    const preset = await t.library.catalogCommands.command({
      operation: 'agent-preset.create',
      payload: { request: night, reference },
    })
    const identity = { presetId: preset.id, expectedPresetRevision: 1 }
    db.exec("UPDATE agent_preset_references SET jpeg = x'FFD800FFD9'")
    await t.restart()
    expect(t.library.getAgentPreset(preset.id).instructions).toBe(night.instructions)
    expect(() => t.library.getAgentPresetReference(identity)).toThrow('missing or damaged')
    await expect(t.library.duplicateAgentPreset({ ...identity, name: 'Broken' })).rejects.toThrow(
      'missing or damaged',
    )
    await t.library.catalogCommands.command({
      operation: 'agent-preset.update',
      payload: { request: identity, reference },
    })
    const current = { ...identity, expectedPresetRevision: 2 }
    expect(t.library.getAgentPresetReference(current)).toEqual(reference)
    db.exec('DELETE FROM agent_preset_references')
    expect(() => t.library.getAgentPresetReference(current)).toThrow('missing or damaged')
    const cleaned = await t.library.updateAgentPreset(current, null)
    expect(cleaned).not.toHaveProperty('reference')
    expect(cleaned.instructions).toBe(night.instructions)
    expect(t.library.listAgentPresets().total).toBe(1)
  } finally {
    db.close()
    await t.close()
  }
})

test('agent searches page through bounded summaries at stable revisions', async () => {
  const t = await transferFixture(0)
  try {
    const last = await t.library.createAgentPreset(night)
    for (let i = 0; i < COLLECTION_CHUNK_SIZE; i++) {
      await t.library.createAgentPreset({ ...night, name: `Album ${i}` })
    }
    const first = t.library.listAgentPresets({ anchorId: last.id })
    expect(first.presets).toHaveLength(COLLECTION_CHUNK_SIZE)
    expect(first.anchorIndex).toBe(COLLECTION_CHUNK_SIZE)
    expect(first.presets[0]).not.toHaveProperty('instructions')
    expect(
      t.library.listAgentPresets({
        offset: COLLECTION_CHUNK_SIZE,
        expectedStoreRevision: first.storeRevision,
      }).presets,
    ).toMatchObject([{ id: last.id }])
    expect(t.library.listAgentPresets({ search: '  ＮIGHT ', anchorId: last.id })).toMatchObject({
      total: 1,
      anchorIndex: 0,
    })
    expect(() => t.library.listAgentPresets({ offset: -1 })).toThrow('Invalid preset query')
    await t.library.updateAgentPreset({
      presetId: last.id,
      expectedPresetRevision: 1,
      name: 'After dark',
    })
    expect(() =>
      t.library.listAgentPresets({ expectedStoreRevision: first.storeRevision }),
    ).toThrow(CollectionChangedError)
    expect(t.library.listAgentPresets({ anchorId: last.id }).anchorIndex).toBe(0)
  } finally {
    await t.close()
  }
})

test('invalid input or a failed collection revision write rolls back without publishing an event', async () => {
  const t = await transferFixture(0)
  try {
    const before = t.library.listAgentPresets()
    await expect(t.library.createAgentPreset({ ...night, instructions: ' ' })).rejects.toThrow(
      'instructions',
    )
    const db = new DatabaseSync(join(t.root, 'library/catalog.sqlite'))
    try {
      db.exec(
        "CREATE TRIGGER reject_agent_revision BEFORE UPDATE ON agent_preset_store BEGIN SELECT RAISE(ABORT, 'disk full'); END",
      )
      await expect(t.library.createAgentPreset(night)).rejects.toThrow('disk full')
    } finally {
      db.close()
    }
    expect(t.library.listAgentPresets()).toEqual(before)
    expect(t.events.filter((e) => e.agentPresetsChanged)).toHaveLength(0)
  } finally {
    await t.close()
  }
})

for (const [failure, sql] of [
  ['future store', 'UPDATE agent_preset_store SET version = 999'],
  ['future definition', "UPDATE agent_presets SET data = json_set(data, '$.version', 999)"],
  ['inconsistent index', "UPDATE agent_presets SET name_key = 'unrelated'"],
  ['incomplete schema', 'DROP TABLE agent_presets'],
]) {
  test(`startup protects the catalog from writes on ${failure}`, async () => {
    const t = await transferFixture(0)
    try {
      await t.library.createAgentPreset(night)
      await t.library.close()
      const path = join(t.root, 'library/catalog.sqlite')
      const db = new DatabaseSync(path)
      try {
        db.exec(sql)
      } finally {
        db.close()
      }
      const before = await readFile(path)
      await expect(t.restart()).rejects.toThrow('agent preset store format is unsupported')
      expect(await readFile(path)).toEqual(before)
    } finally {
      await t.close()
    }
  })
}
