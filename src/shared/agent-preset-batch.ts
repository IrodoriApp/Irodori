import type { AgentPhotoTarget } from './agent'
import type { LocalAgentPreset, AgentPresetImage } from './agent-presets'
import type { EditingPreset, PresetRevisionRequest } from './presets'

export type AgentBatchMode = 'sample' | 'selection'
export const AGENT_BATCH_SAMPLE_LIMIT = 10

export interface AgentBatchPreparation extends PresetRevisionRequest {
  photoIds: string[]
  previousBatchId?: string
}

export interface AgentBatchSnapshot {
  preset: LocalAgentPreset
  reference?: AgentPresetImage
  settingsPreset?: EditingPreset
}

export interface AgentBatchPhoto extends AgentPhotoTarget {
  filename: string
  thumbnailUrl?: string
  unavailable?: string
  completed?: boolean
}

export interface AgentBatchPlan {
  id: string
  preset: LocalAgentPreset
  reference?: AgentPresetImage
  photos: AgentBatchPhoto[]
}

export interface AgentBatchAttachment extends PresetRevisionRequest {
  attachmentId: string
  planId: string
  mode: AgentBatchMode
  photoIds: string[]
  instructions?: string
}

export type AgentBatchOutcome =
  | 'waiting'
  | 'working'
  | 'completed'
  | 'unchanged'
  | 'skipped'
  | 'conflicted'
  | 'partial'
  | 'failed'
  | 'interrupted'
  | 'excluded'
  | 'remaining'

export interface AgentBatchResult {
  photoId: string
  filename: string
  outcome: AgentBatchOutcome
  message?: string
}

export interface AgentBatchReport {
  id: string
  presetId: string
  name: string
  revision: number
  mode: AgentBatchMode
  status: 'running' | 'finished' | 'interrupted'
  /** Current run only. The rest of the report includes previous trial results. */
  progress?: { completed: number; total: number }
  photos: AgentBatchResult[]
}

export interface AgentBatchStart {
  report: AgentBatchReport
  targets: AgentPhotoTarget[]
  instructions?: string
}
