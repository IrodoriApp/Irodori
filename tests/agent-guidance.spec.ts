import { expect, test } from '@playwright/test'
import { agentTools } from '../src/main/agent/policy'
import {
  editingGuidanceTopics,
  getEditingGuidance,
  validateEditingGuidanceRequest,
} from '../src/shared/agent-guidance'
import { SETTINGS_VERSION, validatePatch } from '../src/shared/edits'
import { validateExportOptions } from '../src/shared/export'
import { validateInspectionOptions, validatePhotoInspectionOptions } from '../src/shared/inspection'
import { validateMaskPreviewRequest } from '../src/shared/mask-preview'
import { maskCapabilities, validateMaskMutation } from '../src/shared/masks'
import { PRESET_DEFINITION_VERSION, validatePresetDefinition } from '../src/shared/presets'
import { validateCreateAgentPresetRequest } from '../src/shared/agent-presets'
import { validateWhiteBalanceSample } from '../src/shared/white-balance-picker'
import { prepareMaskMutation } from '../src/main/mask-store'
import { parseAgentPresetDraft } from '../src/main/agent/preset-draft'
import type { AgentPresetDraftRequest } from '../src/shared/agent-preset-draft'

test('every editing topic has an isolated typed reference with supported tools and examples', () => {
  expect(new Set(editingGuidanceTopics).size).toBe(editingGuidanceTopics.length)
  for (const topic of editingGuidanceTopics) {
    const reference = getEditingGuidance({ topic })
    expect(reference.version).toBe(1)
    expect(reference.topic).toBe(topic)
    expect(reference.purpose.length).toBeGreaterThan(0)
    expect(reference.workflow.length).toBeGreaterThan(0)
    expect(reference.limitations.length).toBeGreaterThan(0)
    expect(reference.examples.length).toBeGreaterThan(0)
    expect(reference.relatedTools.length).toBeGreaterThan(0)
    for (const tool of reference.relatedTools) expect(agentTools).toContain(tool)
    for (const example of reference.examples) {
      expect(reference.relatedTools).toContain(example.tool)
      expect(example.note).toContain('current requestId')
    }
    reference.workflow.push('Caller-owned mutation')
    reference.examples[0].args.photoId = 'Caller-owned mutation'
    const next = getEditingGuidance({ topic })
    expect(next.workflow).not.toContain('Caller-owned mutation')
    expect(next.examples[0].args.photoId).not.toBe('Caller-owned mutation')
  }
})

test('editing guidance rejects absent, unknown and extra fields without accessing photo state', () => {
  for (const value of [undefined, null, [], 'tone', {}, { topic: 'tone', photoId: 'a' }])
    expect(() => validateEditingGuidanceRequest(value)).toThrow('exactly one field: topic')
  for (const topic of ['', 'Tone', 'shell', 'mask', 1, null, {}, ['tone']])
    expect(() => getEditingGuidance({ topic })).toThrow('topic must be one of')
  expect(validateEditingGuidanceRequest({ topic: 'mask-brush' })).toEqual({ topic: 'mask-brush' })
})

test('operator examples satisfy the same underlying mutation, sampling and proof contracts', () => {
  let checked = 0
  for (const topic of editingGuidanceTopics) {
    for (const { tool, args } of getEditingGuidance({ topic }).examples) {
      if (tool === 'irodori_update_edits') {
        validatePatch(args.patch)
        checked++
      } else if (tool === 'irodori_mutate_masks') {
        validateMaskMutation(args.maskMutation)
        checked++
      } else if (tool === 'irodori_propose_white_balance') {
        validateWhiteBalanceSample(args.sample)
        checked++
      } else if (tool === 'irodori_get_mask_preview') {
        validateMaskPreviewRequest(args)
        checked++
      } else if (tool === 'irodori_get_photo_preview') {
        validatePhotoInspectionOptions(args.inspection)
        checked++
      } else if (tool === 'irodori_get_output_proof') {
        const inspection = validateInspectionOptions(args.inspection ?? {})
        expect(validateExportOptions(args.options).output).toBe(inspection.hdrView ? 'hdr' : 'sdr')
        checked++
      } else if (tool === 'irodori_create_agent_preset') {
        validateCreateAgentPresetRequest(args.presetRequest)
        checked++
      } else if (tool === 'irodori_draft_agent_preset') {
        expect(parseAgentPresetDraft(args as unknown as AgentPresetDraftRequest)).toMatchObject({
          save: false,
          includeReference: false,
          includeSettings: false,
        })
        checked++
      } else if (tool === 'irodori_create_preset') {
        const request = args.presetRequest as {
          source: { settingsVersion: number; groups: string[]; values: unknown }
        }
        expect(request.source.settingsVersion).toBe(SETTINGS_VERSION)
        validatePresetDefinition({
          version: PRESET_DEFINITION_VERSION,
          settingsVersion: request.source.settingsVersion,
          groups: request.source.groups,
          values: request.source.values,
          compatibility: { lensKinds: [] },
        })
        checked++
      }
    }
  }
  expect(checked).toBeGreaterThanOrEqual(9)
})

test('HDR guidance distinguishes rendered brightness from display clipping and decoded proofs', () => {
  const inspection = getEditingGuidance({ topic: 'inspection' })
  expect(inspection.examples).toContainEqual(
    expect.objectContaining({
      args: expect.objectContaining({ inspection: { hdrView: 'overlay' } }),
    }),
  )
  const workflow = inspection.workflow.join('\n')
  expect(workflow).toContain('starting and final revisions')
  expect(workflow).toContain('include active masks, Texture and curves')
  expect(workflow).toContain('native counts in the selected bounds')
  expect(workflow).toContain('exact measurements or questions the review cannot answer')
  expect(workflow).toContain('content-hdr defaults to an SDR target')
  expect(workflow).toContain('presented photo, revision and targetGeneration')
  expect(workflow).toContain('both frame.mode and workspaceTarget.mode are "hdr"')
  expect(workflow).toContain('omit targetGeneration for content alone')
  expect(workflow).toContain('zero-based integer pixels on the full photo grid')
  expect(workflow).toContain('Remap them if geometry changes')
  expect(workflow).toContain('output.clipped, exceedsHeadroom and gamutLimited')
  expect(workflow).toContain('without flattening the HDR master')
  expect(workflow).toContain('cannot establish physical nits')
  expect(workflow).toContain('hdrReview.region.percentilesWhite (p05, p50, p95, p99)')
  expect(workflow).toContain('mean Michelson contrast of adjacent pixels')
  expect(workflow).toContain('hdrReview.simulations by clippedPercent')
  expect(workflow).toContain('hdrReview.sdr.highlightPercent and shadowPercent')
  expect(workflow).toContain(
    'Red marks excess luminance, magenta negative out-of-gamut channels and yellow high channels',
  )
  expect(workflow).toContain('Use clipped for the total')
  const overlays = inspection.examples
    .map(({ args }) => validatePhotoInspectionOptions(args.inspection))
    .filter((options) => options.clippingTarget !== undefined)
  expect(overlays).toEqual([
    { hdrView: 'overlay', clippingTarget: { targetGeneration: expect.any(Number) } },
    {
      hdrView: 'overlay',
      clippingTarget: 'p3-4x',
      region: expect.objectContaining({ gridIdentity: expect.any(String) }),
    },
  ])
  const spots = inspection.examples.find(
    ({ args }) => validatePhotoInspectionOptions(args.inspection).hdrSpots,
  )
  expect(spots?.tool).toBe('irodori_get_photo_preview')
  expect(spots?.args.inspection).toMatchObject({
    hdrView: 'highlights',
    hdrSpots: {
      gridIdentity: expect.any(String),
      points: expect.any(Array),
      targetGeneration: expect.any(Number),
    },
  })
  const proof = getEditingGuidance({ topic: 'export' })
  expect(proof.workflow.join('\n')).toContain('decoded HDR proof')
  expect(proof.workflow.join('\n')).toContain('before starting an authorized HDR export')
  expect(proof.workflow.join('\n')).toContain(
    'both proofRendition members from the same encoded file',
  )
  expect(proof.workflow.join('\n')).toContain('"hdr-highlights"')
  expect(proof.workflow.join('\n')).toContain('"sdr-primary"')
  expect(proof.workflow.join('\n')).toContain('Do not treat successful proofing as authorization')
  expect(proof.examples[1].args.inspection).toEqual({ hdrView: 'highlights' })
  expect(proof.examples.map(({ args }) => validateExportOptions(args.options).output)).toEqual([
    'sdr',
    'hdr',
  ])
})

test('specialist guidance preserves source/color, inspection, proofing and preset authorization semantics', () => {
  const color = getEditingGuidance({ topic: 'color' }).workflow.join('\n')
  expect(color).toContain('color:{temperature,tint,saturation,vibrance}')
  expect(color).toContain('color.colorMixer.ranges')
  expect(color).toContain('color.colorGrading.tones')
  expect(color).toContain(`${maskCapabilities.color.min} to ${maskCapabilities.color.max}`)
  expect(color).toContain('Positive temperature warms; positive tint adds magenta')
  expect(color).toContain('not Kelvin or camera white balance')
  expect(color).toContain('Global white balance is unchanged')
  const range = getEditingGuidance({ topic: 'mask-range' }).workflow.join('\n')
  expect(range).toContain('neutral canonical source before creative edits')
  expect(range).toContain('brightness-normalized Oklab a/L,b/L')
  expect(range).toContain('CURRENT CROPPED OUTPUT')
  expect(range).toContain('upper:null')
  expect(range).toContain('replacePrimary:true')
  const inspection = getEditingGuidance({ topic: 'inspection' }).workflow.join('\n')
  expect(inspection).toContain('actual current appearance before the first mutation')
  expect(inspection).toContain('captured starting image and requested intent')
  expect(inspection).toContain('it is not historical')
  expect(inspection).toContain(
    'an additional whole-photo overview supplies scene context without replacing that region',
  )
  expect(inspection).toContain('a stale region must not silently become the whole photo')
  expect(inspection).toContain('inspect the confirmed correction before completion')
  expect(inspection).toContain(
    'After the last mutation or correction, inspect the latest confirmed whole-photo overview alongside any requested/native regions',
  )
  expect(inspection).toContain(
    'Review lighting coherence for bold styling as well as natural edits',
  )
  expect(inspection).toContain(
    'Dramatic, cinematic or expressive styling alone does not request relighting',
  )
  expect(inspection).toContain(
    'explicitly requested relighting still needs internally consistent subject/surrounding light and clean transitions',
  )
  const proof = getEditingGuidance({ topic: 'export' }).workflow.join('\n')
  expect(proof).toContain('use Standard as the starting point')
  expect(proof).toContain('absent sharpening remains Off')
  expect(proof).toContain('Do not change saved detailSharpening for an export-only request')
  expect(proof).toContain('no destination and change no photo history or Last custom preferences')
  const presets = getEditingGuidance({ topic: 'presets' }).workflow.join('\n')
  expect(presets).toContain('A one-off photo edit never changes saved instructions')
  expect(presets).toContain('Deleting a preset needs an explicit user instruction')
  expect(presets).toContain('Otherwise name it, ask and wait')
  expect(presets).toContain(`settingsVersion:${SETTINGS_VERSION}`)
})

test('Agent Preset guidance distinguishes a one-photo edit from a change to the saved look', () => {
  const { workflow, limitations, examples } = getEditingGuidance({ topic: 'presets' })
  const instructions = workflow.join('\n')
  expect(instructions).toContain('Omit name for an agentPresetUse attachment')
  expect(instructions).toContain('The current user prompt takes precedence')
  expect(instructions).toContain('Never substitute by name')
  expect(instructions).toContain('irodori_apply_agent_preset_base before adaptive edits')
  expect(instructions).toContain('skip the entire photo and report the reason')
  expect(instructions).toContain('Preserve linked controls by default')
  expect(instructions).toContain('refineLinkedSettings true')
  expect(instructions).toContain(
    'irodori_get_edit_capabilities, irodori_get_edits and irodori_get_photo_preview',
  )
  expect(instructions).toContain('If the goal is already met, leave history unchanged')
  expect(instructions).toContain('against the starting image, intended look and any reference')
  expect(limitations.join('\n')).toContain('limited to the frozen destination')
  expect(examples.find(({ tool }) => tool === 'irodori_use_agent_preset')?.args).toMatchObject({
    name: 'Japan 2026',
    expectedRevision: 4,
  })
})

test('mask guidance demonstrates an executable create/update batch and rejects the observed guessed creation shapes', () => {
  for (const topic of ['mask-brush', 'mask-range', 'mask-compound'] as const) {
    const workflow = getEditingGuidance({ topic }).workflow.join('\n')
    expect(workflow).toContain('kind:"create"')
    expect(workflow).toContain('kind:"update"')
    expect(workflow).toContain('both can share one operations batch and Undo step')
    expect(workflow).toContain('id, not maskId')
    expect(workflow).toContain('op/type discriminators and a nested mask object are invalid')
  }
  const reference = getEditingGuidance({ topic: 'mask-compound' })
  const sample = reference.examples.find(({ args }) => {
    const mutation = args.maskMutation as { operations?: { kind: string }[] } | undefined
    return mutation?.operations?.[0]?.kind === 'create'
  })!
  expect(sample.note).toContain('not a photo recipe')
  const mutation = sample.args.maskMutation
  validateMaskMutation(mutation)
  const [created, updated] = mutation.operations
  expect(created.kind).toBe('create')
  expect(updated.kind).toBe('update')
  if (created.kind !== 'create' || updated.kind !== 'update')
    throw new Error('Invalid mask example.')
  expect(updated.id).toBe(created.id)
  const applied = prepareMaskMutation([], mutation)
  expect(applied.stack).toHaveLength(1)
  expect(applied.stack[0].gradient).toEqual(created.gradient)
  expect(applied.stack[0].light).toMatchObject(updated.light!)
  const withoutKind = Object.fromEntries(Object.entries(created).filter(([key]) => key !== 'kind'))
  const withoutId = Object.fromEntries(Object.entries(created).filter(([key]) => key !== 'id'))
  for (const operation of [
    { ...withoutKind, op: 'create' },
    { ...withoutKind, type: 'create' },
    { ...created, inverted: true },
    { ...created, light: updated.light },
    { ...created, color: { saturation: 0 } },
    { ...withoutId, maskId: created.id },
    { kind: 'create', mask: created },
  ])
    expect(() => validateMaskMutation({ operations: [operation] })).toThrow()
  const object = getEditingGuidance({ topic: 'mask-object' })
  expect(object.relatedTools).toContain('irodori_mutate_masks')
  expect(object.workflow.join('\n')).toContain('After acceptance')
  expect(object.workflow.join('\n')).toContain('kind:"update"')
  expect(object.relatedTools).toContain('irodori_get_photo_preview')
  const objectWorkflow = object.workflow.join('\n')
  expect(objectWorkflow).toContain(
    'Review the confirmed photo effect separately from coverage accuracy',
  )
  expect(objectWorkflow).toContain('nearby, similarly lit surroundings')
  expect(objectWorkflow).toContain('respecting shade, light direction and transitions')
  expect(objectWorkflow).toContain('If the subject looks pasted in, revise the responsible edits')
  expect(objectWorkflow).toContain(
    'inspect the confirmed correction in a whole-photo overview before completion',
  )
  expect(objectWorkflow).toContain(
    'Bold mood, contrast, palette and composition must retain coherent subject/scene lighting',
  )
  expect(objectWorkflow).toContain(
    'Dramatic, cinematic or expressive styling alone does not request relighting',
  )
  expect(objectWorkflow).toContain('Relight only when explicitly requested')
  expect(objectWorkflow).toContain(
    'Local tonal edits may improve readability while preserving apparent scene lighting, without inventing a new light source',
  )
  expect(objectWorkflow).toContain(
    'internally consistent light across the affected subject and surroundings',
  )
  expect(objectWorkflow).toContain('with clean transitions and no pasted-in effect')
  expect(objectWorkflow).toContain('Do not impose blanket weak settings')
  expect(objectWorkflow).toContain('automatically compensate by changing unrelated surroundings')
})
