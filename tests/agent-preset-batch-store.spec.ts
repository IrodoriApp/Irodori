import { expect, test as base } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentPresetBatchStore } from '../src/main/agent/preset-batch-store'
import type {
  AgentBatchAttachment,
  AgentBatchMode,
  AgentBatchReport,
  AgentBatchSnapshot,
} from '../src/shared/agent-preset-batch'
import { editTransferCapabilities } from '../src/shared/edit-transfer-controls'

const ids = Array.from({ length: 75 }, (_, i) => i.toString(16).padStart(64, '0'))
const presetId = randomUUID()
const snapshot: AgentBatchSnapshot = {
  preset: {
    kind: 'agent-preset',
    version: 1,
    id: presetId,
    revision: 1,
    name: 'Travel',
    appearance: { icon: 'general', color: 'neutral' },
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-01T10:00:00Z',
    instructions: 'Private guidance to protect warm highlights.',
    source: { photoId: ids[0], expectedRevision: 1 },
  },
}
const identity = { presetId, expectedPresetRevision: 1 }
const instructions = 'Cooler skies for this run only.'
const inspect = async (photos: string[]) =>
  photos.map((photoId) => ({
    photoId,
    filename: 'Photo-' + ids.indexOf(photoId) + '.jpg',
    revision: 1,
    thumbnailUrl: 'local-thumbnail-' + photoId,
    ...(photoId === ids[1] && { unavailable: 'Incompatible camera group.' }),
  }))
const revisions = (photos: string[]) => new Map(photos.map((id) => [id, 1]))
function attach(
  planId: string,
  photoIds: string[],
  mode: AgentBatchMode = 'sample',
): AgentBatchAttachment {
  return { ...identity, attachmentId: randomUUID(), planId, photoIds, mode, instructions }
}

async function setup() {
  const profile = await mkdtemp(join(tmpdir(), 'irodori-agent-batch-'))
  const events: AgentBatchReport[] = []
  const open = () => new AgentPresetBatchStore(profile, (report) => events.push(report))
  let store = open()
  return {
    get store() {
      return store
    },
    events,
    profile,
    restart() {
      store.close()
      store = open()
    },
    async close() {
      store.close()
      await rm(profile, { recursive: true, force: true })
    },
  }
}

const test = base.extend<{ journal: Awaited<ReturnType<typeof setup>> }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires destructured fixtures.
  journal: async ({}, use) => {
    const journal = await setup()
    try {
      await use(journal)
    } finally {
      await journal.close()
    }
  },
})

test('local review keeps ordered hidden records, protects the source and grants only the approved eligible subset', async ({
  journal,
}) => {
  const { store } = journal
  const plan = await store.prepare({ ...identity, photoIds: ids }, snapshot, inspect)
  expect(plan.photos).toHaveLength(ids.length)
  expect(plan.photos[0].unavailable).toMatch(/protected/i)
  expect(plan.photos[1].unavailable).toMatch(/incompatible/i)
  expect(plan.photos.at(-1)).toMatchObject({
    photoId: ids.at(-1),
    thumbnailUrl: 'local-thumbnail-' + ids.at(-1),
  })
  const selection = attach(plan.id, ids.slice(2), 'selection')
  for (const invalid of [
    { ...selection, photoIds: ids.slice(3) },
    { ...selection, photoIds: [ids[0], ...ids.slice(2)] },
    { ...selection, expectedPresetRevision: 2 },
    { ...selection, attachmentId: '' },
    { ...selection, mode: 'all' },
    { ...selection, instructions: 'x'.repeat(16001) },
    { ...selection, folderId: ids[1] },
    attach(plan.id, []),
    attach(plan.id, [ids[1]]),
    attach(plan.id, [ids[2], ids[2]]),
    attach(plan.id, ['e'.repeat(64)]),
    attach(plan.id, ids.slice(2, 13)),
  ])
    expect(() => store.resolve(invalid as AgentBatchAttachment, snapshot, revisions)).toThrow()
  const changed = { ...snapshot, preset: { ...snapshot.preset, revision: 2 } }
  expect(() => store.resolve(selection, changed, revisions)).toThrow(/changed/i)
  expect(() =>
    store.resolve({ ...selection, expectedPresetRevision: 2 }, changed, revisions),
  ).toThrow(/changed/i)
  // Simulate renderer mutations. The private plan retains the reviewed identities and revisions.
  plan.photos[0].unavailable = undefined
  plan.photos[2].revision = 7
  expect(() => store.resolve(attach(plan.id, [ids[0]]), snapshot, revisions)).toThrow()
  const sample = store.resolve(attach(plan.id, [ids[74], ids[2]]), snapshot, revisions)
  expect(sample.targets).toEqual([
    { photoId: ids[2], revision: 1 },
    { photoId: ids[74], revision: 1 },
  ])
  expect(sample.instructions).toBe(instructions)
  expect(sample.report.photos.slice(0, 4).map((p) => p.outcome)).toEqual([
    'excluded',
    'skipped',
    'waiting',
    'remaining',
  ])
  expect(store.get()).toBeNull()
  expect(journal.events).toHaveLength(0)
  const next = await store.prepare({ ...identity, photoIds: ids }, snapshot, inspect)
  expect(() => store.resolve(selection, snapshot, revisions)).toThrow(/expired/i)
  expect(() => store.start(sample)).toThrow(/expired/i)
  expect(
    store.resolve({ ...selection, planId: next.id }, snapshot, revisions).targets,
  ).toHaveLength(ids.length - 2)
})

test('continuation after restart excludes reviewed samples, adopts the revised look and preserves late conflicts', async ({
  journal,
}) => {
  const original = ids.slice(0, 7)
  const plan = await journal.store.prepare({ ...identity, photoIds: original }, snapshot, inspect)
  const sample = journal.store.resolve(attach(plan.id, [ids[2], ids[4]]), snapshot, revisions)
  journal.store.start(sample)
  expect(journal.store.get()?.progress).toEqual({ completed: 0, total: 2 })
  expect(() => journal.store.start(sample)).toThrow()
  journal.store.update(plan.id, ids[2], 'completed', 'Reviewed.')
  journal.store.update(plan.id, ids[4], 'unchanged')
  journal.store.update(plan.id, ids[3], 'completed')
  expect(journal.store.get()?.progress).toEqual({ completed: 2, total: 2 })
  journal.store.finish(plan.id, false)
  const trial = journal.store.get()!
  expect(trial.status).toBe('finished')
  expect(trial.photos.map((p) => p.outcome)).toEqual([
    'excluded',
    'skipped',
    'completed',
    'remaining',
    'unchanged',
    'remaining',
    'remaining',
  ])
  journal.restart()
  expect(journal.store.get()).toEqual(trial)
  const revised = {
    ...snapshot,
    preset: { ...snapshot.preset, revision: 2, name: 'Travel, softer' },
  }
  const request = {
    presetId,
    expectedPresetRevision: 2,
    previousBatchId: plan.id,
    photoIds: [ids[74]],
  }
  await expect(
    journal.store.prepare({ ...request, previousBatchId: randomUUID() }, revised, inspect),
  ).rejects.toThrow(/no longer/i)
  const next = await journal.store.prepare(request, revised, inspect)
  expect(next.photos.map((p) => p.photoId)).toEqual(original)
  expect(next.photos.filter((p) => p.completed).map((p) => p.photoId)).toEqual([ids[2], ids[4]])
  const approval = {
    ...attach(next.id, [ids[3], ids[5], ids[6]], 'selection'),
    expectedPresetRevision: 2,
  }
  expect(() =>
    journal.store.resolve({ ...approval, photoIds: original.slice(2) }, revised, revisions),
  ).toThrow()
  const start = journal.store.resolve(
    approval,
    revised,
    () =>
      new Map([
        [ids[3], 2],
        [ids[6], 1],
      ]),
  )
  expect(start.targets).toEqual([{ photoId: ids[6], revision: 1 }])
  expect(start.report.photos[3]).toMatchObject({
    outcome: 'conflicted',
    message: expect.stringMatching(/changed/i),
  })
  expect(start.report.photos[5]).toMatchObject({
    outcome: 'skipped',
    message: expect.stringMatching(/unavailable/i),
  })
  expect(journal.store.get()).toEqual(trial)
  journal.store.start(start)
  journal.store.update(plan.id, ids[6], 'completed')
  journal.store.finish(plan.id, true)
  journal.store.update(next.id, ids[6], 'failed', 'Connection failed.')
  journal.store.finish(next.id, false)
  const report = journal.store.get()!
  expect(report).toMatchObject({ name: revised.preset.name, revision: 2, status: 'finished' })
  expect(report.photos[2]).toEqual(trial.photos[2])
  expect(report.photos[4]).toEqual(trial.photos[4])
  expect(report.photos[6]).toMatchObject({ outcome: 'failed', message: 'Connection failed.' })
})

for (const reason of ['Stop', 'restart']) {
  test(
    reason +
      ' retains confirmed results, unreviewed writes, pending work and untouched trial photos',
    async ({ journal }) => {
      const { store } = journal
      const plan = await store.prepare({ ...identity, photoIds: ids }, snapshot, inspect)
      store.start(store.resolve(attach(plan.id, ids.slice(2, 6)), snapshot, revisions))
      store.update(plan.id, ids[2], 'working')
      store.update(plan.id, ids[2], 'partial')
      store.update(plan.id, ids[2], 'completed')
      store.update(plan.id, ids[3], 'partial')
      store.update(plan.id, ids[3], 'interrupted')
      store.update(plan.id, ids[4], 'working')
      expect(store.get()?.photos[3].outcome).toBe('partial')
      expect(journal.events).toHaveLength(1)
      if (reason === 'Stop') {
        store.finish(plan.id, true)
        expect(journal.events.at(-1)).toEqual(store.get())
      }
      journal.restart()
      const saved = journal.store.get()!
      expect(saved.status).toBe('interrupted')
      expect(saved.photos.slice(2, 7).map((p) => p.outcome)).toEqual([
        'completed',
        'partial',
        'interrupted',
        'interrupted',
        'remaining',
      ])
      expect(saved.photos[3].message).toMatch(/review/i)
      expect(saved.photos[4].message).toMatch(/history/i)
      journal.store.update(plan.id, ids[4], 'completed')
      expect(journal.store.get()).toEqual(saved)
      const disk = await readFile(join(journal.profile, 'agent', 'preset-batch.sqlite'))
      for (const text of [snapshot.preset.instructions, instructions, 'local-thumbnail-'])
        expect(disk.includes(text)).toBe(false)
      const continuation = await journal.store.prepare(
        { ...identity, photoIds: [], previousBatchId: plan.id },
        snapshot,
        inspect,
      )
      expect(continuation.photos.filter((p) => p.completed).map((p) => p.photoId)).toEqual([ids[2]])
      expect(journal.store.get()).toEqual(saved)
    },
  )
}

test('invalid, oversized or concurrent preflight cannot create a usable plan', async ({
  journal,
}) => {
  const { store } = journal
  for (const photoIds of [
    [],
    [ids[0], ids[0]],
    ['bad'],
    new Array(editTransferCapabilities.maxTargets + 1).fill(ids[0]),
  ])
    await expect(store.prepare({ ...identity, photoIds }, snapshot, inspect)).rejects.toThrow(
      /selection/i,
    )
  const request = { ...identity, photoIds: ids }
  await expect(store.prepare(request, snapshot, async () => [])).rejects.toThrow(/incomplete/i)
  await expect(
    store.prepare(request, snapshot, async () => inspect([...ids].reverse())),
  ).rejects.toThrow(/changed/i)
  const current = store.prepare(request, snapshot, inspect)
  await expect(store.prepare(request, snapshot, inspect)).rejects.toThrow(/wait/i)
  const result = await current
  expect(store.get()).toBeNull()
  journal.restart()
  expect(() => journal.store.resolve(attach(result.id, [ids[2]]), snapshot, revisions)).toThrow(
    /expired/i,
  )
})
