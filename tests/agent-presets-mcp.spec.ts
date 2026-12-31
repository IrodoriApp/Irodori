import { expect, test } from '@playwright/test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import type { JsonSchemaType } from '@modelcontextprotocol/sdk/validation'
import { randomBytes, randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import sharp from 'sharp'
import { AgentRequestGate } from '../src/main/agent/request-gate'
import { startEditorEndpoint } from '../src/main/editor-endpoint'
import { AGENT_PRESET_INSTRUCTIONS_LIMIT, validateAgentPreset } from '../src/shared/agent-presets'
import { transferFixture } from './edit-transfer.helpers'

async function managedPresets(
  fixture: Awaited<ReturnType<typeof transferFixture>>,
  gate: AgentRequestGate,
) {
  const token = randomBytes(32).toString('hex')
  const endpoint = await startEditorEndpoint(fixture.root, fixture.library, undefined, {
    agentGate: (supplied) => (supplied === token ? gate : undefined),
  })
  const client = new Client({ name: 'agent-presets-test', version: '1' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve('scripts/editor-mcp.mjs')],
    env: {
      ...(process.env as Record<string, string>),
      IRODORI_AGENT_CONNECTION: JSON.stringify(endpoint.agentConnection(token)),
    },
  })
  return { client, transport, endpoint }
}

test('managed Agent Presets share the catalog across prompts without an active photo', async () => {
  const fixture = await transferFixture(0)
  const gate = new AgentRequestGate(
    async () => ({
      workspace: 'editor',
      activePhotoId: null,
      selectedIds: [],
      transient: { crop: false, saving: false },
    }),
    async () => {
      throw new Error('Agent Preset management must not read a photo revision.')
    },
    false,
  )
  const { client, transport, endpoint } = await managedPresets(fixture, gate)
  try {
    await client.connect(transport)
    const tools = (await client.listTools()).tools
    const deletion = tools.find((tool) => tool.name === 'irodori_delete_agent_preset')!
    expect(deletion.description).toContain('wait for agreement')
    expect(deletion.description).toContain('no deletion permission')
    const validate = new AjvJsonSchemaValidator()
    const schema = (name: string) =>
      validate.getValidator(tools.find((tool) => tool.name === name)!.inputSchema as JsonSchemaType)
    let { requestId } = await gate.begin(randomUUID(), 'first')
    const call = (name: string, args: Record<string, unknown> = {}) =>
      client.callTool({ name, arguments: { requestId, ...args } })
    const success = async (name: string, args: Record<string, unknown> = {}) => {
      const result = await call(name, args)
      expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
      return result.structuredContent
    }

    const draft = {
      name: 'Night streets',
      instructions: 'Keep shadows dark.\nProtect bright signs.',
      appearance: { icon: 'night', color: 'blue' },
    }
    const create = 'irodori_create_agent_preset'
    const valid = schema(create)
    expect(valid({ presetRequest: draft }).valid).toBe(false)
    expect(valid({ presetRequest: draft, requestId }).valid).toBe(true)
    const settingsPreset = { presetId: randomUUID(), expectedPresetRevision: 1 }
    expect(valid({ presetRequest: { ...draft, settingsPreset }, requestId }).valid).toBe(true)
    for (const invalid of [
      { instructions: '' },
      { instructions: 'x'.repeat(AGENT_PRESET_INSTRUCTIONS_LIMIT + 1) },
      { source: { mode: 'explicit' } },
      { appearance: { color: '#ff00ff' } },
      { settingsPreset: null },
      { settingsPreset: { name: 'Japan Colors' } },
      { settingsPreset: { ...settingsPreset, values: { saturation: 24 } } },
    ]) {
      const presetRequest = { ...draft, ...invalid }
      expect(valid({ presetRequest, requestId }).valid).toBe(false)
      expect((await call(create, { presetRequest })).isError).toBe(true)
    }
    const original = await success(create, { presetRequest: draft })
    validateAgentPreset(original)
    expect(original).toMatchObject({ ...draft, kind: 'agent-preset', revision: 1 })
    expect(fixture.library.getAgentPreset(original.id)).toEqual(original)
    expect(fixture.library.listPresets().total).toBe(0)
    const stale = { presetId: original.id, expectedPresetRevision: 1 }
    const first = requestId
    requestId = (await gate.begin(randomUUID(), 'next')).requestId
    expect((await call(deletion.name, { ...stale, requestId: first })).isError).toBe(true)
    expect(await success('irodori_get_agent_preset', { presetId: original.id })).toEqual(original)

    // Escaping quotes and newlines exceeds the ordinary editor request size.
    const instructions = '夜"\n灯'.repeat(AGENT_PRESET_INSTRUCTIONS_LIMIT / 4)
    const update = 'irodori_update_agent_preset'
    expect(
      schema(update)({ requestId, presetRequest: { ...stale, settingsPreset: null } }).valid,
    ).toBe(true)
    expect(schema(update)({ requestId, presetRequest: stale }).valid).toBe(false)
    const replacement = { ...stale, name: 'Night', instructions, appearance: { color: 'rose' } }
    const updated = await success(update, { presetRequest: replacement })
    expect(updated).toMatchObject({
      id: original.id,
      revision: 2,
      name: 'Night',
      instructions,
      appearance: { icon: 'night', color: 'rose' },
    })
    expect((await call(update, { presetRequest: replacement })).isError).toBe(true)
    expect((await call(deletion.name, stale)).isError).toBe(true)
    const current = { ...stale, expectedPresetRevision: 2 }
    const duplicate = 'irodori_duplicate_agent_preset'
    const name = 'Night copy'
    expect((await call(duplicate, { presetRequest: { ...stale, name } })).isError).toBe(true)
    const copy = await success(duplicate, { presetRequest: { ...current, name } })
    validateAgentPreset(copy)
    expect(copy).toMatchObject({ name, revision: 1, instructions })
    expect(copy.id).not.toBe(original.id)
    const page = await success('irodori_list_agent_presets', { presetQuery: { search: 'NIGHT' } })
    expect(page).toMatchObject({ total: 2, presets: [{ id: original.id }, { id: copy.id }] })
    expect(JSON.stringify(page)).not.toContain('instructions')
    expect((await call(deletion.name, { name: 'Night', expectedPresetRevision: 2 })).isError).toBe(
      true,
    )
    expect((await call(deletion.name, { ...current, name })).isError).toBe(true)
    expect(await success(deletion.name, current)).toEqual({ deleted: true })
    expect(fixture.library.listAgentPresets().total).toBe(1)
    expect(fixture.library.getAgentPreset(copy.id)).toEqual(copy)
    expect((await call('irodori_get_agent_preset', { presetId: original.id })).isError).toBe(true)
  } finally {
    gate.stop()
    await client.close()
    await endpoint.close()
    await fixture.close()
  }
})

test('draft review and explicit saving use the inspected image and keep reference bytes out of ordinary reads', async () => {
  const fixture = await transferFixture(1)
  const {
    library,
    ids: [photoId],
  } = fixture
  const gate = new AgentRequestGate(
    async () => ({
      workspace: 'editor',
      activePhotoId: photoId,
      selectedIds: [photoId],
      transient: { crop: false, saving: false },
    }),
    async (id) => (await library.getEdits(id)).revision,
    false,
  )
  const { client, transport, endpoint } = await managedPresets(fixture, gate)
  try {
    await client.connect(transport)
    const { revision } = await library.updateEdits(photoId, { exposureEv: 0.5 }, 0)
    const maskId = randomUUID()
    // Keep service coverage independent of the GPU. Electron exercises the production renderer.
    library.fullPreviews.validateMaskEdit = async (id, current) => {
      expect((await library.getEdits(id)).revision).toBe(current)
    }
    const { revision: expectedRevision } = await library.mutateMasks(photoId, revision, {
      operations: [
        { kind: 'create', id: maskId, name: 'Sky' },
        { kind: 'update', id: maskId, light: { exposureEv: -0.2 } },
      ],
    })
    const jpeg = (red: number) =>
      sharp({ create: { width: 8, height: 6, channels: 3, background: { r: red, g: 70, b: 130 } } })
        .jpeg({ quality: 80 })
        .toBuffer()
    let bytes = await jpeg(20)
    library.agentPreviews.get = async (id, revision) => ({
      photoId: id,
      revision,
      renderingIdentity: 'fixture',
      width: 8,
      height: 6,
      colorSpace: 'srgb',
      rendition: 'sRGB SDR rendition',
      mimeType: 'image/jpeg',
      quality: 80,
      byteLength: bytes.length,
      data: bytes.toString('base64'),
    })
    const inspect = 'irodori_inspect_agent_preset_source'
    const submit = 'irodori_draft_agent_preset'
    const reference = 'irodori_get_agent_preset_reference'
    const source = { photoId, expectedRevision }
    const base = await library.createPreset({
      name: 'Evening palette',
      source: { mode: 'photo', photoId, groups: ['color'] },
    })
    const settingsPreset = { presetId: base.id, expectedPresetRevision: base.revision }
    const draft = {
      ...source,
      name: 'Evening',
      instructions: 'Keep the highlights warm.',
      settingsPreset,
    }
    let { requestId } = await gate.begin(randomUUID(), 'review')
    const call = (name: string, args: Record<string, unknown>) =>
      client.callTool({ name, arguments: { requestId, ...args } })
    const schema = (await client.listTools()).tools.find(
      (tool) => tool.name === submit,
    )!.inputSchema
    const validate = new AjvJsonSchemaValidator().getValidator(schema as JsonSchemaType)
    expect(validate({ ...draft, requestId }).valid).toBe(true)
    expect((await call(submit, draft)).isError).toBe(true)
    const result = await call(inspect, source)
    expect(result.structuredContent).toMatchObject({
      ...source,
      rendition: 'sRGB SDR rendition',
      settings: { exposureEv: 0.5, maskStack: [{ id: maskId, light: { exposureEv: -0.2 } }] },
    })
    expect(result.structuredContent).not.toHaveProperty('data')
    expect(result.content).toContainEqual({
      type: 'image',
      mimeType: 'image/jpeg',
      data: bytes.toString('base64'),
    })
    for (const invalid of [{ data: 'injected' }, { includeSettings: true }, { save: 'yes' }]) {
      expect(validate({ ...draft, requestId, ...invalid }).valid).toBe(false)
      expect((await call(submit, { ...draft, ...invalid })).isError).toBe(true)
    }
    bytes = await jpeg(200)
    expect((await call(submit, { ...draft, save: true })).isError).toBe(true)
    expect(fixture.events.some((event) => event.agentPresetDraft)).toBe(false)
    expect((await call(inspect, source)).isError).not.toBe(true)
    expect((await call(submit, draft)).structuredContent).toEqual({ status: 'review' })
    expect(fixture.events.find((event) => event.agentPresetDraft)?.agentPresetDraft).toMatchObject({
      name: draft.name,
      instructions: draft.instructions,
      settingsPreset,
      includeReference: false,
      includeSettings: false,
      image: { ...source, data: bytes.toString('base64') },
    })
    expect((await call(submit, { ...draft, save: true })).isError).toBe(true)
    expect(library.listAgentPresets().total).toBe(0)
    requestId = (await gate.begin(randomUUID(), 'save')).requestId
    const save = {
      ...draft,
      save: true,
      includeReference: true,
      includeSettings: true,
      instructions: '夜"\n灯'.repeat(AGENT_PRESET_INSTRUCTIONS_LIMIT / 4),
    }
    expect(validate({ ...save, requestId }).valid).toBe(true)
    expect((await call(submit, save)).isError).toBe(true)
    await call(inspect, source)
    const saved = (await call(submit, save)).structuredContent
    expect(saved).toMatchObject({
      status: 'saved',
      preset: {
        instructions: save.instructions,
        source,
        settingsPreset: { presetId: base.id, status: 'current', groups: ['color'] },
      },
    })
    const preset = library.getAgentPreset(library.listAgentPresets().presets[0].id)
    const identity = { presetId: preset.id, expectedPresetRevision: preset.revision }
    requestId = (await gate.begin(randomUUID(), 'read')).requestId
    expect(
      (await call('irodori_get_agent_preset', { presetId: preset.id })).structuredContent,
    ).toEqual(preset)
    expect(preset.reference).not.toHaveProperty('data')
    const retained = await call(reference, identity)
    expect(retained.structuredContent).toMatchObject({ ...source, settings: { exposureEv: 0.5 } })
    expect(retained.structuredContent).not.toHaveProperty('data')
    expect(retained.structuredContent).not.toHaveProperty('settings.maskStack')
    expect(retained.content).toContainEqual({
      type: 'image',
      mimeType: 'image/jpeg',
      data: bytes.toString('base64'),
    })
    expect((await call(reference, { ...identity, expectedPresetRevision: 2 })).isError).toBe(true)
    expect((await library.getEdits(photoId)).revision).toBe(expectedRevision)
  } finally {
    gate.stop()
    await client.close()
    await endpoint.close()
    await fixture.close()
  }
})
