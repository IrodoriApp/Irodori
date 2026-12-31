import { expect, test } from '@playwright/test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import type { JsonSchemaType } from '@modelcontextprotocol/sdk/validation'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { startEditorEndpoint } from '../src/main/editor-endpoint'
import { agentDepthTools, agentPresetPhotoTools, agentRetouchTools } from '../src/main/agent/policy'
import { AgentRequestGate } from '../src/main/agent/request-gate'
import { readAgentPresentationContext } from '../src/main/agent/presentation-context'
import type { PhotoLibrary } from '../src/main/library'
import { editingGuidanceTopics, getEditingGuidance } from '../src/shared/agent-guidance'
import { SDR_TARGET } from '../src/shared/hdr'
import { inspectionHdrCapability } from '../src/shared/inspection'

for (const managed of [false, true])
  test(`${managed ? 'Console' : 'standalone'} guidance and presentation preserve schemas and request ownership`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'irodori-agent-guidance-'))
    const photoId = 'a'.repeat(64)
    let revision = 3
    let displayReads = 0
    const library = {
      getEdits: async () => ({ photoId, revision }),
      getEditingGuidance,
      getPhotoPresentationContext: (request: Parameters<typeof readAgentPresentationContext>[0]) =>
        readAgentPresentationContext(request, {
          currentRevision: async () => revision,
          readDisplayTarget: () => {
            displayReads++
            return SDR_TARGET
          },
          readPreviewDiagnostics: () => ({ loadingStage: 'idle', timings: {} }),
          inspectionHdr: inspectionHdrCapability,
        }),
    } as unknown as PhotoLibrary
    const gate = new AgentRequestGate(
      async () => ({
        workspace: 'editor',
        activePhotoId: photoId,
        selectedIds: [photoId],
        transient: { crop: false, saving: false },
      }),
      async () => revision,
      false,
    )
    const token = 'c'.repeat(64)
    const endpoint = await startEditorEndpoint(root, library, undefined, {
      agentGate: (value) => (value === token ? gate : undefined),
    })
    const connection = JSON.parse(await readFile(join(root, 'editor', 'connection.json'), 'utf8'))
    const client = new Client({ name: 'agent-guidance-test', version: '1' })
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [resolve('scripts/editor-mcp.mjs')],
      env: {
        ...(process.env as Record<string, string>),
        IRODORI_PROFILE: root,
        ...(managed ? { IRODORI_AGENT_CONNECTION: JSON.stringify({ ...connection, token }) } : {}),
      },
    })
    try {
      const request = managed ? await gate.begin(crypto.randomUUID(), 'guidance') : undefined
      await client.connect(transport)
      const call = (name: string, args: Record<string, unknown>) =>
        client.callTool({
          name,
          arguments: { ...args, ...(request ? { requestId: request.requestId } : {}) },
        })
      const listed = (await client.listTools()).tools
      const validator = new AjvJsonSchemaValidator()
      const consoleOnly = new Set<string>([
        ...agentDepthTools,
        ...agentRetouchTools,
        ...agentPresetPhotoTools,
      ])
      for (const name of agentPresetPhotoTools) {
        expect(listed.some((tool) => tool.name === name)).toBe(managed)
        if (!managed) {
          const response = await fetch(`http://127.0.0.1:${connection.port}/editor`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${connection.token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ operation: name, photoId, expectedRevision: revision }),
          })
          expect(response.status).toBe(400)
          expect((await response.json()).error).toContain('managed Irodori Console')
        }
      }
      expect(listed.some((tool) => tool.name === 'irodori_agent_accept_preset_attachment')).toBe(
        false,
      )
      const update = listed.find((tool) => tool.name === 'irodori_update_edits')!
      expect(Object.hasOwn(update.inputSchema.properties!, 'refineLinkedSettings')).toBe(managed)
      if (request) {
        const usePreset = listed.find((tool) => tool.name === 'irodori_use_agent_preset')!
        const validate = validator.getValidator(usePreset.inputSchema as JsonSchemaType)
        const target = { requestId: request.requestId, photoId, expectedRevision: revision }
        const base = listed.find((tool) => tool.name === 'irodori_apply_agent_preset_base')!
        const validateBase = validator.getValidator(base.inputSchema as JsonSchemaType)
        expect(validateBase(target).valid).toBe(true)
        expect(validateBase({ ...target, presetId: crypto.randomUUID() }).valid).toBe(false)
        expect(validateBase({ ...target, groups: ['color'] }).valid).toBe(false)
        expect(validateBase({ photoId, expectedRevision: revision }).valid).toBe(false)
        expect((await call(base.name, { photoId, expectedRevision: revision })).isError).toBe(true)
        expect(validate(target).valid).toBe(true)
        expect(validate({ ...target, name: 'Japan 2026' }).valid).toBe(true)
        for (const invalid of [
          { ...target, name: '' },
          { ...target, instructions: 'override' },
          { ...target, presetId: crypto.randomUUID() },
          { ...target, expectedRevision: -1 },
          { photoId, expectedRevision: revision },
        ])
          expect(validate(invalid).valid).toBe(false)
        expect(
          (
            await call('irodori_use_agent_preset', {
              ...target,
              name: 'Japan 2026',
              instructions: 'override',
            })
          ).isError,
        ).toBe(true)
      }
      for (const topic of editingGuidanceTopics)
        for (const example of getEditingGuidance({ topic }).examples) {
          const tool = listed.find((tool) => tool.name === example.tool)
          if (!managed && consoleOnly.has(example.tool)) {
            expect(tool, `${example.tool} must not be callable from standalone MCP`).toBeUndefined()
            continue
          }
          expect(tool, `${topic}: missing ${example.tool}`).toBeDefined()
          const valid = validator.getValidator(tool!.inputSchema as JsonSchemaType)({
            ...example.args,
            ...(request ? { requestId: request.requestId } : {}),
          })
          expect(valid.valid, `${topic}/${example.tool}: ${JSON.stringify(valid)}`).toBe(true)
        }
      const guidanceSchema = listed.find(
        (t) => t.name === 'irodori_get_editing_guidance',
      )!.inputSchema
      expect(guidanceSchema.properties?.topic).toEqual({ enum: [...editingGuidanceTopics] })
      expect(guidanceSchema.additionalProperties).toBe(false)
      expect(guidanceSchema.required).toEqual(managed ? ['topic', 'requestId'] : ['topic'])
      expect(listed.find((t) => t.name === 'irodori_get_photo_presentation_context')).toBeTruthy()
      for (const topic of editingGuidanceTopics) {
        const result = await call('irodori_get_editing_guidance', { topic })
        expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
        expect(result.structuredContent).toEqual(getEditingGuidance({ topic }))
      }
      expect((await call('irodori_get_editing_guidance', { topic: 'missing' })).isError).toBe(true)
      expect(
        (await call('irodori_get_editing_guidance', { topic: 'tone', extra: true })).isError,
      ).toBe(true)
      const args = { photoId, expectedRevision: 3 }
      const result = await call('irodori_get_photo_presentation_context', args)
      expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
      expect(result.structuredContent).toMatchObject({
        photoId,
        revision: 3,
        frame: { status: 'not-current' },
        workspaceTarget: { physicalOutputVerified: false },
        inspectionHdr: inspectionHdrCapability,
      })
      const reads = displayReads
      expect(
        (await call('irodori_get_photo_presentation_context', { ...args, extra: true })).isError,
      ).toBe(true)
      expect(displayReads).toBe(reads)
      if (managed) {
        expect(
          (
            await call('irodori_get_photo_presentation_context', {
              ...args,
              photoId: 'd'.repeat(64),
            })
          ).isError,
        ).toBe(true)
        expect(displayReads).toBe(reads)
        revision = 4
        expect((await call('irodori_get_photo_presentation_context', args)).isError).toBe(true)
        expect(displayReads).toBe(reads)
        gate.end()
        expect((await call('irodori_get_editing_guidance', { topic: 'tone' })).isError).toBe(true)
      } else {
        revision = 4
        expect((await call('irodori_get_photo_presentation_context', args)).isError).toBe(true)
      }
    } finally {
      await client.close()
      await transport.close()
      await endpoint.close()
      await rm(root, { recursive: true, force: true })
    }
  })
