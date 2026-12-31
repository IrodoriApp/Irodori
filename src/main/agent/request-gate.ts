import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { COLLECTION_CHUNK_SIZE } from '../../shared/contracts'
import type {
  AgentNavigation,
  AgentPhotoTarget,
  EditorContext,
  EditorContextSnapshot,
} from '../../shared/agent'
import { retouchUuid } from '../../shared/retouch'
import { agentRetouchTools, agentTools } from './policy'
import { presetName } from '../../shared/presets'
import { AgentPresetBatch, prepareBatchTool, nextPhotoTool, finishPhotoTool } from './preset-batch'
import {
  AgentPresetRun,
  applyBaseTool,
  isPresetWrite,
  permitsLaterPresetUse,
  type AgentPresetAccess,
} from './preset-use'

type RetouchTool = (typeof agentRetouchTools)[number]
const retouchTools: ReadonlySet<string> = new Set(agentRetouchTools)
const isRetouchTool = (operation: string): operation is RetouchTool => retouchTools.has(operation)

interface AgentRetouchDraft {
  id: string
  revision: number
  ready: boolean
  reviewedFullContext: boolean
  reviewToken?: string
}

function verifiedRetouchReview(value: unknown, ...checks: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const review = value as Record<string, unknown>
  return (
    checks.every((check) => review[check] === true) &&
    typeof review.observation === 'string' &&
    review.observation.trim().length > 0 &&
    review.observation.length <= 1000
  )
}

interface Revision {
  revision: number
  conflicted: boolean
  refreshed: boolean
}
interface FolderSnapshot {
  name: string
  photos: (AgentPhotoTarget & { filename: string })[]
}
interface FolderAccess {
  snapshot: (id: string) => FolderSnapshot
  navigate: (target: AgentNavigation, signal: AbortSignal) => Promise<void>
}
interface FrozenRequest {
  context: EditorContextSnapshot
  requestId: string
  targets: Map<string, Revision>
  folder?: FolderSnapshot & { id: string; cursor: number | null; navigating: boolean }
  paused: boolean
  preparations: Map<string, 'export' | 'paste' | 'preset'>
  selectionProposals: Set<string>
  comparisons: Map<string, string>
  presetUse?: AgentPresetRun
  batch?: AgentPresetBatch
  presetStoreRevision?: number
  preset: { inspection?: { revision: number; sha256: string }; busy: boolean; submitted: boolean }
  retouch?: AgentRetouchDraft
  retouchWorking: boolean
  retouchAttempted: boolean
}

function requirePresetSource(context: EditorContextSnapshot, photoId: unknown) {
  if (
    context.workspace !== 'editor' ||
    typeof photoId !== 'string' ||
    context.activePhotoId !== photoId ||
    context.activePhotoNotWritable ||
    context.transient.crop ||
    context.transient.retouch ||
    context.transient.presetBlocked
  )
    throw new Error('Finish pending work on the active Editor photo and submit a fresh request.')
}

// Carry provenance through asynchronous commits (including paste and preset jobs), not
// through a global "agent busy" flag that would also capture concurrent manual edits.
const executingTurn = new AsyncLocalStorage<AbortSignal>()
export const isLiveAgentCall = () => executingTurn.getStore()?.aborted === false

/** Transport-side ownership is independent of model instructions and hook tool denial. */
export class AgentRequestGate {
  private current?: FrozenRequest
  private beginning: Promise<unknown> = Promise.resolve()
  private interruptions = 0
  private starting = 0
  private pending = new Set<Promise<unknown>>()
  private tasks = new Set<string>()
  private controller = new AbortController()
  get signal() {
    return this.controller.signal
  }
  get active() {
    return this.starting > 0 || !!this.current || this.pending.size > 0
  }
  get activeBatchId() {
    return this.current?.batch?.activeId
  }
  private accepting = true
  private turn?: { sessionId: string; turnId: string }
  constructor(
    private capture: (purpose: 'submit' | 'managed-preset') => Promise<EditorContextSnapshot>,
    private revision: (id: string) => Promise<number>,
    readonly development: boolean,
    private conversation: (id: string) => Promise<void> = async () => {},
    private folderAccess?: FolderAccess,
    private presetAccess?: AgentPresetAccess,
  ) {}

  begin(sessionId: unknown, turnId: unknown): Promise<EditorContext> {
    this.starting++
    const interruptions = this.interruptions
    const work = this.beginning
      .then(() => this.beginNow(sessionId, turnId, interruptions))
      .finally(() => {
        this.starting--
      })
    this.beginning = work.catch(() => {})
    return work
  }
  private async beginNow(sessionId: unknown, turnId: unknown, interruptions: number) {
    if (
      !this.accepting ||
      interruptions !== this.interruptions ||
      typeof sessionId !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(sessionId) ||
      typeof turnId !== 'string' ||
      turnId.length > 200
    )
      throw new Error('Invalid or stopped agent request.')
    this.clearTurn()
    await this.drain()
    if (!this.accepting || interruptions !== this.interruptions)
      throw new Error('The conversation stopped.')
    this.controller = new AbortController()
    const signal = this.signal
    const context = structuredClone(await this.capture('submit'))
    if (!this.accepting || signal.aborted) throw new Error('The conversation stopped.')
    if (context.transient.crop)
      throw new Error('Apply or cancel the crop, then submit the request again.')
    const attachment = context.agentPresetUse
    let batch: AgentPresetBatch | undefined
    if (context.agentPresetBatch) {
      if (
        !this.presetAccess ||
        attachment ||
        context.agentPresetDraft ||
        context.workspace !== 'editor' ||
        context.transient.retouch ||
        context.transient.presetBlocked
      )
        throw new Error('Finish pending work and attach just one Agent Preset batch in Editor.')
      batch = new AgentPresetBatch(context.agentPresetBatch, this.presetAccess, this.revision)
      // The reviewed plan replaces the ordinary folder, selection and active-photo authority.
      context.folderId = undefined
      context.inspection = undefined
      context.activePhotoId = null
      context.selectedIds = batch.start.targets.map((t) => t.photoId)
    }
    if (attachment && context.agentPresetDraft)
      throw new Error('Choose either a preset draft or a preset to use.')
    const ids = new Set([
      ...(attachment ? [] : context.selectedIds),
      ...(context.activePhotoId ? [context.activePhotoId] : []),
    ])
    const targets = new Map<string, Revision>()
    for (const { photoId, revision } of batch?.start.targets ?? [])
      targets.set(photoId, { revision, conflicted: false, refreshed: false })
    let folder: FrozenRequest['folder']
    if (!attachment && context.folderId !== undefined && this.folderAccess) {
      if (!/^[a-f0-9]{64}$/.test(context.folderId)) throw new Error('Invalid editor folder.')
      const snapshot = this.folderAccess.snapshot(context.folderId)
      const index = snapshot.photos.findIndex((photo) => photo.photoId === context.activePhotoId)
      folder = {
        ...snapshot,
        id: context.folderId,
        cursor: index < 0 ? null : index,
        navigating: false,
      }
      for (const { photoId, revision } of snapshot.photos)
        targets.set(photoId, { revision, conflicted: false, refreshed: false })
    }
    for (const id of ids) {
      if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid editor context photograph.')
      if (targets.has(id)) continue
      targets.set(id, { revision: await this.revision(id), conflicted: false, refreshed: false })
    }
    if (context.agentPresetDraft) {
      const { photoId, expectedRevision } = context.agentPresetDraft
      requirePresetSource(context, photoId)
      if (targets.get(photoId)?.revision !== expectedRevision)
        throw new Error('The photo changed. Request a fresh Agent Preset draft.')
    }
    let presetUse: AgentPresetRun | undefined
    if (attachment) {
      requirePresetSource(context, attachment.photoId)
      if (!this.presetAccess) throw new Error('Agent Presets are unavailable.')
      presetUse = AgentPresetRun.attached(this.presetAccess, attachment, {
        photoId: attachment.photoId,
        revision: targets.get(attachment.photoId)!.revision,
      })
    }
    const presetStoreRevision =
      !attachment &&
      !context.agentPresetDraft &&
      context.workspace === 'editor' &&
      context.activePhotoId
        ? this.presetAccess?.revision()
        : undefined
    if (!this.accepting) throw new Error('The conversation stopped.')
    await this.conversation(sessionId)
    if (!this.accepting || signal.aborted) throw new Error('The conversation stopped.')
    this.turn = { sessionId, turnId }
    this.current = {
      context,
      requestId: randomUUID(),
      targets,
      folder,
      paused: false,
      preparations: new Map(),
      selectionProposals: new Set(),
      comparisons: new Map(),
      presetUse,
      batch,
      presetStoreRevision,
      preset: { busy: false, submitted: false },
      retouchWorking: false,
      retouchAttempted: false,
    }
    if (presetUse) this.restrictToActive(this.current)
    return this.context()
  }

  private restrictToActive(request: FrozenRequest) {
    const id = request.context.activePhotoId!
    request.targets = new Map([[id, request.targets.get(id)!]])
    request.context.selectedIds = [id]
    request.folder = undefined
    request.context.inspection = undefined
    request.presetStoreRevision = undefined
  }

  /** Only the submission hook can acknowledge its own accepted attachment. */
  async acceptPresetAttachment(sessionId: unknown, turnId: unknown, requestId: unknown) {
    const current = this.current
    if (
      (!current?.presetUse && !current?.batch) ||
      !this.presetAccess ||
      current.requestId !== requestId ||
      sessionId !== this.turn?.sessionId ||
      turnId !== this.turn?.turnId
    )
      throw new Error('This Agent Preset attachment is stale.')
    await (current.batch ?? current.presetUse!).accept(this.presetAccess)
    if (current !== this.current) throw new Error('The request ended during submission.')
  }

  agentPresetUse() {
    const use = this.current?.batch?.current?.use ?? this.current?.presetUse
    if (!use) throw new Error('No Agent Preset was chosen for this request.')
    return use.read()
  }

  context(offset = 0): EditorContext {
    const value = this.current
    if (!value || !this.accepting)
      throw new Error('No trusted prompt context. Review /hooks and submit again.')
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > value.context.selectedIds.length)
      throw new Error('Invalid selection offset.')
    const target = (photoId: string) => ({
      photoId,
      revision: value.targets.get(photoId)!.revision,
    })
    const next = offset + COLLECTION_CHUNK_SIZE
    return {
      requestId: value.requestId,
      workspace: value.context.workspace,
      ...(value.folder && {
        folder: {
          name: value.folder.name,
          total: value.folder.photos.length,
          cursor: value.folder.cursor,
        },
      }),
      active: value.context.activePhotoId ? target(value.context.activePhotoId) : null,
      ...(value.presetUse && { agentPresetUse: value.presetUse.context }),
      ...(value.batch && { agentPresetBatch: value.batch.context }),
      ...(value.context.agentPresetDraft && {
        agentPresetDraft: { ...value.context.agentPresetDraft },
      }),
      selection: value.context.selectedIds.slice(offset, next).map(target),
      selectionTotal: value.context.selectedIds.length,
      offset,
      nextOffset: next < value.context.selectedIds.length ? next : null,
      transient: { ...value.context.transient },
      ...(value.context.inspection
        ? { inspection: structuredClone(value.context.inspection) }
        : {}),
      development: this.development,
    }
  }

  private currentFolder() {
    const request = this.current
    const folder = request?.folder
    if (!request || !folder || !this.folderAccess)
      throw new Error('Choose a specific photo folder instead of All Photos and submit again.')
    const photoAt = (index: number) => {
      const { photoId, filename } = folder.photos[index]
      return { index, photoId, filename, revision: request.targets.get(photoId)!.revision }
    }
    return { request, folder, photoAt, access: this.folderAccess }
  }

  listFolderPhotos(offset = 0) {
    const { folder, photoAt } = this.currentFolder()
    const total = folder.photos.length
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > total)
      throw new Error('Invalid folder offset.')
    const end = Math.min(total, offset + COLLECTION_CHUNK_SIZE)
    return {
      name: folder.name,
      total,
      cursor: folder.cursor,
      offset,
      nextOffset: end < total ? end : null,
      photos: Array.from({ length: end - offset }, (_, i) => photoAt(offset + i)),
    }
  }

  async navigateFolder(steps: unknown) {
    const { request, folder, photoAt, access } = this.currentFolder()
    if (typeof steps !== 'number' || !Number.isSafeInteger(steps) || steps === 0)
      throw new Error('Use a nonzero signed number of photos, e.g. 1 or -3.')
    if (folder.navigating) throw new Error('Wait for the current photo navigation to finish.')
    const start = folder.cursor ?? (steps > 0 ? -1 : folder.photos.length)
    const index = start + steps
    if (index < 0 || index >= folder.photos.length)
      throw new Error('That move goes beyond the frozen folder. The position has not changed.')
    folder.navigating = true
    try {
      await access.navigate(
        {
          folderId: folder.id,
          photoId: folder.photos[index].photoId,
          workspace: request.context.workspace,
        },
        this.signal,
      )
      if (this.current !== request) throw new Error('The request ended during navigation.')
      folder.cursor = index
      return photoAt(index)
    } finally {
      folder.navigating = false
    }
  }

  async run<T>(
    operation: string,
    args: Record<string, unknown>,
    execute: () => Promise<T>,
  ): Promise<T> {
    const work = executingTurn.run(this.signal, () => this.perform(operation, args, execute))
    this.pending.add(work)
    try {
      return await work
    } finally {
      this.pending.delete(work)
    }
  }
  private async perform<T>(
    operation: string,
    args: Record<string, unknown>,
    execute: () => Promise<T>,
  ): Promise<T> {
    const request = this.current
    const comparisonCleanup = operation === 'irodori_dispose_edit_comparison'
    if (
      !this.accepting ||
      !request ||
      (request.paused && !comparisonCleanup) ||
      args.requestId !== request.requestId
    )
      throw new Error(
        'This request is stale or paused. Submit a new request; navigation cannot retarget a turn.',
      )
    if (!(agentTools as readonly string[]).includes(operation))
      throw new Error('This tool is unavailable in the photo console.')
    if (request.batch)
      return request.batch.run(operation, args, () =>
        this.performTool(request, operation, args, execute),
      )
    if (operation === nextPhotoTool || operation === finishPhotoTool)
      throw new Error('Attach a reviewed Agent Preset batch first.')
    if (operation === prepareBatchTool) {
      const { selectedIds, workspace, transient } = request.context
      const revision = request.presetStoreRevision
      const access = this.presetAccess
      // Asking for a selection review never grants authority to edit the selection directly.
      if (
        !access?.batch ||
        revision === undefined ||
        request.presetUse ||
        workspace !== 'editor' ||
        transient.presetBlocked ||
        transient.retouch ||
        !selectedIds.length
      )
        throw new Error('Select photos in Editor and request a batch review in a new prompt.')
      request.paused = true
      const { preset } = access.read({
        name: presetName(args.name),
        expectedStoreRevision: revision,
      })
      const mode = args.mode
      if (mode !== 'sample' && mode !== 'selection')
        throw new Error('Choose a sample or the whole selection.')
      await access.batch.prepare(
        { presetId: preset.id, expectedPresetRevision: preset.revision, photoIds: selectedIds },
        mode,
        this.signal,
      )
      return { status: 'review', mode, selectionTotal: selectedIds.length } as T
    }
    return this.performTool(request, operation, args, execute)
  }
  private async performTool<T>(
    request: FrozenRequest,
    operation: string,
    args: Record<string, unknown>,
    execute: () => Promise<T>,
  ): Promise<T> {
    const comparisonCleanup = operation === 'irodori_dispose_edit_comparison'
    const active = request.context.activePhotoId
    if (!request.batch && !request.presetUse && operation === 'irodori_use_agent_preset') {
      requirePresetSource(request.context, args.photoId)
      if (!this.presetAccess || request.presetStoreRevision === undefined || !active)
        throw new Error('Start a new Agent Preset request on the current photo.')
      const revision = request.targets.get(active)!.revision
      if (revision !== args.expectedRevision)
        throw new Error('Agent Preset target revision conflict.')
      try {
        request.presetUse = AgentPresetRun.named(
          this.presetAccess,
          args.name,
          request.presetStoreRevision,
          { photoId: active, revision },
        )
      } catch (error) {
        // A missing or replaced look must not fall through to ordinary photo tools.
        request.paused = true
        throw error
      }
      this.restrictToActive(request)
    } else if (!permitsLaterPresetUse(operation, args.photoId, active)) {
      // Decide before awaiting any tool, including concurrent writes on other photos.
      request.presetStoreRevision = undefined
    }
    const presetUse = request.batch?.current?.use ?? request.presetUse
    if (operation === applyBaseTool && !presetUse)
      throw new Error('Start an Agent Preset request with a linked Settings preset first.')
    if (presetUse?.authorize(operation, args) === 'replay')
      return presetUse.applyBase(args.expectedRevision as number, execute)
    if (
      operation === 'irodori_inspect_agent_preset_source' ||
      operation === 'irodori_draft_agent_preset'
    )
      return this.performPreset(request, args, operation === 'irodori_draft_agent_preset', execute)
    const presetSource = (
      args.presetRequest as
        { source?: { photoId?: unknown; referencePhotoId?: unknown } } | undefined
    )?.source
    const ids = [
      args.photoId,
      presetSource?.photoId,
      presetSource?.referencePhotoId,
      ...(Array.isArray(args.ids) ? args.ids : []),
      ...((args.pasteRequest as { photoIds?: unknown[] } | undefined)?.photoIds ?? []),
      ...((args.presetApplication as { photoIds?: unknown[] } | undefined)?.photoIds ?? []),
    ].filter((x) => x !== undefined)
    for (const id of ids) {
      if (typeof id !== 'string' || !request.targets.has(id))
        throw new Error("The photograph is outside this request's frozen targets.")
      if (comparisonCleanup) continue
      const known = request.targets.get(id)!
      const actual = await this.revision(id)
      if (actual !== known.revision) {
        if (request.batch) request.batch.conflict()
        if (known.refreshed) {
          request.paused = true
          throw new Error(
            'Edits changed again. Paused to preserve newer manual work; submit a new request.',
          )
        }
        request.presetUse?.manualChange()
        known.conflicted = true
        if (operation !== 'irodori_get_edits')
          throw new Error('Revision conflict. Refresh confirmed edits and retry once.')
        known.revision = actual
        known.refreshed = true
      }
      if (args.expectedRevision !== undefined && args.expectedRevision !== known.revision)
        throw new Error('Revision conflict. Read the confirmed revision before retrying.')
    }
    const preparationId =
      args.preparationId ??
      (args.exportRequest as { preparationId?: string } | undefined)?.preparationId
    if (preparationId !== undefined && !request.preparations.has(String(preparationId)))
      throw new Error('This preparation does not belong to the current request.')
    if (preparationId !== undefined) {
      const kind = operation.includes('preset')
        ? 'preset'
        : operation.includes('paste')
          ? 'paste'
          : 'export'
      if (request.preparations.get(String(preparationId)) !== kind)
        throw new Error('This preparation belongs to a different operation.')
    }
    if (args.taskId !== undefined && !this.tasks.has(String(args.taskId)))
      throw new Error('This task does not belong to this conversation.')
    if (
      (args.comparisonId !== undefined || comparisonCleanup) &&
      request.comparisons.get(String(args.comparisonId)) !== args.photoId
    )
      throw new Error('This comparison does not belong to this request and photograph.')
    if (!this.accepting || this.current !== request)
      throw new Error('The request stopped before execution.')
    if (
      operation === 'irodori_accept_object_selection' &&
      !request.selectionProposals.has(String(args.proposalId))
    )
      throw new Error('This selection proposal does not belong to the current request.')
    // A concurrent refresh can invalidate the inspection during the revision checks above.
    presetUse?.requireInspection(
      operation,
      request.batch?.current?.revision ?? request.targets.get(active!)!.revision,
    )
    const result =
      operation === applyBaseTool
        ? await presetUse!.applyBase(args.expectedRevision as number, execute)
        : isRetouchTool(operation)
          ? await this.performRetouch(request, operation, args, execute)
          : await execute()
    request.batch?.confirmed(operation, result)
    presetUse?.confirmed(operation, args, result)
    if (result && typeof result === 'object') {
      const value = result as { id?: string; taskId?: string; photoId?: string; revision?: number }
      if (
        value.id &&
        [
          'irodori_prepare_export',
          'irodori_prepare_paste_edits',
          'irodori_prepare_preset_application',
        ].includes(operation)
      )
        request.preparations.set(
          value.id,
          operation === 'irodori_prepare_export'
            ? 'export'
            : operation === 'irodori_prepare_paste_edits'
              ? 'paste'
              : 'preset',
        )
      if (operation === 'irodori_create_object_selection' && value.id)
        request.selectionProposals.add(value.id)
      if (operation === 'irodori_prepare_edit_comparison' && value.id && value.photoId)
        request.comparisons.set(value.id, value.photoId)
      if (operation === 'irodori_dispose_edit_comparison')
        request.comparisons.delete(String(args.comparisonId))
      if (operation === 'irodori_accept_object_selection')
        request.selectionProposals.delete(String(args.proposalId))
      if (value.taskId) this.tasks.add(value.taskId)
      const checkpointMetadata = [
        'irodori_get_edit_checkpoint',
        'irodori_create_edit_checkpoint',
        'irodori_rename_edit_checkpoint',
      ].includes(operation)
      if (
        !checkpointMetadata &&
        // A read racing a manual edit cannot advance a preset's inspected revision.
        // The next revision check must go through the normal conflict and refresh path.
        (!request.presetUse || isPresetWrite(operation)) &&
        value.photoId &&
        typeof value.revision === 'number' &&
        request.targets.has(value.photoId) &&
        value.revision >= request.targets.get(value.photoId)!.revision
      )
        request.targets.get(value.photoId)!.revision = value.revision
    }
    return result
  }

  get inspectedPresetHash() {
    const inspection = this.current?.preset.inspection
    if (!inspection) throw new Error('Inspect the current photo for this draft first.')
    return inspection.sha256
  }

  /** Recheck after rendering too. The user can navigate or finish manual edits while Codex works. */
  async checkPresetSource(requestId: string, photoId: string, expectedRevision: number) {
    const request = this.current
    if (!request || request.requestId !== requestId || request.paused)
      throw new Error('The request stopped before execution.')
    requirePresetSource(await this.capture('managed-preset'), photoId)
    if ((await this.revision(photoId)) !== expectedRevision)
      throw new Error('The photo changed. Request a fresh Agent Preset draft.')
    if (request !== this.current || request.paused)
      throw new Error('The request stopped before execution.')
  }

  private async performPreset<T>(
    request: FrozenRequest,
    args: Record<string, unknown>,
    submit: boolean,
    execute: () => Promise<T>,
  ): Promise<T> {
    const { photoId, expectedRevision } = args
    const { context, preset } = request
    requirePresetSource(context, photoId)
    if (preset.busy || preset.submitted)
      throw new Error('An Agent Preset draft is already in progress or submitted for this request.')
    if (
      typeof photoId !== 'string' ||
      typeof expectedRevision !== 'number' ||
      request.targets.get(photoId)?.revision !== expectedRevision ||
      (context.agentPresetDraft && context.agentPresetDraft.expectedRevision !== expectedRevision)
    )
      throw new Error('The photo changed. Request a fresh Agent Preset draft.')
    if (submit && preset.inspection?.revision !== expectedRevision)
      throw new Error('Inspect the current photo for this draft first.')
    preset.busy = true
    if (!submit) preset.inspection = undefined
    try {
      await this.checkPresetSource(request.requestId, photoId, expectedRevision)
      const result = await execute()
      if (submit) preset.submitted = true
      else {
        await this.checkPresetSource(request.requestId, photoId, expectedRevision)
        const receipt = result as { photoId?: string; expectedRevision?: number; sha256?: string }
        if (
          this.current !== request ||
          receipt?.photoId !== photoId ||
          receipt.expectedRevision !== expectedRevision ||
          !receipt.sha256 ||
          !/^[a-f0-9]{64}$/.test(receipt.sha256)
        )
          throw new Error('The inspection changed. Request a fresh Agent Preset draft.')
        preset.inspection = { revision: expectedRevision, sha256: receipt.sha256 }
      }
      return result
    } finally {
      preset.busy = false
    }
  }

  private async performRetouch<T>(
    request: FrozenRequest,
    operation: RetouchTool,
    args: Record<string, unknown>,
    execute: () => Promise<T>,
  ): Promise<T> {
    if (
      request.context.workspace !== 'editor' ||
      typeof args.photoId !== 'string' ||
      args.photoId !== request.context.activePhotoId ||
      typeof args.expectedRevision !== 'number' ||
      args.expectedRevision !== request.targets.get(args.photoId)?.revision
    )
      throw new Error('Retouch requires the frozen active Editor photograph and revision.')
    if (request.retouchWorking) throw new Error('Wait for the current Retouch operation to finish.')
    const draft = request.retouch
    if (operation === 'irodori_prepare_retouch') {
      if (request.context.transient.retouch)
        throw new Error('Finish or discard the manual Retouch draft and submit a new request.')
      if (request.retouchAttempted)
        throw new Error('This request already used its Retouch generation attempt.')
      for (const value of [args.target, args.protect]) {
        const source = value as { kind?: string; id?: string } | undefined
        if (source?.kind === 'object' && !request.selectionProposals.has(String(source.id)))
          throw new Error('This object selection does not belong to the current request.')
      }
    } else {
      if (!draft || args.retouchId !== draft.id || args.expectedRevision !== draft.revision)
        throw new Error('This Retouch draft does not belong to the current request and revision.')
      if (operation === 'irodori_generate_retouch') {
        if (request.retouchAttempted)
          throw new Error('This request already used its Retouch generation attempt.')
        if (!verifiedRetouchReview(args.selectionReview, 'coversTarget', 'protectsSurroundings'))
          throw new Error('Review the Retouch context and coverage guide before generating.')
        request.retouchAttempted = true
      } else if (operation !== 'irodori_discard_retouch') {
        if (!draft.ready) throw new Error('Generate a Retouch candidate before inspecting it.')
        if (operation === 'irodori_inspect_retouch') draft.reviewToken = undefined
        else if (
          !draft.reviewedFullContext ||
          !draft.reviewToken ||
          args.reviewToken !== draft.reviewToken ||
          !verifiedRetouchReview(
            args.candidateReview,
            'matchesIntent',
            'edgesBlend',
            'protectsSurroundings',
          )
        )
          throw new Error('Verify the full rendered Retouch candidate before applying it.')
      }
    }

    request.retouchWorking = true
    try {
      const result = await execute()
      const receipt = result as { id?: string; phase?: string; reviewToken?: string }
      if (operation === 'irodori_apply_retouch' || operation === 'irodori_discard_retouch') {
        request.retouch = undefined
        return result
      }
      if (!this.accepting || this.current !== request)
        throw new Error('The Retouch request ended before the result was ready.')
      if (operation === 'irodori_prepare_retouch') {
        if (typeof receipt?.id !== 'string' || !retouchUuid.test(receipt.id))
          throw new Error('Retouch did not return a valid draft.')
        request.retouch = {
          id: receipt.id,
          revision: args.expectedRevision,
          ready: false,
          reviewedFullContext: false,
        }
      } else if (draft && operation === 'irodori_generate_retouch') {
        draft.ready = receipt?.phase === 'ready'
      } else if (draft && operation === 'irodori_inspect_retouch') {
        if (typeof receipt?.reviewToken !== 'string' || !retouchUuid.test(receipt.reviewToken))
          throw new Error('Retouch did not return a valid review receipt.')
        draft.reviewedFullContext ||= args.region === undefined
        draft.reviewToken = receipt.reviewToken
      }
      return result
    } finally {
      request.retouchWorking = false
    }
  }

  end(sessionId?: unknown, turnId?: unknown) {
    if (
      sessionId !== undefined &&
      (sessionId !== this.turn?.sessionId || turnId !== this.turn?.turnId)
    )
      return
    // Console Stop also invalidates submissions queued behind an admitted write.
    if (sessionId === undefined) this.interruptions++
    this.clearTurn()
  }
  private clearTurn() {
    this.current?.batch?.stop()
    this.current = undefined
    this.controller.abort()
  }
  stop() {
    this.accepting = false
    this.end()
  }
  async settled() {
    await this.beginning
    await this.drain()
  }
  async drain() {
    await Promise.allSettled([...this.pending])
  }
}
