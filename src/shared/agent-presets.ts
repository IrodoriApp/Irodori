import { AGENT_PRESET_INSTRUCTIONS_LIMIT } from './agent-preset-limits'
import { validatePatch, type EditSettings } from './edits'
import type { EditTransferGroup } from './edit-transfer-controls'
import { validatePresetAppearance, type PresetAppearance } from './preset-appearance'
import {
  exactPresetFields,
  presetGroupKeys,
  presetName,
  validatePresetGroups,
  validatePresetId,
  validatePresetRevision,
  type PresetPage,
  type PresetRevisionRequest,
} from './presets'

export { AGENT_PRESET_INSTRUCTIONS_LIMIT }
export const AGENT_PRESET_STORE_VERSION = 1
export const AGENT_PRESET_VERSION = 1

export interface AgentPresetSource {
  photoId: string
  expectedRevision: number
}

// Keep a read-only record of the global tone and intensity controls. In particular,
// never persist a mask, a crop, an edit history or a path alongside the JPEG.
const referenceKeys = [...presetGroupKeys.light, ...presetGroupKeys.color]
export type AgentPresetSettings = Readonly<Pick<EditSettings, (typeof referenceKeys)[number]>>
export function agentPresetSettings(settings: EditSettings): AgentPresetSettings {
  return Object.fromEntries(referenceKeys.map((key) => [key, settings[key]])) as AgentPresetSettings
}

export interface AgentPresetReference extends AgentPresetSource {
  width: number
  height: number
  sha256: string
  settings?: AgentPresetSettings
}
export interface AgentPresetImage extends AgentPresetReference {
  data: string
}

interface SettingsIdentity {
  presetId: string
  name: string
  revision: number
  groups: EditTransferGroup[]
}

/** Details describe the current Settings preset, or the approved one if it is missing. */
export interface AgentSettingsLink extends SettingsIdentity {
  status: 'current' | 'changed' | 'missing'
  approvedRevision: number
}

export interface AgentPreset {
  kind: 'agent-preset'
  version: typeof AGENT_PRESET_VERSION
  id: string
  name: string
  revision: number
  createdAt: string
  updatedAt: string
  appearance: PresetAppearance
  instructions: string
  source?: AgentPresetSource
  reference?: AgentPresetReference
  settingsPreset?: AgentSettingsLink
}

/** Other local registrations of the captured source. Never part of the saved look or MCP data. */
export interface LocalAgentPreset extends AgentPreset {
  reopenedSourceIds?: string[]
}

export function isAgentPresetSource(preset: LocalAgentPreset, photoId: string) {
  return preset.source?.photoId === photoId || !!preset.reopenedSourceIds?.includes(photoId)
}

/** Only the catalog records what was approved. Resolve live status afresh on each read. */
export type StoredAgentPreset = Omit<AgentPreset, 'settingsPreset'> & {
  sourceLocation?: { folderId: string; photoId: string; sha256: string }
  settingsPreset?: SettingsIdentity & { definitionSha256: string }
}

export type AgentPresetSummary = Omit<
  AgentPreset,
  'kind' | 'version' | 'instructions' | 'source' | 'reference' | 'settingsPreset'
>
export type AgentPresetPage = Omit<PresetPage, 'presets'> & { presets: AgentPresetSummary[] }
export interface CreateAgentPresetRequest {
  name: string
  instructions: string
  appearance?: Partial<PresetAppearance>
  settingsPreset?: PresetRevisionRequest
}
export type UpdateAgentPresetRequest = PresetRevisionRequest &
  Partial<Omit<CreateAgentPresetRequest, 'settingsPreset'>> & {
    settingsPreset?: PresetRevisionRequest | null
  }
export type DuplicateAgentPresetRequest = PresetRevisionRequest & { name: string }

/** Preserve indentation and blank lines while using a consistent textarea representation. */
export function agentPresetInstructions(value: unknown): string {
  if (typeof value !== 'string' || value.length > AGENT_PRESET_INSTRUCTIONS_LIMIT || !value.trim())
    throw new Error(`Enter instructions of 1–${AGENT_PRESET_INSTRUCTIONS_LIMIT} characters.`)
  const text = value.replace(/\r\n?/g, '\n')
  if (/[\p{Cc}\p{Cs}]/u.test(text.replace(/[\n\t]/g, '')))
    throw new Error('Use plain text without unsupported control characters in the instructions.')
  return text
}

const revisionFields = ['presetId', 'expectedPresetRevision']
function validateSource(request: PresetRevisionRequest) {
  validatePresetId(request.presetId)
  validatePresetRevision(request.expectedPresetRevision)
}
function validateSettingsRequest(request: unknown) {
  if (!exactPresetFields(request, revisionFields))
    throw new Error('Choose a Settings preset by ID and revision.')
  validateSource(request as PresetRevisionRequest)
}

export function validateCreateAgentPresetRequest(
  value: unknown,
): asserts value is CreateAgentPresetRequest {
  if (!exactPresetFields(value, ['name', 'instructions'], ['appearance', 'settingsPreset']))
    throw new Error('Invalid new agent preset request.')
  const request = value as CreateAgentPresetRequest
  presetName(request.name)
  agentPresetInstructions(request.instructions)
  if (Object.hasOwn(request, 'appearance')) validatePresetAppearance(request.appearance, true)
  if (Object.hasOwn(request, 'settingsPreset')) validateSettingsRequest(request.settingsPreset)
}

export function validateUpdateAgentPresetRequest(
  value: unknown,
  changingReference = false,
): asserts value is UpdateAgentPresetRequest {
  if (
    !exactPresetFields(value, revisionFields, [
      'name',
      'instructions',
      'appearance',
      'settingsPreset',
    ])
  )
    throw new Error('Invalid agent preset update.')
  const request = value as UpdateAgentPresetRequest
  validateSource(request)
  if (!changingReference && Object.keys(request).length === revisionFields.length)
    throw new Error('Choose an agent preset change.')
  if (Object.hasOwn(request, 'name')) presetName(request.name)
  if (Object.hasOwn(request, 'instructions')) agentPresetInstructions(request.instructions)
  if (Object.hasOwn(request, 'appearance')) validatePresetAppearance(request.appearance, true)
  if (Object.hasOwn(request, 'settingsPreset') && request.settingsPreset !== null)
    validateSettingsRequest(request.settingsPreset)
}

export function validateDuplicateAgentPresetRequest(
  value: unknown,
): asserts value is DuplicateAgentPresetRequest {
  if (!exactPresetFields(value, [...revisionFields, 'name']))
    throw new Error('Invalid agent preset duplication request.')
  const request = value as DuplicateAgentPresetRequest
  validateSource(request)
  presetName(request.name)
}

export function validateAgentPresetSource(value: unknown): asserts value is AgentPresetSource {
  const source = value as AgentPresetSource
  if (
    !exactPresetFields(value, ['photoId', 'expectedRevision']) ||
    typeof source.photoId !== 'string' ||
    !/^[a-f0-9]{64}$/.test(source.photoId) ||
    !Number.isSafeInteger(source.expectedRevision) ||
    source.expectedRevision < 0
  )
    throw new Error('Invalid agent preset source.')
}

function validateReference(reference: AgentPresetReference, source?: AgentPresetSource) {
  if (
    !exactPresetFields(
      reference,
      ['photoId', 'expectedRevision', 'width', 'height', 'sha256'],
      ['settings'],
    ) ||
    !source ||
    reference.photoId !== source.photoId ||
    reference.expectedRevision !== source.expectedRevision ||
    ![reference.width, reference.height].every((n) => Number.isInteger(n) && n > 0 && n <= 1024) ||
    typeof reference.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(reference.sha256)
  )
    throw new Error('Invalid agent preset reference.')
  if (Object.hasOwn(reference, 'settings')) {
    if (!exactPresetFields(reference.settings, referenceKeys))
      throw new Error('Invalid agent preset reference settings.')
    validatePatch(reference.settings)
  }
}

function validateRecord(value: unknown, stored: boolean) {
  if (
    !exactPresetFields(
      value,
      [
        'kind',
        'version',
        'id',
        'name',
        'revision',
        'createdAt',
        'updatedAt',
        'appearance',
        'instructions',
      ],
      ['source', 'reference', 'settingsPreset', ...(stored ? ['sourceLocation'] : [])],
    )
  )
    throw new Error('Invalid stored agent preset.')
  const preset = value as AgentPreset | StoredAgentPreset
  if (preset.kind !== 'agent-preset' || preset.version !== AGENT_PRESET_VERSION)
    throw new Error('Unsupported agent preset format.')
  validatePresetId(preset.id)
  validatePresetRevision(preset.revision)
  validatePresetAppearance(preset.appearance)
  if (Object.hasOwn(preset, 'source')) validateAgentPresetSource(preset.source)
  if ('sourceLocation' in preset) {
    const location = preset.sourceLocation
    if (
      !preset.source ||
      !location ||
      !exactPresetFields(location, ['folderId', 'photoId', 'sha256']) ||
      typeof location.folderId !== 'string' ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(location.folderId) ||
      ![location.photoId, location.sha256].every(
        (id) => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id),
      )
    )
      throw new Error('Invalid stored agent preset source identity.')
  }
  if (Object.hasOwn(preset, 'reference')) validateReference(preset.reference!, preset.source)
  if (Object.hasOwn(preset, 'settingsPreset')) {
    const link = preset.settingsPreset!
    if (
      !exactPresetFields(link, [
        'presetId',
        'name',
        'revision',
        'groups',
        ...(stored ? ['definitionSha256'] : ['status', 'approvedRevision']),
      ])
    )
      throw new Error('Invalid Settings preset link.')
    validatePresetId(link.presetId)
    validatePresetRevision(link.revision)
    validatePresetGroups(link.groups)
    if (presetName(link.name) !== link.name) throw new Error('Invalid Settings preset name.')
    if ('definitionSha256' in link) {
      const digest = link.definitionSha256
      if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest))
        throw new Error('Invalid Settings preset approval.')
    } else {
      validatePresetRevision(link.approvedRevision)
      if (
        !['current', 'changed', 'missing'].includes(link.status) ||
        link.approvedRevision > link.revision ||
        (link.status === 'missing' && link.approvedRevision !== link.revision)
      )
        throw new Error('Invalid Settings preset status.')
    }
  }
  if (
    presetName(preset.name) !== preset.name ||
    agentPresetInstructions(preset.instructions) !== preset.instructions ||
    ![preset.createdAt, preset.updatedAt].every(
      (v) => typeof v === 'string' && Number.isFinite(Date.parse(v)),
    ) ||
    Date.parse(preset.updatedAt) < Date.parse(preset.createdAt)
  )
    throw new Error('Invalid stored agent preset.')
}

export function validateAgentPreset(value: unknown): asserts value is AgentPreset {
  validateRecord(value, false)
}

export function validateStoredAgentPreset(value: unknown): asserts value is StoredAgentPreset {
  validateRecord(value, true)
}
