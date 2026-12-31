import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import sharp from 'sharp'
import { test, expect } from './electron.fixture'
import { importPhotos } from './import.helpers'
import { hdrJpegFixture } from './hdr-jpeg.helpers'
import { defaultExportOptions } from '../src/shared/export'
import type { InspectionResult, PreviewContext } from '../src/shared/inspection'

type Block = { type: string; text?: string; data?: string; mimeType?: string }
function inspectionClient(userDataDir: string) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve('out/main/editor-mcp.js')],
    env: { ...(process.env as Record<string, string>), IRODORI_PROFILE: userDataDir },
  })
  return { client: new Client({ name: 'native-inspection-gpu-test', version: '1' }), transport }
}

for (const source of ['raster', 'raw', 'authored-hdr'] as const) {
  test(`${source}: native PNG regions and matched neutral pairs preserve full-frame filtering and geometry`, async ({
    irodori,
  }, info) => {
    test.setTimeout(300000)
    const { app, page } = irodori
    let path: string
    if (source === 'authored-hdr') {
      const directory = info.outputPath('authored')
      await mkdir(directory, { recursive: true })
      path = (await hdrJpegFixture(directory)).path
    } else
      path = resolve(
        source === 'raw' ? 'tests/fixtures/sony-zv1.ARW' : 'tests/fixtures/photos/alpine-lake.jpg',
      )
    await importPhotos(app, page, [path], false, 'keyboard')
    const photo = (await page.evaluate(() => window.irodori.listPhotos())).photos[0]
    await page.evaluate(async (id) => {
      await window.irodori.updateEdits(
        id,
        {
          exposureEv: 0.5,
          curves: {
            master: [
              { input: 0, output: 0 },
              { input: 0.3, output: 0.4 },
              { input: 1, output: 1 },
            ],
          },
          crop: {
            ...{
              version: 1 as const,
              quarterTurns: 2 as const,
              angle: 0,
              centerX: 0.5,
              centerY: 0.5,
              width: 0.25,
              height: 0.25,
              aspectRatio: null,
            },
          },
          detailSharpening: { version: 1, amount: 20, radius: 1, threshold: 30 },
        },
        0,
      )
    }, photo.id)
    const { client, transport } = inspectionClient(irodori.userDataDir)
    try {
      await client.connect(transport)
      const ctx = await client.callTool(
        {
          name: 'irodori_get_preview_context',
          arguments: { photoId: photo.id, expectedRevision: 1 },
        },
        undefined,
        { timeout: 240000 },
      )
      expect(ctx.isError, JSON.stringify(ctx.content)).not.toBe(true)
      const context = ctx.structuredContent as unknown as PreviewContext
      const request = async (inspection: Record<string, unknown>) => {
        const response = await client.callTool(
          {
            name: 'irodori_get_photo_preview',
            arguments: { photoId: photo.id, expectedRevision: 1, inspection },
          },
          undefined,
          { timeout: 240000 },
        )
        expect(response.isError, JSON.stringify(response.content)).not.toBe(true)
        return {
          result: response.structuredContent as unknown as InspectionResult,
          blocks: response.content as Block[],
        }
      }
      const all = await request({ resolutionPercent: 100, encoding: { format: 'png' } })
      const full = all.blocks.find((b) => b.type === 'image')!
      expect(await sharp(Buffer.from(full.data!, 'base64')).metadata()).toMatchObject({
        format: 'png',
        width: context.width,
        height: context.height,
      })
      const region = {
        units: 'pixels',
        gridIdentity: context.gridIdentity,
        x: 3,
        y: 2,
        width: Math.min(128, context.width - 3),
        height: Math.min(96, context.height - 2),
      }
      const pair = await request({
        region,
        resolutionPercent: 100,
        encoding: { format: 'png' },
        comparison: 'pair',
      })
      expect(pair.result.members.map((m) => m.label)).toEqual(['before', 'after'])
      expect(
        pair.result.members.every(
          (m) => m.effectiveRendition === 'sdr' && m.native === 'photo-native',
        ),
      ).toBe(true)
      const blocks = pair.blocks.filter((b) => b.type === 'image')
      expect(blocks).toHaveLength(2)
      const expected = await sharp(Buffer.from(full.data!, 'base64'))
        .extract({ left: region.x, top: region.y, width: region.width, height: region.height })
        .removeAlpha()
        .raw()
        .toBuffer()
      const after = await sharp(Buffer.from(blocks[1].data!, 'base64'))
        .removeAlpha()
        .raw()
        .toBuffer()
      expect(after.equals(expected)).toBe(true)
      expect(blocks[0].data).not.toBe(blocks[1].data)
      const compressed = await request({
        region,
        resolutionPercent: 50,
        encoding: { format: 'jpeg', quality: 13 },
      })
      expect(compressed.result.members[0]).toMatchObject({
        width: Math.round(region.width / 2),
        height: Math.round(region.height / 2),
        encoding: { quality: 13, lossless: false },
      })
      const hdr = await client.callTool({
        name: 'irodori_get_photo_preview',
        arguments: { photoId: photo.id, expectedRevision: 1, inspection: { hdr: true } },
      })
      expect(hdr.isError).toBe(true)
      if (source === 'raster') {
        const refused = await client.callTool({
          name: 'irodori_get_photo_preview',
          arguments: { photoId: photo.id, expectedRevision: 1, inspection: { hdrView: 'overlay' } },
        })
        expect(refused.isError).toBe(true)
        expect(JSON.stringify(refused.content)).toContain('HDR review requires an HDR source')
      } else if (source === 'raw') {
        const review = await request({ region, hdrView: 'highlights', encoding: { format: 'png' } })
        expect(review.result.members[0]).toMatchObject({
          revision: 1,
          sourceDynamicRange: 'hdr',
          effectiveRendition: 'sdr',
          hdrReview: { view: 'highlights', nativePixels: region.width * region.height },
        })
        expect(review.blocks.find((block) => block.type === 'image')!.data).not.toBe(blocks[1].data)
      }
      // A 180-degree rotation preserves dimensions but invalidates all prior coordinates.
      await page.evaluate(
        (id) =>
          window.irodori.updateEdits(
            id,
            {
              crop: {
                version: 1,
                quarterTurns: 0,
                angle: 0,
                centerX: 0.5,
                centerY: 0.5,
                width: 0.25,
                height: 0.25,
                aspectRatio: null,
              },
            },
            1,
          ),
        photo.id,
      )
      const stale = await client.callTool(
        {
          name: 'irodori_get_photo_preview',
          arguments: { photoId: photo.id, expectedRevision: 2, inspection: { region } },
        },
        undefined,
        { timeout: 240000 },
      )
      expect(stale.isError).toBe(true)
      expect(JSON.stringify(stale.content)).toContain('grid changed')
    } finally {
      await client.close()
      await transport.close()
    }
  })
}

test('Console can review HDR brightness through a Texture mask and decoded HDR proof', async ({
  irodori,
}, info) => {
  test.setTimeout(180000)
  const { app, page, userDataDir } = irodori
  const directory = info.outputPath('hdr-review')
  await mkdir(directory, { recursive: true })
  const chart = await hdrJpegFixture(directory)
  await importPhotos(app, page, [chart.path], false, 'keyboard')
  const { id: photoId } = (await page.evaluate(() => window.irodori.listPhotos())).photos[0]
  const { client, transport } = inspectionClient(userDataDir)
  const call = async (name: string, args: Record<string, unknown>) => {
    const reply = CallToolResultSchema.parse(
      await client.callTool({ name, arguments: args }, undefined, { timeout: 120000 }),
    )
    expect(reply.isError, JSON.stringify(reply.content).slice(0, 512)).not.toBe(true)
    return reply
  }
  try {
    await client.connect(transport)
    // The HDR patch is 4× reference white while the independent SDR primary is gray code 240.
    const id = crypto.randomUUID()
    await call('irodori_mutate_masks', {
      photoId,
      expectedRevision: 0,
      maskMutation: {
        operations: [
          {
            kind: 'create',
            id,
            name: 'Dim patch center',
            gradient: {
              kind: 'radial',
              center: { x: 226 / chart.width, y: 35 / chart.height },
              radiusX: 12 / chart.width,
              radiusY: 16 / chart.height,
              rotation: 0,
              feather: 0,
            },
          },
          { kind: 'update', id, texture: 25, light: { exposureEv: -3 } },
        ],
      },
    })
    const args = { photoId, expectedRevision: 1 }
    const context = await call('irodori_get_preview_context', args)
    const region = {
      units: 'pixels',
      gridIdentity: context.structuredContent!.gridIdentity,
      x: 210,
      y: 5,
      width: 32,
      height: 60,
    }
    const overlay = await call('irodori_get_photo_preview', {
      ...args,
      inspection: { region, hdrView: 'overlay', comparison: 'pair', resolutionPercent: 50 },
    })
    // Count native pixel centers independently. The 16 × 30 transfer must not shrink the counts.
    let bright = 0
    const marked = new Uint8Array(16 * 30)
    for (let y = 0; y < region.height; y++)
      for (let x = 0; x < region.width; x++)
        if (((x + 0.5 - 16) / 12) ** 2 + ((y + 0.5 - 30) / 16) ** 2 > 1) {
          bright++
          marked[Math.floor(y / 2) * 16 + Math.floor(x / 2)] = 1
        }
    const images = overlay.content.filter((part) => part.type === 'image')
    expect(images).toHaveLength(2)
    const members = (overlay.structuredContent as unknown as InspectionResult).members
    for (const [index, count] of [1920, bright].entries()) {
      expect(members[index]).toMatchObject({
        label: index === 0 ? 'before' : 'after',
        revision: 1,
        width: 16,
        height: 30,
        mimeType: 'image/png',
        effectiveRendition: 'sdr',
        hdrReview: {
          view: 'overlay',
          domain: 'rendered-hdr',
          referenceWhite: 1,
          nativePixels: 1920,
          aboveWhite: count,
          above2x: count,
          above8x: 0,
        },
      })
      expect(members[index].hdrReview!.peakWhite).toBeCloseTo(4, 0)
      const pixels = await sharp(Buffer.from(images[index].data, 'base64'))
        .removeAlpha()
        .raw()
        .toBuffer()
      // The strongest event in each 2 × 2 block must remain yellow or orange.
      const actual = Uint8Array.from(marked, (_, i) =>
        Number(pixels[3 * i] > pixels[3 * i + 2] + 50),
      )
      expect(actual).toEqual(index === 0 ? new Uint8Array(marked.length).fill(1) : marked)
    }
    const map = await call('irodori_get_photo_preview', {
      ...args,
      inspection: { region, hdrView: 'overlay', clippingTarget: 'p3-2x', resolutionPercent: 50 },
    })
    const mapped = (map.structuredContent as unknown as InspectionResult).members[0].hdrReview!
    expect(mapped.clipping).toMatchObject({
      target: 'p3-2x',
      clipped: bright,
      exceedingHeadroom: bright,
    })
    expect(mapped.simulations![0]).toMatchObject({ target: 'p3-2x', clipped: bright })
    expect(mapped.simulations![2].clipped).toBe(0)
    expect(mapped.region!.percentilesWhite).toMatchObject({ p05: 0.5, p95: 4 })
    expect(mapped.region!.localContrast).toBeGreaterThan(0)
    expect(mapped.display).toBeUndefined()
    const warning = map.content.find((part) => part.type === 'image')!
    const warningPixels = await sharp(Buffer.from(warning.data, 'base64'))
      .removeAlpha()
      .raw()
      .toBuffer()
    expect(
      Uint8Array.from(marked, (_, i) =>
        Number(
          warningPixels[i * 3] === 255 &&
            warningPixels[i * 3 + 1] === 0 &&
            warningPixels[i * 3 + 2] === 0,
        ),
      ),
    ).toEqual(marked)
    // Sample the masked center first, then an earlier row outside it. Both lie on
    // the same 4× patch, so the local −3 EV treatment accounts for the difference.
    const points = [
      { x: 226, y: 35 },
      { x: 210, y: 5 },
    ]
    const sampled = await call('irodori_get_photo_preview', {
      ...args,
      inspection: {
        region,
        hdrView: 'highlights',
        resolutionPercent: 50,
        hdrSpots: { gridIdentity: region.gridIdentity, points },
      },
    })
    const [member] = (sampled.structuredContent as unknown as InspectionResult).members
    expect(member).toMatchObject({ width: 16, height: 30, hdrReview: { spots: points } })
    expect(member.hdrReview).not.toHaveProperty('display')
    for (const [index, level] of [0.5, 4].entries()) {
      const spot = member.hdrReview!.spots![index]
      expect(spot).not.toHaveProperty('output')
      expect(spot.rgb).toHaveLength(3)
      for (const channel of [...spot.rgb, spot.relativeLuminance])
        expect(Math.abs(channel - level)).toBeLessThan(level * 0.05)
      expect(spot.stopsAboveReferenceWhite).toBeCloseTo(Math.log2(spot.relativeLuminance), 6)
    }
    const prepared = await call('irodori_prepare_export', { ids: [photoId] })
    const preparationId = prepared.structuredContent!.id
    try {
      const proof = await call('irodori_get_output_proof', {
        photoId,
        preparationId,
        proofToken: crypto.randomUUID(),
        options: { ...defaultExportOptions, output: 'hdr', quality: 100, metadata: 'none' },
        inspection: {
          region,
          hdrView: '-3ev',
          encoding: { format: 'png' },
          resolutionPercent: 100,
        },
      })
      expect(proof.structuredContent).toMatchObject({
        export: { output: 'hdr' },
        members: [
          {
            native: 'export-native',
            width: 32,
            height: 60,
            hdrReview: { view: '-3ev', domain: 'decoded-hdr-export', nativePixels: 1920 },
          },
        ],
      })
      const image = proof.content.find((part) => part.type === 'image')!
      const pixels = await sharp(Buffer.from(image.data, 'base64')).removeAlpha().raw().toBuffer()
      // At −3 EV, 4× white maps to sRGB code 188. Using the decoded SDR primary would give <100.
      expect(Math.abs(pixels[0] - 188)).toBeLessThan(8)
      expect(Math.abs(pixels[(30 * 32 + 16) * 3] - 71)).toBeLessThan(8)

      for (const format of ['jpeg', 'heic'] as const) {
        const review = await call('irodori_get_output_proof', {
          photoId,
          preparationId,
          proofToken: crypto.randomUUID(),
          options: {
            ...defaultExportOptions,
            format,
            output: 'auto',
            quality: 100,
            metadata: 'none',
          },
          inspection: {
            region,
            hdrView: 'highlights',
            encoding: { format: 'png' },
            resolutionPercent: 50,
          },
        })
        const pair = { label: 'after', width: 16, height: 30, native: 'export-native', revision: 1 }
        expect(review.structuredContent).toMatchObject({
          export: { format, output: 'hdr' },
          members: [
            {
              ...pair,
              proofRendition: 'hdr-highlights',
              hdrReview: { view: 'highlights', domain: 'decoded-hdr-export', nativePixels: 1920 },
            },
            { ...pair, proofRendition: 'sdr-primary' },
          ],
        })
        expect(review.content.map(({ type }) => type)).toEqual(['text', 'image', 'text', 'image'])
        for (const [i, role] of ['hdr-highlights', 'sdr-primary'].entries()) {
          const label = review.content[2 * i],
            image = review.content[2 * i + 1]
          expect(label.type === 'text' && JSON.parse(label.text)).toMatchObject({
            ...pair,
            proofRendition: role,
          })
          expect(image.type === 'image' && image.mimeType).toBe('image/png')
          if (image.type === 'image') {
            const rgb = await sharp(Buffer.from(image.data, 'base64'))
              .removeAlpha()
              .raw()
              .toBuffer()
            // Both images must show the masked center in the same part of this nonzero crop.
            expect(rgb[0]).toBeGreaterThan(rgb[(15 * 16 + 8) * 3] + 45)
          }
        }
      }
    } finally {
      await call('irodori_dispose_export_preparation', { preparationId })
    }
    expect(await page.evaluate((id) => window.irodori.getEdits(id), photoId)).toMatchObject({
      revision: 1,
      settings: { maskStack: [{ texture: 25, light: { exposureEv: -3 } }] },
    })
  } finally {
    await client.close()
    await transport.close()
  }
})

test('merge source regions retain mask coordinates, curves and denoise/sharpening context across ROI edges', async () => {
  const { mkdtemp, lstat, rm } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const { AgentPhotoPreviews } = await import('../src/main/agent/photo-previews')
  const { syntheticExportSource } = await import('./export.helpers')
  const { identity } = await import('../src/main/export/files')
  const { cropAdmission } = await import('./crop-frame.helpers')
  const { WorkScheduler } = await import('../src/main/work-scheduler')
  const { ExportProcess } = await import('../src/main/export/process')
  const { neutralMaskEdge, neutralMaskColor, neutralMaskLight } =
    await import('../src/shared/masks')
  const { identityMaskGeometry } = await import('../src/shared/mask-geometry')
  const root = await mkdtemp(join(tmpdir(), 'irodori-inspection-merge-'))
  const source = await syntheticExportSource(root, 128, 96, (x, y) => [
    0.2 + (Math.sin(x * y) + 1) * 0.1,
    x < 64 ? 0.2 : 0.8,
    0.1 + y / 96,
  ])
  source.identity = identity(await lstat(source.path))
  source.processing.metadata.mergeMaster = {
    asset: source.processing.workingAsset!.hdr!,
    recipe: {} as import('../src/shared/merge').MergeRecipe,
  }
  // Exercise a terminal IPC payload above the pipe buffer size, as real RAW lens grids do.
  const mapping = {
    ...identityMaskGeometry(128, 96),
    correction: {
      width: 128,
      height: 96,
      left: 0,
      top: 0,
      distortion: Array.from({ length: 4096 }, (_, i) => 1 + Math.sin(i) * 1e-5),
    },
  }
  source.processing.workingAsset!.maskGeometry = mapping
  source.processing.workingAsset!.hdr!.maskGeometry = mapping
  expect(Buffer.byteLength(JSON.stringify(mapping))).toBeGreaterThan(65536)
  source.processing.crop = {
    version: 1,
    quarterTurns: 2,
    angle: 0,
    centerX: 0.5,
    centerY: 0.5,
    width: 0.75,
    height: 0.75,
    aspectRatio: null,
  }
  source.processing.adjustments = {
    ...source.processing.adjustments!,
    curves: {
      version: 1,
      master: [
        { input: 0, output: 0 },
        { input: 0.3, output: 0.45 },
        { input: 1, output: 1 },
      ],
      red: [
        { input: 0, output: 0 },
        { input: 1, output: 1 },
      ],
      green: [
        { input: 0, output: 0 },
        { input: 1, output: 1 },
      ],
      blue: [
        { input: 0, output: 0 },
        { input: 1, output: 1 },
      ],
    },
    localMasks: [
      {
        id: '00000000-0000-4000-8000-000000000001',
        name: 'Region light',
        enabled: true,
        inverted: false,
        head: null,
        edge: { ...neutralMaskEdge },
        color: { ...neutralMaskColor },
        light: { ...neutralMaskLight, exposureEv: 1 },
        strokes: [{ mode: 'add', radius: 0.25, feather: 0.5, points: [{ x: 0.4, y: 0.6 }] }],
      },
    ],
  }
  source.processing.noiseReduction = { version: 1, luminance: 10, chroma: 10 }
  source.processing.detailSharpening = { version: 1, amount: 30, radius: 1, threshold: 20 }
  const previews = new AgentPhotoPreviews(
    root,
    async () => source,
    async () => 4,
    async () => undefined,
    async () => cropAdmission(),
    new WorkScheduler(),
    new ExportProcess(resolve('out/main/export-worker.js'), resolve('out/main/preview-worker.js')),
  )
  try {
    const context = await previews.context(source.photo.id, 4)
    const full = await previews.inspect(source.photo.id, 4, {
      resolutionPercent: 100,
      encoding: { format: 'png' },
    })
    const region = {
      units: 'pixels' as const,
      gridIdentity: context.gridIdentity,
      x: 20,
      y: 19,
      width: 40,
      height: 31,
    }
    const pair = await previews.inspect(source.photo.id, 4, {
      region,
      resolutionPercent: 100,
      encoding: { format: 'png' },
      comparison: 'pair',
    })
    const expected = await sharp(Buffer.from(full.members[0].data, 'base64'))
      .extract({ left: region.x, top: region.y, width: region.width, height: region.height })
      .removeAlpha()
      .raw()
      .toBuffer()
    const actual = await sharp(Buffer.from(pair.members[1].data, 'base64'))
      .removeAlpha()
      .raw()
      .toBuffer()
    expect(actual.equals(expected)).toBe(true)
    expect(pair.members[0].data).not.toEqual(pair.members[1].data)
    expect(pair.members[0].comparison).toBe('neutral rendition derived from current revision')
    const reduced = await previews.inspect(source.photo.id, 4, {
      hdrView: '-2ev',
      resolutionPercent: 50,
      encoding: { format: 'png' },
    })
    expect(reduced.members[0]).toMatchObject({
      width: 48,
      height: 36,
      hdrReview: { view: '-2ev', nativePixels: 96 * 72, domain: 'rendered-hdr' },
    })
    const map = await previews.inspect(source.photo.id, 4, {
      hdrView: 'overlay',
      clippingTarget: 'p3-4x',
    })
    const measured = map.members[0].hdrReview!
    expect(measured.clipping?.clipped).toBe(reduced.members[0].hdrReview!.simulations![1].clipped)
    expect(measured.region).toEqual(reduced.members[0].hdrReview!.region)
  } finally {
    await previews.close()
    await rm(root, { recursive: true, force: true })
  }
})
