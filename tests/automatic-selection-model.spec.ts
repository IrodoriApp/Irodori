import { expect, test } from '@playwright/test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { validateObjectSelectionRequest } from '../src/shared/object-selection'
import {
  automaticSelectionGraphs,
  loadAutomaticSelectionGraph,
} from '../src/main/object-selection/automatic-model'
import { sha256 } from '../src/main/object-selection/model'
import { backgroundCoverage } from '../src/main/object-selection/automatic-coverage'
import {
  SkyPrediction,
  skyClass,
  treeClass,
  prepareSkyInput,
} from '../src/main/object-selection/eomt'

test('background coverage inverts foreground logits and refuses unseparated predictions', () => {
  for (const uniform of [-4, 0, 4])
    expect(() => backgroundCoverage(new Float32Array(4).fill(uniform))).toThrow(
      /foreground subject and background could not be separated/,
    )
  const mask = backgroundCoverage(new Float32Array([-4, 0, 4]))
  expect(mask[0]).toBeGreaterThan(0.98)
  expect(mask[1]).toBe(0.5)
  expect(mask[2]).toBeLessThan(0.02)
})

test('sky prediction combines disconnected openings across views, keeping stronger competing labels', () => {
  const sky = new SkyPrediction()
  const view = new Float32Array(3 * 128 ** 2)
  expect(() => sky.mask()).toThrow(/No sky/)
  view.set([
    0.98,
    0.98,
    skyClass,
    0.3,
    0.9,
    treeClass,
    0.4,
    1,
    99,
    0.04,
    0.7,
    treeClass,
    0.6,
    0.6,
    skyClass,
  ])
  sky.addView(view)
  expect([...sky.mask().slice(0, 6)]).toEqual([1, 1, 0, 0, 0, 0])
  view.set([0, 0.98, 99, 0.01, 1, 99, 0.9, 0.9, skyClass, 0.2, 0.7, treeClass, 1, 1, skyClass])
  sky.addView(view)
  expect([...sky.mask().slice(0, 6)]).toEqual([1, 0, 0, 1, 1, 0])
  view[0] = Number.NaN
  expect(() => sky.addView(view)).toThrow(/projection/)
  expect(() => sky.addView(new Float32Array(3))).toThrow(/projection/)
})

test('sky colors require repeated support and recovery is restricted to trees', () => {
  const sky = new SkyPrediction()
  const guide = new Float32Array(3 * 128 ** 2).fill(0.25)
  sky.sky.fill(1, 0, 5)
  sky.winner.fill(skyClass, 0, 5)
  sky.winner[5] = treeClass
  sky.sky[5] = 0.005
  sky.sky[6] = 0.9
  sky.winner[6] = 99
  guide[4] = 1
  const { palette, region } = sky.foliage(guide)
  expect(palette).toEqual([[0.25, 0.25, 0.25, 0]])
  expect(region[5]).toBeCloseTo(0.5)
  expect(region[6]).toBe(0)
  expect(new SkyPrediction().foliage(guide).palette).toEqual([])
})

test('sky inputs preserve aspect, black padding and independent luminance normalization', async () => {
  for (const [w, h] of [
    [640, 320],
    [320, 640],
  ]) {
    const rgba = Buffer.alloc(w * h * 4, Buffer.from([197, 84, 38, 255]))
    const image = await prepareSkyInput(rgba, w, h)
    expect([image.width, image.height]).toEqual([w, h])
    for (const mono of [true, false]) {
      const packed = image.normalize(mono)
      expect(packed.length).toBe(3 * 640 * 640)
      const luma = 197 * 0.2126 + 84 * 0.7152 + 38 * 0.0722
      for (let c = 0; c < 3; c++) {
        const color = mono ? luma : [197, 84, 38][c]
        const scale = [0.229, 0.224, 0.225][c],
          offset = [0.485, 0.456, 0.406][c]
        const value = (i: number) => packed[c * 640 * 640 + i] * scale + offset
        expect(value((h - 1) * 640 + w - 1)).toBeCloseTo(color / 255, 6)
        expect(value(h < 640 ? h * 640 : w)).toBeCloseTo(0, 6)
      }
    }
  }
})

test('sky input composites transparent colors consistently across the resize boundary', async () => {
  for (const width of [639, 640, 641]) {
    for (const alpha of [0, 128, 255]) {
      const rgba = Buffer.alloc(width * 427 * 4, Buffer.from([197, 84, 38, alpha]))
      const image = await prepareSkyInput(rgba, width, 427)
      const packed = image.normalize(false)
      expect((packed[0] * 0.229 + 0.485) * 255).toBeCloseTo(Math.floor((197 * alpha) / 255), 4)
    }
  }
})

test('automatic modes omit guides, preserve the frozen destination, and refuse ambiguous requests', () => {
  const request = { photoId: 'a'.repeat(64), expectedRevision: 4, gridIdentity: 'b'.repeat(64) }
  for (const selection of ['sky', 'background'] as const) {
    expect(validateObjectSelectionRequest({ ...request, selection })).toEqual({
      ...request,
      selection,
      prompts: { positivePoints: [], negativePoints: [] },
    })
    expect(() =>
      validateObjectSelectionRequest({
        ...request,
        selection,
        prompts: { positivePoints: [[0.5, 0.5]], negativePoints: [] },
      }),
    ).toThrow(/does not take object guides/)
  }
  expect(() => validateObjectSelectionRequest(request)).toThrow(/box or positive point/)
  expect(() => validateObjectSelectionRequest({ ...request, selection: 'anything' })).toThrow(
    /sky or background/,
  )
})

test('both pinned offline graphs reconstruct without network or research paths', async () => {
  for (const name of ['sky', 'background'] as const) {
    const graph = await loadAutomaticSelectionGraph(resolve('assets/app/object-selection'), name)
    expect(graph.byteLength).toBe(automaticSelectionGraphs[name].bytes)
    expect(sha256(graph)).toBe(automaticSelectionGraphs[name].sha256)
  }
})

test('damaged automatic model chunks are refused before inference', async () => {
  const root = await mkdtemp(join(tmpdir(), 'irodori-automatic-integrity-'))
  try {
    const { mkdir } = await import('node:fs/promises')
    await mkdir(join(root, 'automatic'))
    const manifest = JSON.parse(
      await readFile('assets/app/object-selection/automatic/manifest.json', 'utf8'),
    )
    const component = manifest.components.find((entry: { name: string }) => entry.name === 'sky')
    await writeFile(join(root, 'automatic/manifest.json'), JSON.stringify(manifest))
    await writeFile(join(root, 'automatic', component.parts[0].file), 'damaged')
    await expect(loadAutomaticSelectionGraph(root, 'sky')).rejects.toThrow(/chunk is damaged/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
