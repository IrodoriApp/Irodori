import type { AgentPhotoTarget } from '../../shared/agent'
import type {
  AgentBatchAttachment,
  AgentBatchMode,
  AgentBatchOutcome,
  AgentBatchPreparation,
  AgentBatchSnapshot,
  AgentBatchStart,
} from '../../shared/agent-preset-batch'
import type { AgentPresetBatchStore } from './preset-batch-store'
import {
  AgentPresetRun,
  applyBaseTool,
  contextTools,
  isPresetWrite,
  type AgentPresetAccess,
} from './preset-use'

export const prepareBatchTool = 'irodori_prepare_agent_preset_batch'
export const nextPhotoTool = 'irodori_next_agent_preset_photo'
export const finishPhotoTool = 'irodori_finish_agent_preset_photo'

export interface AgentBatchAccess {
  store: AgentPresetBatchStore
  revisions(ids: string[]): Map<string, number>
  prepare(request: AgentBatchPreparation, mode: AgentBatchMode, signal: AbortSignal): Promise<void>
}

interface CurrentPhoto extends AgentPhotoTarget {
  use: AgentPresetRun
  changed: boolean
}

const reviewNeeded =
  'Edits were saved without a final review. Inspect the photo and history before retrying.'
const conflict = 'The photo changed outside this batch. Review the newer edits before trying again.'

/** One acknowledged prompt, one frozen selection and at most one photo in progress. */
export class AgentPresetBatch {
  readonly start: AgentBatchStart
  readonly snapshot: AgentBatchSnapshot
  private readonly store: AgentPresetBatchStore
  private index = 0
  private accepted = false
  private busy = false
  private stopped = false
  private finished = false
  private photo?: CurrentPhoto

  constructor(
    private attachment: AgentBatchAttachment,
    access: AgentPresetAccess,
    private revision: (id: string) => Promise<number>,
  ) {
    if (!access.batch) throw new Error('Agent Preset batches are unavailable.')
    this.store = access.batch.store
    this.snapshot = access.read({
      presetId: attachment.presetId,
      expectedPresetRevision: attachment.expectedPresetRevision,
    })
    this.start = this.store.resolve(attachment, this.snapshot, access.batch.revisions)
  }

  get context() {
    const { mode, presetId, name, revision } = this.start.report
    return { mode, presetId, name, revision, total: this.start.targets.length }
  }
  get activeId() {
    return this.accepted && !this.finished ? this.start.report.id : undefined
  }
  get current() {
    return this.photo
  }

  async accept(access: AgentPresetAccess) {
    if (this.accepted || this.stopped || this.busy)
      throw new Error('This batch is no longer pending.')
    this.busy = true
    try {
      await access.consume(this.attachment.attachmentId)
      if (this.stopped) throw new Error('The batch stopped during submission.')
      this.store.start(this.start)
      this.accepted = true
      if (!this.start.targets.length) this.finish()
    } finally {
      this.busy = false
    }
  }

  private finish() {
    if (!this.accepted || this.finished) return
    this.store.finish(this.start.report.id, this.index < this.start.targets.length)
    this.finished = true
  }
  stop() {
    this.stopped = true
    // An admitted call may still return a durable write receipt.
    if (!this.busy) this.finish()
  }

  private record(outcome: AgentBatchOutcome, message?: string) {
    const photo = this.photo!
    if (photo.changed && outcome !== 'completed') {
      outcome = 'partial'
      message = message ? reviewNeeded + ' ' + message : reviewNeeded
    }
    this.store.update(this.start.report.id, photo.photoId, outcome, message)
    this.photo = undefined
    this.index++
    if (this.index === this.start.targets.length) this.finish()
    return { photoId: photo.photoId, outcome, remaining: this.start.targets.length - this.index }
  }

  conflict() {
    this.record('conflicted', conflict)
    throw new Error(conflict)
  }

  /** Never adopt a revision from a concurrent read or from another photo. */
  confirmed(operation: string, result: unknown) {
    const photo = this.photo
    if (!photo || !result || typeof result !== 'object') return
    const receipt = result as {
      photoId?: string
      revision?: number
      outcome?: string
      message?: string
    }
    if (receipt.photoId !== photo.photoId) return
    if (
      operation === applyBaseTool &&
      receipt.outcome !== 'applied' &&
      receipt.outcome !== 'unchanged'
    ) {
      this.record(
        receipt.outcome === 'conflict'
          ? 'conflicted'
          : receipt.outcome === 'unavailable'
            ? 'skipped'
            : 'failed',
        receipt.message ||
          'The linked settings could not be applied. Check the photo and linked groups.',
      )
      return
    }
    if (typeof receipt.revision !== 'number' || receipt.revision === photo.revision) return
    if (!isPresetWrite(operation)) this.conflict()
    photo.revision = receipt.revision
    photo.changed = true
    this.store.update(this.start.report.id, photo.photoId, 'partial', reviewNeeded)
  }

  private async checkRevision(firstCheck = false) {
    const photo = this.photo!
    let revision: number
    try {
      revision = await this.revision(photo.photoId)
    } catch (error) {
      if (firstCheck)
        this.record('skipped', 'Reopen the original photo before retrying. ' + String(error))
      else
        this.record(
          'interrupted',
          'Could not confirm the latest edit. Check photo history before retrying. ' +
            String(error),
        )
      throw error
    }
    if (this.stopped) throw new Error('This batch stopped.')
    if (revision !== photo.revision) this.conflict()
  }

  private async next() {
    const firstCheck = !this.photo
    if (!this.photo && !this.finished) {
      const target = this.start.targets[this.index]
      this.photo = {
        ...target,
        changed: false,
        use: AgentPresetRun.forBatch(this.snapshot, target),
      }
      this.store.update(this.start.report.id, target.photoId, 'working')
    }
    if (!this.photo) return { target: null }
    await this.checkRevision(firstCheck)
    const { photoId, revision } = this.photo
    return {
      target: { photoId, revision },
      ...(this.start.instructions && { instructions: this.start.instructions }),
    }
  }

  private async complete(args: Record<string, unknown>) {
    const photo = this.photo!
    if (args.expectedRevision !== photo.revision)
      throw new Error('Review the latest confirmed revision before finishing this photo.')
    await this.checkRevision()
    if (args.outcome === 'reviewed') {
      if (!photo.use.reviewed(photo.revision))
        throw new Error(
          'Inspect the preset, capabilities, confirmed edits and latest whole-photo preview before marking this photo reviewed.',
        )
      return this.record(
        photo.changed ? 'completed' : 'unchanged',
        args.message as string | undefined,
      )
    }
    if (args.outcome !== 'failed' && args.outcome !== 'skipped')
      throw new Error('Invalid photo outcome.')
    return this.record(
      args.outcome,
      (args.message as string) || 'Check this photo in the Editor before retrying.',
    )
  }

  async run<T>(
    operation: string,
    args: Record<string, unknown>,
    execute: () => Promise<T>,
  ): Promise<T> {
    if (!this.accepted || this.stopped) throw new Error('This Agent Preset batch is not active.')
    if (this.busy) throw new Error('Wait for the current batch operation to finish.')
    this.busy = true
    try {
      if (operation === nextPhotoTool) return (await this.next()) as T
      if (!contextTools.has(operation) && (!this.photo || this.photo.photoId !== args.photoId))
        throw new Error('Use only the current photo returned by irodori_next_agent_preset_photo.')
      if (operation === finishPhotoTool) return (await this.complete(args)) as T
      return await execute()
    } finally {
      this.busy = false
      if (this.stopped) this.finish()
    }
  }
}
