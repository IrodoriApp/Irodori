import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { parseAgentPresetDraft } from '../src/main/agent/preset-draft'
import {
  AGENT_PRESET_INSTRUCTIONS_LIMIT,
  agentPresetInstructions,
  agentPresetSettings,
  validateAgentPreset,
  validateCreateAgentPresetRequest,
  validateDuplicateAgentPresetRequest,
  validateStoredAgentPreset,
  validateUpdateAgentPresetRequest,
  type AgentPreset,
} from '../src/shared/agent-presets'
import { initialSettings } from '../src/shared/edits'
import { DEFAULT_PRESET_WORKSPACE, validPresetWorkspace } from '../src/shared/presets'

const night: AgentPreset = {
  kind: 'agent-preset',
  version: 1,
  id: randomUUID(),
  name: 'Night streets',
  instructions: 'Keep night scenes dark.\n\n  • Preserve warm lamps. 💡',
  appearance: { icon: 'night', color: 'amber' },
  revision: 1,
  createdAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-01T10:00:00Z',
}

test('multiline text keeps its formatting and has a shared validation boundary', () => {
  expect(agentPresetInstructions(night.instructions.replaceAll('\n', '\r\n'))).toBe(
    night.instructions,
  )
  expect(agentPresetInstructions('\tStudio\n')).toBe('\tStudio\n')
  const limit = 'x'.repeat(AGENT_PRESET_INSTRUCTIONS_LIMIT)
  expect(agentPresetInstructions(limit)).toBe(limit)
  for (const bad of [null, 42, true, '', '\t \r\n', 'x\u0000', 'x\u001b[0m', '\ud812', limit + 'x'])
    expect(() => agentPresetInstructions(bad)).toThrow()
})

test('stored agent presets reject future formats, malformed records and embedded settings', () => {
  validateAgentPreset(night)
  for (const patch of [
    { version: 2 },
    { kind: 'preset' },
    { definition: {} },
    { instructions: 'a\rb' },
    { id: 'night' },
    { name: ' Night ' },
    { name: '\ud812' },
    { revision: 0 },
    { updatedAt: '2024-01-01' },
    { createdAt: 'unknown' },
    { appearance: { color: 'blue' } },
  ])
    expect(() => validateAgentPreset({ ...night, ...patch })).toThrow()
})

test('a visual reference can only describe the confirmed source and a bounded settings subset', () => {
  const source = { photoId: 'a'.repeat(64), expectedRevision: 0 }
  const settings = agentPresetSettings({ ...initialSettings(), exposureEv: 0.6, vibrance: 20 })
  expect(settings).toEqual({
    exposureEv: 0.6,
    contrast: 0,
    highlights: 0,
    shadows: 0,
    whites: 0,
    blacks: 0,
    saturation: 0,
    vibrance: 20,
  })
  const reference = { ...source, width: 1024, height: 768, sha256: 'b'.repeat(64), settings }
  validateAgentPreset({ ...night, source })
  validateAgentPreset({ ...night, source, reference })
  for (const patch of [
    { source: { ...source, path: 'file.jpg' } },
    { source: { ...source, expectedRevision: -1 } },
    { source: { ...source, photoId: 'invalid' } },
    { reference },
  ])
    expect(() => validateAgentPreset({ ...night, ...patch })).toThrow()
  for (const patch of [
    { photoId: 'c'.repeat(64) },
    { expectedRevision: 1 },
    { sha256: 'bad' },
    { width: 1025 },
    { height: 0 },
    { data: 'image' },
    { settings: { ...settings, crop: initialSettings().crop } },
    { settings: { ...settings, exposureEv: 6 } },
  ])
    expect(() =>
      validateAgentPreset({ ...night, source, reference: { ...reference, ...patch } }),
    ).toThrow()
  const request = { name: night.name, instructions: night.instructions }
  expect(() => validateCreateAgentPresetRequest({ ...request, reference })).toThrow()
  expect(() =>
    validateUpdateAgentPresetRequest({ presetId: night.id, expectedPresetRevision: 1, reference }),
  ).toThrow()
})

test('creation, partial edits and duplication have distinct exact contracts', () => {
  const source = { presetId: night.id, expectedPresetRevision: 1 }
  const create = { name: night.name, instructions: night.instructions }
  validateCreateAgentPresetRequest(create)
  validateUpdateAgentPresetRequest({ ...source, instructions: 'Keep contrast.' })
  validateUpdateAgentPresetRequest({ ...source, appearance: { color: 'blue' } })
  validateDuplicateAgentPresetRequest({ ...source, name: 'Night two' })
  for (const patch of [{ name: '' }, { source }, { appearance: {} }, { instructions: 123 }])
    expect(() => validateCreateAgentPresetRequest({ ...create, ...patch })).toThrow()
  for (const patch of [
    {},
    { name: undefined },
    { photoId: night.id },
    { instructions: ' ' },
    { appearance: { icon: 'missing' } },
  ])
    expect(() => validateUpdateAgentPresetRequest({ ...source, ...patch })).toThrow()
  for (const patch of [
    { expectedPresetRevision: 0 },
    { presetId: 'name' },
    { instructions: 'change' },
  ])
    expect(() =>
      validateDuplicateAgentPresetRequest({ ...source, name: 'Copy', ...patch }),
    ).toThrow()
})

test('only an exact Settings ID and revision can be attached in a draft, creation or edit', () => {
  const identity = { presetId: night.id, expectedPresetRevision: 1 }
  const settingsPreset = { presetId: randomUUID(), expectedPresetRevision: 2 }
  const create = { name: night.name, instructions: night.instructions, settingsPreset }
  const draft = { ...create, photoId: 'a'.repeat(64), expectedRevision: 0 }
  validateCreateAgentPresetRequest(create)
  expect(parseAgentPresetDraft(draft).request).toEqual(create)
  validateUpdateAgentPresetRequest({ ...identity, settingsPreset })
  validateUpdateAgentPresetRequest({ ...identity, settingsPreset: null })
  expect(() => validateCreateAgentPresetRequest({ ...create, settingsPreset: null })).toThrow()
  for (const bad of [
    undefined,
    'Japan Colors',
    {},
    { presetId: settingsPreset.presetId },
    { ...settingsPreset, expectedPresetRevision: 0 },
    { ...settingsPreset, presetId: 'Japan Colors' },
    { ...settingsPreset, values: { exposureEv: 1 } },
    { ...settingsPreset, groups: ['light'] },
    { ...settingsPreset, status: 'current' },
  ]) {
    expect(() => validateCreateAgentPresetRequest({ ...create, settingsPreset: bad })).toThrow()
    expect(() => validateUpdateAgentPresetRequest({ ...identity, settingsPreset: bad })).toThrow()
  }
})

test('the stored Settings approval and the live link summary have separate exact shapes', () => {
  const identity = { presetId: randomUUID(), name: 'Japan Colors', revision: 1, groups: ['color'] }
  const stored = { ...identity, definitionSha256: 'a'.repeat(64) }
  const current = { ...identity, status: 'current', approvedRevision: 1 }
  validateStoredAgentPreset({ ...night, settingsPreset: stored })
  validateAgentPreset({ ...night, settingsPreset: current })
  expect(() => validateAgentPreset({ ...night, settingsPreset: stored })).toThrow()
  expect(() => validateStoredAgentPreset({ ...night, settingsPreset: current })).toThrow()
  for (const patch of [
    { definitionSha256: 'broken' },
    { name: '' },
    { groups: [] },
    { presetId: 'bad' },
    { revision: 0 },
    { definition: {} },
  ])
    expect(() =>
      validateStoredAgentPreset({ ...night, settingsPreset: { ...stored, ...patch } }),
    ).toThrow()
})

test('old Settings checkpoints remain valid and Agent state has independent bounded fields', () => {
  const saved = { ...DEFAULT_PRESET_WORKSPACE, search: 'warm' }
  const agent = {
    selectedId: night.id,
    search: 'night',
    anchor: { id: night.id, index: 4, inset: 3 },
  }
  expect(validPresetWorkspace(saved)).toBe(true)
  expect(validPresetWorkspace({ ...saved, category: 'agent', agent })).toBe(true)
  for (const patch of [
    { category: 'other' },
    { agent: null },
    { agent: { ...agent, search: 'x'.repeat(501) } },
    { agent: { ...agent, agent } },
    { agent: { ...agent, selectedId: 'not-an-id' } },
  ])
    expect(validPresetWorkspace({ ...saved, ...patch })).toBe(false)
})
