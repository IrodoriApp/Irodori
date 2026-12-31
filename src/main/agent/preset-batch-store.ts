import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  AGENT_BATCH_SAMPLE_LIMIT,
  type AgentBatchAttachment,
  type AgentBatchOutcome,
  type AgentBatchPhoto,
  type AgentBatchPlan,
  type AgentBatchPreparation,
  type AgentBatchReport,
  type AgentBatchResult,
  type AgentBatchSnapshot,
  type AgentBatchStart,
} from '../../shared/agent-preset-batch'
import { agentPresetInstructions, isAgentPresetSource } from '../../shared/agent-presets'
import { editTransferCapabilities } from '../../shared/edit-transfer-controls'
import {
  exactPresetFields,
  validatePresetId,
  validatePresetRevision,
  type PresetRevisionRequest,
} from '../../shared/presets'
import { catalogTransaction } from '../catalog/transaction'

type Header = Omit<AgentBatchReport, 'photos'>

const protectedSource = 'Protected Agent Preset source photo.'
const interrupted =
  'Work stopped. Edits may have been saved. Check photo history before trying again.'
const partial = 'Edits were saved without a final review. Inspect this photo before continuing.'

function checkIds(ids: string[], allowEmpty = false) {
  if (
    !Array.isArray(ids) ||
    (!ids.length && !allowEmpty) ||
    ids.length > editTransferCapabilities.maxTargets ||
    ids.some((id) => typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) ||
    new Set(ids).size !== ids.length
  )
    throw new Error('Choose a valid selection of distinct photos.')
}

function checkPreset(request: PresetRevisionRequest, { preset }: AgentBatchSnapshot) {
  validatePresetId(request.presetId)
  validatePresetRevision(request.expectedPresetRevision)
  if (preset.id !== request.presetId || preset.revision !== request.expectedPresetRevision)
    throw new Error('The Agent Preset changed. Review the selection again.')
}

/** The latest report is durable. A local preview and its authority to start work are not. */
export class AgentPresetBatchStore {
  private readonly db: DatabaseSync
  private notification?: ReturnType<typeof setTimeout>
  private progress?: AgentBatchReport['progress']
  private preparing = false
  private prepared?: {
    plan: AgentBatchPlan
    created: number
    previous?: AgentBatchResult[]
  }

  constructor(
    profile: string,
    private changed: (report: AgentBatchReport) => void,
  ) {
    const directory = join(profile, 'agent')
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(join(directory, 'preset-batch.sqlite'))
    try {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS batch (
          singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
          id TEXT NOT NULL, presetId TEXT NOT NULL, name TEXT NOT NULL,
          revision INTEGER NOT NULL, mode TEXT NOT NULL, status TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS photos (
          ordinal INTEGER PRIMARY KEY, photoId TEXT UNIQUE NOT NULL, filename TEXT NOT NULL,
          outcome TEXT NOT NULL, message TEXT
        )`)
      if (this.header()?.status === 'running') this.settle(true)
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  private header() {
    return this.db.prepare('SELECT id, presetId, name, revision, mode, status FROM batch').get() as
      Header | undefined
  }

  get(): AgentBatchReport | null {
    const batch = this.header()
    if (!batch) return null
    const rows = this.db
      .prepare('SELECT photoId, filename, outcome, message FROM photos ORDER BY ordinal LIMIT ?')
      .all(editTransferCapabilities.maxTargets + 1) as (Omit<AgentBatchResult, 'message'> & {
      message: string | null
    })[]
    if (rows.length > editTransferCapabilities.maxTargets)
      throw new Error('Invalid batch report size.')
    const photos = rows.map(({ message, ...photo }) => (message ? { ...photo, message } : photo))
    return { ...batch, photos, ...(this.progress && { progress: { ...this.progress } }) }
  }

  async prepare(
    request: AgentBatchPreparation,
    snapshot: AgentBatchSnapshot,
    inspect: (photoIds: string[]) => Promise<AgentBatchPhoto[]>,
  ): Promise<AgentBatchPlan> {
    if (
      !exactPresetFields(
        request,
        ['presetId', 'expectedPresetRevision', 'photoIds'],
        ['previousBatchId'],
      )
    )
      throw new Error('Invalid Agent Preset batch preparation.')
    checkPreset(request, snapshot)
    const { previousBatchId } = request
    checkIds(request.photoIds, previousBatchId !== undefined)
    if (previousBatchId !== undefined) validatePresetId(previousBatchId)
    const current = this.header()
    if (current?.status === 'running' || this.preparing)
      throw new Error('Wait for the current batch or selection check to finish.')
    if (
      previousBatchId !== undefined &&
      (current?.id !== previousBatchId || current.presetId !== request.presetId)
    )
      throw new Error('This batch is no longer available for that Agent Preset.')
    const previous = previousBatchId ? this.get()!.photos : undefined
    const ids = previous ? previous.map((photo) => photo.photoId) : [...request.photoIds]
    if (previous) checkIds(ids)
    this.preparing = true
    try {
      const checked = await inspect(ids)
      if (!this.db.isOpen || this.header()?.id !== current?.id)
        throw new Error('The batch changed while checking photos. Review the selection again.')
      if (checked.length !== ids.length) throw new Error('The selection check was incomplete.')
      const { preset, reference } = snapshot
      const photos = checked.map((photo, index) => {
        if (photo.photoId !== ids[index]) throw new Error('The selection changed during review.')
        const prior = previous?.[index]
        if (prior?.outcome === 'completed' || prior?.outcome === 'unchanged')
          return {
            photoId: prior.photoId,
            filename: prior.filename,
            revision: photo.revision,
            thumbnailUrl: photo.thumbnailUrl,
            completed: true,
          }
        if (isAgentPresetSource(preset, photo.photoId) || prior?.outcome === 'excluded')
          return { ...photo, unavailable: protectedSource }
        if (!Number.isSafeInteger(photo.revision) || photo.revision < 0)
          return {
            ...photo,
            filename: prior?.filename ?? photo.filename,
            unavailable:
              photo.unavailable || 'Photo unavailable. Restore the source and try again.',
          }
        return photo
      })
      const plan = { id: randomUUID(), preset, ...(reference && { reference }), photos }
      this.prepared = { plan: structuredClone(plan), previous, created: Date.now() }
      return plan
    } finally {
      this.preparing = false
    }
  }

  /** Resolve the exact choice before acknowledgement, without replacing the last saved report. */
  resolve(
    attachment: AgentBatchAttachment,
    snapshot: AgentBatchSnapshot,
    revisions: (ids: string[]) => Map<string, number>,
  ): AgentBatchStart {
    if (
      !exactPresetFields(
        attachment,
        ['presetId', 'expectedPresetRevision', 'planId', 'attachmentId', 'mode', 'photoIds'],
        ['instructions'],
      )
    )
      throw new Error('Invalid Agent Preset batch attachment.')
    validatePresetId(attachment.attachmentId)
    checkPreset(attachment, snapshot)
    checkIds(attachment.photoIds)
    const { mode, photoIds, planId } = attachment
    const pending = this.prepared
    if (
      !pending ||
      planId !== pending.plan.id ||
      Date.now() - pending.created > editTransferCapabilities.preparationTtlMs
    )
      throw new Error('The selection review expired. Review the photos again.')
    const { plan, previous } = pending
    checkPreset(attachment, plan)
    const instructions =
      attachment.instructions === undefined
        ? undefined
        : agentPresetInstructions(attachment.instructions)
    const eligible = plan.photos.filter((photo) => !photo.completed && !photo.unavailable)
    const chosen = new Set(photoIds)
    const ordered = eligible
      .filter((photo) => chosen.has(photo.photoId))
      .map((photo) => photo.photoId)
    if (
      ordered.length !== chosen.size ||
      (mode === 'sample'
        ? chosen.size > AGENT_BATCH_SAMPLE_LIMIT
        : mode !== 'selection' || chosen.size !== eligible.length)
    )
      throw new Error(
        'Choose an eligible sample or all eligible photos from the reviewed selection.',
      )
    const current = revisions(ordered)
    const targets: AgentBatchStart['targets'] = []
    const photos = plan.photos.map(
      ({ photoId, filename, unavailable, completed }, index): AgentBatchResult => {
        if (completed) return { ...previous![index] }
        const photo = { photoId, filename }
        if (isAgentPresetSource(plan.preset, photoId) || previous?.[index].outcome === 'excluded')
          return { ...photo, outcome: 'excluded', message: protectedSource }
        if (unavailable) return { ...photo, outcome: 'skipped', message: unavailable }
        if (!chosen.has(photoId)) return { ...photo, outcome: 'remaining' }
        const revision = current.get(photoId)
        if (revision === undefined || revision < 0)
          return {
            ...photo,
            outcome: 'skipped',
            message: 'Photo unavailable. Restore the source and try again.',
          }
        if (revision !== plan.photos[index].revision)
          return {
            ...photo,
            outcome: 'conflicted',
            message: 'Edits changed since review. Inspect the current photo before trying again.',
          }
        targets.push({ photoId, revision })
        return { ...photo, outcome: 'waiting' }
      },
    )
    const { id: presetId, name, revision } = snapshot.preset
    return {
      report: { id: planId, presetId, name, revision, mode, status: 'running', photos },
      targets,
      ...(instructions && { instructions }),
    }
  }

  start({ report, targets }: AgentBatchStart) {
    if (this.prepared?.plan.id !== report.id || this.header()?.status === 'running')
      throw new Error('This batch has expired or already started.')
    catalogTransaction(this.db, () => {
      this.db.exec('DELETE FROM batch; DELETE FROM photos')
      this.db
        .prepare('INSERT INTO batch VALUES (1, ?, ?, ?, ?, ?, ?)')
        .run(report.id, report.presetId, report.name, report.revision, report.mode, report.status)
      const insert = this.db.prepare('INSERT INTO photos VALUES (?, ?, ?, ?, ?)')
      report.photos.forEach(({ photoId, filename, outcome, message }, i) =>
        insert.run(i, photoId, filename, outcome, message ?? null),
      )
    })
    this.progress = { completed: 0, total: targets.length }
    this.prepared = undefined
    this.publish()
  }

  update(id: string, photoId: string, outcome: AgentBatchOutcome, message?: string) {
    const header = this.header()
    if (header?.id !== id || header.status !== 'running') return
    const result = this.db
      .prepare(
        `UPDATE photos SET outcome = ?, message = ?
      WHERE photoId = ? AND (outcome IN ('waiting','working') OR
        (outcome = 'partial' AND ? IN ('partial','completed')))`,
      )
      .run(outcome, message || (outcome === 'partial' ? partial : null), photoId, outcome)
    if (result.changes && this.progress && (outcome === 'completed' || outcome === 'unchanged'))
      this.progress.completed++
    // Each receipt is durable immediately. Coalesce full-report transfers to the renderer.
    if (result.changes && !this.notification)
      this.notification = setTimeout(() => this.publish(), 120)
  }

  private publish() {
    clearTimeout(this.notification)
    this.notification = undefined
    this.changed(this.get()!)
  }

  private settle(stopped: boolean) {
    catalogTransaction(this.db, () => {
      const pending = this.db
        .prepare(
          `UPDATE photos SET outcome = 'interrupted', message = ?
        WHERE outcome IN ('waiting','working')`,
        )
        .run(interrupted)
      this.db
        .prepare('UPDATE batch SET status = ?')
        .run(stopped || pending.changes ? 'interrupted' : 'finished')
    })
  }

  finish(id: string, interrupted: boolean) {
    const batch = this.header()
    if (batch?.id !== id || batch.status !== 'running') return
    this.settle(interrupted)
    this.progress = undefined
    this.publish()
  }

  close() {
    clearTimeout(this.notification)
    this.prepared = undefined
    if (this.db.isOpen) this.db.close()
  }
}
