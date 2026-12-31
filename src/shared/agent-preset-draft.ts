import type { AgentPresetImage, AgentPresetSource } from './agent-presets'
import type { PresetRevisionRequest } from './presets'

interface ReferenceOptions {
  includeReference: boolean
  includeSettings: boolean
}

/** The renderer can approve a rendition, but cannot supply its bytes or settings. */
export interface AgentPresetCapture extends AgentPresetSource, ReferenceOptions {
  sha256: string
}

export interface AgentPresetDraft extends ReferenceOptions {
  name: string
  instructions: string
  settingsPreset?: PresetRevisionRequest
  image: AgentPresetImage
}

export interface AgentPresetDraftRequest extends AgentPresetSource, Partial<ReferenceOptions> {
  name: string
  instructions: string
  settingsPreset?: PresetRevisionRequest
  save?: boolean
}
