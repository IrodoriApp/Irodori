import { editTransferGroups, type EditTransferGroup } from '../../../shared/edit-transfer'
import { presetGroupKeys, presetNameKey, type EditingPreset } from '../../../shared/presets'
import type { AgentSettingsLink } from '../../../shared/agent-presets'

export const groupLabel = (id: EditTransferGroup) =>
  id === 'color'
    ? 'Color'
    : id === 'sharpening'
      ? 'Sharpening'
      : editTransferGroups.find((g) => g.id === id)!.label
const labels: Record<string, string> = {
  exposureEv: 'Exposure (EV)',
  kelvin: 'Temperature (K)',
  mode: 'Mode',
  chromaticAberration: 'Chromatic aberration',
}
const label = (key: string) =>
  labels[key] ?? key.replace(/([A-Z])/g, ' $1').replace(/^./, (s) => s.toUpperCase())
function describe(value: unknown): string {
  if (typeof value === 'boolean') return value ? 'On' : 'Off'
  if (value === null) return 'Unconstrained'
  if (Array.isArray(value))
    return value.map((point) => `(${point.input}, ${point.output})`).join(' → ')
  if (value && typeof value === 'object')
    return Object.entries(value)
      .filter(([key]) => key !== 'version')
      .map(([key, v]) => `${label(key)}: ${describe(v)}`)
      .join(' · ')
  return String(value)
}

export function matchesSearch(name: string, search: string) {
  return presetNameKey(name).includes(presetNameKey(search.trim()))
}

export function describeGroup(preset: EditingPreset, group: EditTransferGroup) {
  return describe(
    Object.fromEntries(
      Object.entries(preset.definition.values).filter(([key]) =>
        (presetGroupKeys[group] as readonly string[]).includes(key),
      ),
    ),
  )
}
export function describeLink(link: AgentSettingsLink) {
  return [link.name, 'Revision ' + link.revision, ...link.groups.map(groupLabel)].join(' · ')
}
