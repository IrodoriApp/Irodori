import { expect, test } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import sharp from 'sharp'
import baseline from '../assets/tests/references/sky-study/baseline.json' with { type: 'json' }
import probes from '../assets/tests/references/sky-study/probes.json' with { type: 'json' }
import { ObjectSelectionProcess } from '../src/main/object-selection/process'
import { sha256 } from '../src/main/object-selection/model'

// Guard both sides of the boundary. The original model filled two additional
// blue openings by also painting most of the fine structure in that canopy.
const minimum: Record<string, number> = {
  'needles/blue-openings': 11,
  'needles/needle-gaps': 21,
  'needles/needles': 16,
  'needles/branches': 15,
  'needles/leaves': 9,
  'sunset/silhouettes': 13,
  'storm/branch-gaps': 9,
}

test('native Select Sky preserves openings and fine foreground without selecting reflections or sky-free photos', async () => {
  test.setTimeout(180000)
  const info = test.info()
  const runtime = new ObjectSelectionProcess({
    workerPath: resolve('out/main/object-selection-worker.js'),
    modelDirectory: resolve('out/main/object-selection-model'),
  })
  const results: Record<string, { accepted: number; mean: number }> = {}
  const previous: Record<string, { groups: Record<string, { accepted: number }> }> = baseline.scenes
  expect(probes.scenes.map((s) => s.id)).toEqual(Object.keys(previous))
  try {
    for (const scene of probes.scenes) {
      const original = await readFile(scene.file)
      expect(sha256(original), scene.file).toBe(scene.sha256)
      const { data, info: image } = await sharp(original)
        .rotate()
        .toColourspace('srgb')
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true })
      const { width, height } = scene
      expect(image).toMatchObject({ width, height, channels: 4 })
      const path = info.outputPath('source.rgba')
      await writeFile(path, data)
      const source = { path, key: sha256(data), width, height, format: 'rgba8' as const }
      const output = info.outputPath(scene.id + '.png')
      const pending = runtime.run(
        source,
        { key: source.key },
        output,
        new AbortController().signal,
        'sky',
      )
      const negative = scene.groups.every((group) => group.expected === 'foreground')
      let mask: Buffer | undefined
      if (negative) {
        await expect(pending, scene.id).rejects.toThrow(/No sky was found/)
        await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' })
      } else {
        const result = await pending
        expect(result).toMatchObject({ key: source.key, width, height })
        expect(result.modelIdentity).toContain('eomt')
        mask = await sharp(result.path).toColourspace('b-w').raw().toBuffer()
        expect(mask.length).toBe(width * height)
      }
      expect(scene.groups.map((g) => g.id)).toEqual(Object.keys(previous[scene.id].groups))
      for (const { id, points, radius, expected } of scene.groups) {
        const name = scene.id + '/' + id
        const samples = points.map(([x, y]) => {
          if (!mask) return 0
          let total = 0
          for (let row = y - radius; row <= y + radius; row++)
            for (let col = x - radius; col <= x + radius; col++) total += mask[row * width + col]
          return total / (2 * radius + 1) ** 2
        })
        const accepted = samples.filter((value) =>
          expected === 'sky' ? value > 200 : value < 50,
        ).length
        const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length
        results[name] = { accepted, mean: Number(mean.toFixed(2)) }
        expect
          .soft(accepted, name)
          .toBeGreaterThanOrEqual(minimum[name] ?? previous[scene.id].groups[id].accepted)
      }
    }
  } finally {
    await runtime.close()
    await writeFile(info.outputPath('metrics.json'), JSON.stringify(results, null, 2))
  }
})
