import type { AgentPhotoTarget, AgentPresetUseAttachment } from '../../shared/agent'
import {
  isAgentPresetSource,
  type LocalAgentPreset,
  type AgentPresetImage,
} from '../../shared/agent-presets'
import type { InspectionOptions, InspectionResult } from '../../shared/inspection'
import {
  exactPresetFields,
  presetGroupKeys,
  presetName,
  presetNameKey,
  type EditingPreset,
  validatePresetId,
} from '../../shared/presets'
import type { AgentPresetSelector } from '../agent-preset-store'
import type { AgentBatchAccess } from './preset-batch'

interface Snapshot {
  preset: LocalAgentPreset
  reference?: AgentPresetImage
  settingsPreset?: EditingPreset
}
export const applyBaseTool = 'irodori_apply_agent_preset_base'
export function isPresetWrite(operation: string) {
  return (
    operation === applyBaseTool ||
    operation === 'irodori_update_edits' ||
    operation === 'irodori_mutate_masks' ||
    operation === 'irodori_accept_object_selection'
  )
}

function isOverview(options: InspectionOptions | undefined, result: Partial<InspectionResult>) {
  if (options?.region || options?.hdrView || options?.comparison === 'before') return false
  if (options?.resolutionPercent === undefined) return true
  // An explicit scale must show at least as much detail as the default whole-photo preview.
  const after = result.members?.find((image) => image.label === 'after')
  return (
    !!after &&
    Math.max(after.width, after.height) >=
      Math.min(1024, Math.max(after.nativeGrid.width, after.nativeGrid.height))
  )
}

export interface AgentPresetAccess {
  batch?: AgentBatchAccess
  revision(): number
  read(selector: AgentPresetSelector): Snapshot
  consume(attachmentId: string): Promise<void>
}

export const contextTools = new Set([
  'irodori_get_editor_context',
  'irodori_get_editing_guidance',
  'irodori_get_edit_capabilities',
])
const photoReads = new Set([
  'irodori_get_edits',
  'irodori_get_edit_history',
  'irodori_get_photo_preview',
  'irodori_get_preview_context',
  'irodori_get_photo_presentation_context',
  'irodori_get_crop_context',
  'irodori_get_mask_context',
  'irodori_get_mask_preview',
  'irodori_sample_mask_range',
  'irodori_get_object_selection_context',
  'irodori_get_photo_statistics',
  'irodori_get_photo_diagnostics',
  'irodori_get_photo_pixel',
  'irodori_propose_white_balance',
  'irodori_sample_curve_tone',
])
const editTools = new Set([
  'irodori_update_edits',
  'irodori_mutate_masks',
  'irodori_create_object_selection',
  'irodori_accept_object_selection',
  'irodori_cancel_object_selection',
])
const lookups = new Set([
  'irodori_list_agent_presets',
  'irodori_get_agent_preset',
  'irodori_list_presets',
  'irodori_get_preset',
])

/** A name can narrow a fresh prompt, never a turn that has already started another operation. */
export function permitsLaterPresetUse(operation: string, photoId: unknown, active: string | null) {
  return (
    contextTools.has(operation) ||
    lookups.has(operation) ||
    (photoReads.has(operation) && photoId === active)
  )
}

/** The saved text is data. Authority comes only from the frozen Editor target and this allowlist. */
export class AgentPresetRun {
  private loaded = false
  private capabilities = false
  private edits?: number
  private overview?: number
  private started = false
  private accepting = false
  private base?: { revision: number; work: Promise<unknown> }
  private baseConfirmed = false

  private constructor(
    private readonly snapshot: Snapshot,
    private readonly target: AgentPhotoTarget,
    private attachmentId?: string,
  ) {
    if (snapshot.settingsPreset && isAgentPresetSource(snapshot.preset, target.photoId))
      throw new Error(
        'Choose a different destination to protect the original Agent Preset source photo.',
      )
  }

  static attached(
    access: AgentPresetAccess,
    attachment: AgentPresetUseAttachment,
    target: AgentPhotoTarget,
  ) {
    if (
      !exactPresetFields(attachment, [
        'attachmentId',
        'photoId',
        'presetId',
        'expectedPresetRevision',
      ]) ||
      attachment.photoId !== target.photoId
    )
      throw new Error('The attached Agent Preset belongs to a different photo. Attach it again.')
    validatePresetId(attachment.attachmentId)
    const { presetId, expectedPresetRevision } = attachment
    return new AgentPresetRun(
      access.read({ presetId, expectedPresetRevision }),
      target,
      attachment.attachmentId,
    )
  }

  static forBatch(snapshot: Snapshot, target: AgentPhotoTarget) {
    return new AgentPresetRun(snapshot, target)
  }

  reviewed(revision: number) {
    return (
      this.loaded &&
      this.capabilities &&
      this.overview === revision &&
      (this.started || this.edits === revision) &&
      (!this.snapshot.settingsPreset || this.baseConfirmed)
    )
  }

  static named(
    access: AgentPresetAccess,
    name: unknown,
    expectedStoreRevision: number,
    target: AgentPhotoTarget,
  ) {
    return new AgentPresetRun(
      access.read({ name: presetName(name), expectedStoreRevision }),
      target,
    )
  }

  async accept(access: AgentPresetAccess) {
    if (!this.attachmentId || this.accepting) throw new Error('No pending Agent Preset attachment.')
    this.accepting = true
    try {
      await access.consume(this.attachmentId)
      this.attachmentId = undefined
    } finally {
      this.accepting = false
    }
  }

  get context() {
    const { id: presetId, name, revision, reference, settingsPreset } = this.snapshot.preset
    return {
      presetId,
      name,
      revision,
      hasReference: !!reference,
      ...(settingsPreset && { settingsPreset }),
    }
  }

  read() {
    return structuredClone({ ...this.snapshot, target: this.target })
  }

  manualChange() {
    this.started = false
    this.edits = undefined
    this.overview = undefined
  }

  /** An interrupted response may hide a committed edit. Repeat the receipt, never the job. */
  applyBase<T>(revision: number, execute: () => Promise<T>): Promise<T> {
    if (!this.base) this.base = { revision, work: execute() }
    if (this.base.revision !== revision)
      throw new Error(
        'The Settings preset was already requested. Inspect its result before continuing.',
      )
    return this.base.work as Promise<T>
  }

  authorize(operation: string, args: Record<string, unknown>) {
    if (this.attachmentId) throw new Error('The Agent Preset attachment has not been accepted.')
    if (contextTools.has(operation)) return
    if (
      operation !== 'irodori_use_agent_preset' &&
      operation !== applyBaseTool &&
      !photoReads.has(operation) &&
      !editTools.has(operation)
    )
      throw new Error('This tool is unavailable during a single-photo Agent Preset request.')
    if (args.photoId !== this.target.photoId)
      throw new Error('The photograph is outside this Agent Preset request.')
    if (
      operation === 'irodori_use_agent_preset' &&
      args.name !== undefined &&
      presetNameKey(presetName(args.name)) !== presetNameKey(this.snapshot.preset.name)
    )
      throw new Error('This prompt already has a different Agent Preset. Submit a new request.')
    const linked = this.snapshot.settingsPreset
    if (operation === applyBaseTool) {
      if (!linked) throw new Error('This Agent Preset has no linked Settings preset.')
      if (this.base) return 'replay'
    }
    if (linked && editTools.has(operation)) {
      if (!this.baseConfirmed)
        throw new Error(
          'Apply the linked Settings preset first. Skip this photo if the base did not succeed.',
        )
      if (operation === 'irodori_update_edits' && args.refineLinkedSettings !== true) {
        const keys = new Set<string>(
          linked.definition.groups.flatMap((group) => [...presetGroupKeys[group]]),
        )
        if (Object.keys(args.patch ?? {}).some((key) => keys.has(key)))
          throw new Error(
            'Preserve linked Settings preset controls unless the user explicitly requests refinement.',
          )
      }
    }
  }

  requireInspection(operation: string, revision: number) {
    if (
      (editTools.has(operation) || operation === applyBaseTool) &&
      (!this.loaded ||
        !this.capabilities ||
        (!this.started && (this.edits !== revision || this.overview !== revision)))
    )
      throw new Error(
        'Read the Agent Preset, edit capabilities, confirmed edits and current whole-photo preview before editing.',
      )
  }

  confirmed(operation: string, args: Record<string, unknown>, result: unknown) {
    if (operation === 'irodori_use_agent_preset') this.loaded = true
    if (operation === 'irodori_get_edit_capabilities') this.capabilities = true
    const state = result as { photoId?: string; revision?: number } | undefined
    if (state?.photoId !== this.target.photoId || typeof state.revision !== 'number') return
    if (operation === applyBaseTool) {
      const { outcome } = result as { outcome: string }
      this.baseConfirmed = outcome === 'applied' || outcome === 'unchanged'
      this.manualChange()
    }
    if (operation === 'irodori_get_edits') this.edits = state.revision
    if (operation === 'irodori_get_photo_preview') {
      const options = args.inspection as InspectionOptions | undefined
      if (isOverview(options, state)) this.overview = state.revision
    }
    if (editTools.has(operation) && state.revision !== args.expectedRevision) this.started = true
  }
}
