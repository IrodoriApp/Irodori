import type { AgentPresetCapture, AgentPresetDraftRequest } from '../../shared/agent-preset-draft'
import {
  type AgentPresetImage,
  validateAgentPresetSource,
  validateCreateAgentPresetRequest,
} from '../../shared/agent-presets'
import { exactPresetFields } from '../../shared/presets'

const sourceKeys = ['photoId', 'expectedRevision']
const referenceKeys = ['includeReference', 'includeSettings']

function referenceOptions(value: AgentPresetCapture | AgentPresetDraftRequest) {
  const { photoId, expectedRevision, includeReference = false, includeSettings = false } = value
  const source = { photoId, expectedRevision }
  validateAgentPresetSource(source)
  if (
    typeof includeReference !== 'boolean' ||
    typeof includeSettings !== 'boolean' ||
    (includeSettings && !includeReference)
  )
    throw new Error('Choose a visual reference before including its settings.')
  return { source, includeReference, includeSettings }
}

export function parseAgentPresetDraft(value: AgentPresetDraftRequest) {
  if (
    !exactPresetFields(
      value,
      [...sourceKeys, 'name', 'instructions'],
      [...referenceKeys, 'save', 'settingsPreset'],
    ) ||
    (value.save !== undefined && typeof value.save !== 'boolean')
  )
    throw new Error('Invalid agent preset draft.')
  const request = {
    name: value.name,
    instructions: value.instructions,
    ...(Object.hasOwn(value, 'settingsPreset') ? { settingsPreset: value.settingsPreset } : {}),
  }
  validateCreateAgentPresetRequest(request)
  return { ...referenceOptions(value), request, save: value.save === true }
}

export function parseAgentPresetCapture(value: AgentPresetCapture) {
  if (
    !exactPresetFields(value, [...sourceKeys, ...referenceKeys, 'sha256']) ||
    typeof value.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.sha256)
  )
    throw new Error('Invalid agent preset capture.')
  return referenceOptions(value)
}

/** A text-only draft still remembers the source for album exclusion. */
export function approvedReference(
  options: ReturnType<typeof referenceOptions>,
  image: AgentPresetImage,
) {
  const { source, includeReference, includeSettings } = options
  const { settings, ...jpeg } = image
  return {
    source,
    reference: includeReference ? { ...jpeg, ...(includeSettings ? { settings } : {}) } : null,
  }
}
