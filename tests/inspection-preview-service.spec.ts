import { test, expect } from '@playwright/test'
import { mkdtemp, rm, readFile, writeFile, lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AgentPhotoPreviews } from '../src/main/agent/photo-previews'
import { syntheticExportSource, sha } from './export.helpers'
import { identity } from '../src/main/export/files'
import { cropAdmission } from './crop-frame.helpers'
import { WorkScheduler } from '../src/main/work-scheduler'
import type { ExportRenderJob, ExportRenderResult } from '../src/main/export/types'
import { inspectionHdrCapability } from '../src/shared/inspection'
import type { AgentPresentationContext } from '../src/shared/agent-presentation'

async function fixture(
  render: (job: ExportRenderJob, signal: AbortSignal) => Promise<ExportRenderResult>,
  presentation?: (id: string, revision: number) => Promise<AgentPresentationContext>,
) {
  const root = await mkdtemp(join(tmpdir(), 'irodori-inspection-'))
  const source = await syntheticExportSource(root, 32, 24, (x, y) => [x / 32, y / 24, 0.3])
  source.identity = identity(await lstat(source.path))
  let revision = source.processing.revision
  const previews = new AgentPhotoPreviews(
    root,
    async () => source,
    async () => revision,
    async () => undefined,
    async () => cropAdmission(),
    new WorkScheduler(),
    { render },
    presentation,
  )
  return {
    root,
    source,
    previews,
    change: () => {
      revision++
    },
    close: async () => {
      await previews.close()
      await rm(root, { recursive: true, force: true })
    },
  }
}

test('matched members share frozen coordinates/encoding and neutral Before with sequential rendering', async () => {
  const jobs: ExportRenderJob[] = []
  const f = await fixture(async (job) => {
    jobs.push(job)
    const bytes = Buffer.from(`image-${jobs.length}`),
      path = join(job.directory, 'output.png')
    await writeFile(path, bytes)
    return { path, sha256: sha(bytes), geometry: { width: 12, height: 10 } }
  })
  try {
    const context = await f.previews.context(f.source.photo.id, 4)
    const result = await f.previews.inspect(f.source.photo.id, 4, {
      region: {
        units: 'pixels',
        x: 3,
        y: 4,
        width: 12,
        height: 10,
        gridIdentity: context.gridIdentity,
      },
      resolutionPercent: 100,
      encoding: { format: 'png' },
      comparison: 'pair',
    })
    expect(result.members.map((m) => m.label)).toEqual(['before', 'after'])
    expect(
      result.members.every(
        (m) =>
          m.width === 12 &&
          m.height === 10 &&
          m.native === 'photo-native' &&
          m.effectiveRendition === 'sdr',
      ),
    ).toBe(true)
    expect(jobs[0].source.processing.adjustments?.exposureEv).toBe(0)
    expect(jobs[0].inspection).toEqual(jobs[1].inspection)
    expect(jobs[0].options).toEqual(jobs[1].options)
    expect(await readdir(join(f.root, 'cache', 'agent-previews'))).toEqual([])
  } finally {
    await f.close()
  }
})

test('oversize is an explicit refusal with no retry or quality reduction; stale pairs publish nothing', async () => {
  let count = 0
  const f = await fixture(async (job) => {
    count++
    const path = join(job.directory, 'output.jpg'),
      bytes = Buffer.alloc(8 * 1024 ** 2 + 1)
    await writeFile(path, bytes)
    return { path, sha256: sha(bytes), geometry: { width: 32, height: 24 } }
  })
  try {
    await expect(
      f.previews.inspect(f.source.photo.id, 4, { resolutionPercent: 100 }),
    ).rejects.toThrow('exceeds 8 MiB')
    expect(count).toBe(1)
    await expect(f.previews.inspect(f.source.photo.id, 4, { hdr: true })).rejects.toThrow(
      'no client/version/model/transport',
    )
    expect(count).toBe(1)
    expect(await readdir(join(f.root, 'cache', 'agent-previews'))).toEqual([])
  } finally {
    await f.close()
  }
  const g = await fixture(async (job) => {
    const path = join(job.directory, 'output.jpg'),
      bytes = await readFile(g.source.path)
    await writeFile(path, bytes)
    g.change()
    return { path, sha256: sha(bytes), geometry: { width: 32, height: 24 } }
  })
  try {
    await expect(
      g.previews.inspect(g.source.photo.id, 4, { comparison: 'pair', resolutionPercent: 100 }),
    ).rejects.toThrow('revision changed')
  } finally {
    await g.close()
  }
})

test('spot projection distinguishes luminance, channel clipping and gamut and refuses stale displays', async () => {
  let generation = 9,
    changed = false,
    presented = true,
    renders = 0
  const f = await fixture(
    async (job) => {
      renders++
      if (changed) generation++
      const bytes = Buffer.from('spot review')
      const path = join(job.directory, 'output.png')
      await writeFile(path, bytes)
      return {
        path,
        sha256: sha(bytes),
        geometry: { width: 32, height: 24 },
        hdrReview: {
          view: 'overlay',
          domain: 'rendered-hdr',
          description: 'Test',
          referenceWhite: 1,
          nativePixels: 768,
          aboveWhite: 2,
          above2x: 1,
          above4x: 0,
          above8x: 0,
          peakWhite: 4,
          spots: [
            { x: 0, y: 0, rgb: [4, 4, 4], relativeLuminance: 4, stopsAboveReferenceWhite: 2 },
            {
              x: 1,
              y: 0,
              rgb: [3, 0, 0],
              relativeLuminance: 0.7881,
              stopsAboveReferenceWhite: Math.log2(0.7881),
            },
            { x: 2, y: 0, rgb: [2, 2, 2], relativeLuminance: 2, stopsAboveReferenceWhite: 1 },
          ],
        },
      }
    },
    async (photoId, revision) => ({
      photoId,
      revision,
      inspectionHdr: inspectionHdrCapability,
      workspaceTarget: {
        targetGeneration: generation,
        requestedPreference: 'auto',
        mode: 'hdr',
        colorSpace: 'display-p3',
        peak: 2,
        headroom: 2,
        physicalOutputVerified: false,
        reason: '',
      },
      frame: presented
        ? { status: 'presented', mode: 'hdr', backend: 'webgpu-hdr', reason: '' }
        : { status: 'not-current' },
    }),
  )
  try {
    const id = f.source.photo.id
    const { gridIdentity } = await f.previews.context(id, 4)
    const points = [0, 1, 2].map((x) => ({ x, y: 0 }))
    const hdrSpots = { gridIdentity, points, targetGeneration: generation }
    const options = { hdrView: 'overlay', hdrSpots } as const
    await expect(
      f.previews.inspect(id, 4, {
        ...options,
        hdrSpots: { ...hdrSpots, gridIdentity: 'b'.repeat(64) },
      }),
    ).rejects.toThrow('grid changed')
    await expect(
      f.previews.inspect(id, 4, {
        ...options,
        region: { units: 'pixels', gridIdentity, x: 1, y: 0, width: 5, height: 4 },
      }),
    ).rejects.toThrow('inside')
    presented = false
    await expect(f.previews.inspect(id, 4, options)).rejects.toThrow('presented HDR frame')
    expect(renders).toBe(0)
    presented = true
    const result = await f.previews.inspect(id, 4, options)
    const outputs = result.members[0].hdrReview!.spots!.map((spot) => spot.output)
    expect(outputs).toMatchObject([
      { rgb: [2, 2, 2], clipped: true, exceedsHeadroom: true, gamutLimited: false },
      { clipped: true, exceedsHeadroom: false, gamutLimited: true },
      { clipped: false, exceedsHeadroom: false, gamutLimited: false },
    ])
    changed = true
    await expect(f.previews.inspect(id, 4, options)).rejects.toThrow('presented HDR frame')
    expect(renders).toBe(2)
    expect(await readdir(join(f.root, 'cache', 'agent-previews'))).toEqual([])
  } finally {
    await f.close()
  }
})

test('cancelling an active photo inspection drains rendering before removing its disposable assets', async () => {
  let started = false,
    drained = false
  const f = await fixture(async (job, signal) => {
    started = true
    await writeFile(join(job.directory, 'partial.png'), 'in-flight encoder')
    try {
      return await new Promise<never>((_resolve, reject) => {
        const abort = () => reject(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
        if (signal.aborted) abort()
      })
    } finally {
      drained = true
    }
  })
  const controller = new AbortController()
  try {
    const work = f.previews.inspect(
      f.source.photo.id,
      4,
      { resolutionPercent: 100, encoding: { format: 'png' } },
      controller.signal,
    )
    void work.catch(() => {})
    await expect.poll(() => started).toBe(true)
    controller.abort(new Error('Inspection cancelled by client.'))
    await expect(work).rejects.toThrow('cancelled by client')
    expect(drained).toBe(true)
    expect(await readdir(join(f.root, 'cache', 'agent-previews'))).toEqual([])
    expect(await readFile(f.source.path)).not.toHaveLength(0)
  } finally {
    await f.close()
  }
})
