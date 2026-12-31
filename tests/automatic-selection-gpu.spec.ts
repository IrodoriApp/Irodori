/* eslint-disable no-empty-pattern -- Playwright requires destructured fixture arguments. */
import { expect, test } from '@playwright/test'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { promisify } from 'node:util'
import sharp from 'sharp'
import { createObjectSelectionGpu } from '../src/main/object-selection/gpu'
import { refineAutomaticSelection } from '../src/main/object-selection/automatic-gpu'
import { ObjectSelectionProcess } from '../src/main/object-selection/process'
import { sha256 } from '../src/main/object-selection/model'
import { maskCapabilities } from '../src/shared/masks'
import reference from '../assets/tests/references/automatic-selection/guided-filter.json' with { type: 'json' }
import sampling from '../assets/tests/references/automatic-selection/sampling.json' with { type: 'json' }

test('automatic input sizes and normalization agree with frozen independent Torch sampling in RGB units', async () => {
  expect(sha256(await readFile(sampling.generator))).toBe(sampling.generatorSha256)
  expect(sampling.maxRgbError).toBe(1e-6)
  for (const fixture of sampling.fixtures) {
    const rgba = Uint8Array.from({ length: fixture.width * fixture.height * 4 }, (_, index) =>
      index % 4 === 3 ? 255 : (index * 97 + 31) % 256,
    )
    const gpu = await createObjectSelectionGpu(fixture.edge, fixture.normalize, fixture.monochrome)
    try {
      const actual = await gpu.preprocess(rgba, fixture.width, fixture.height)
      for (const sample of fixture.samples) {
        const channel = Math.floor(sample.index / (fixture.edge * fixture.edge))
        const scale = fixture.normalize ? [0.229, 0.224, 0.225][channel] : 1
        expect(Math.abs(actual[sample.index] - sample.value) * scale).toBeLessThanOrEqual(
          sampling.maxRgbError,
        )
      }
    } finally {
      gpu.close()
    }
  }
})

test('both automatic models identify their native GPU provider and physical adapter where independently observable', async ({}, info) => {
  test.setTimeout(150000)
  const require = createRequire(import.meta.url)
  const platform = process.platform === 'win32' ? 'win' : process.platform
  const executable = join(
    dirname(require.resolve(`node-${platform}-${process.arch}/package.json`)),
    'bin',
    process.platform === 'win32' ? 'node.exe' : 'node',
  )
  const output = info.outputPath('native-automatic-ort')
  const env = { ...process.env }
  delete env.NODE_OPTIONS
  delete env.ELECTRON_RUN_AS_NODE
  await promisify(execFile)(
    executable,
    [
      resolve('tests/object-selection-runtime-child.mjs'),
      resolve('out/main/object-selection-model'),
      output,
      'automatic',
    ],
    { env, timeout: 120000, maxBuffer: 1024 * 1024 },
  )
  const report = JSON.parse(await readFile(join(output, 'runtime-device.json'), 'utf8'))
  expect(report.status).toBe('passed')
  expect(report.profiles).toHaveLength(2)
  for (const profile of report.profiles) {
    expect(profile.nodes).toBeGreaterThan(0)
    expect(profile.providers).toEqual(['WebGpuExecutionProvider'])
  }
  if (process.platform === 'linux') {
    expect(report.activeDevices.length).toBeGreaterThan(0)
    expect(report.physicalAdapter.status).toBe('observed')
  } else {
    expect(report.physicalAdapter.status).toBe('unobservable')
    expect(report.physicalAdapter.reason).toContain('Linux DRM')
  }
})

test('RGB guided coverage agrees with independent OpenCV pixels and preserves native odd dimensions', async ({}, info) => {
  expect(sha256(await readFile(reference.generator))).toBe(reference.generatorSha256)
  const rgba = gunzipSync(Buffer.from(reference.rgbaGzipBase64, 'base64'))
  const expected = gunzipSync(Buffer.from(reference.expectedGzipBase64, 'base64'))
  expect(sha256(rgba)).toBe(reference.rgbaSha256)
  expect(sha256(expected)).toBe(reference.expectedSha256)
  const guide = new Float32Array(128 * 128 * 3)
  const mask = new Float32Array(128 * 128)
  for (let i = 0; i < mask.length; i++) {
    for (let c = 0; c < 3; c++) guide[c * mask.length + i] = rgba[i * 4 + c] / 255
    mask[i] = i % 128 >= 64 ? 1 : 0
  }
  const gpu = await createObjectSelectionGpu(128)
  try {
    const actual = await refineAutomaticSelection(gpu.device, rgba, guide, mask, 128, 128, 128)
    await writeFile(info.outputPath('guided-actual.r8'), actual)
    let maximum = 0
    for (let i = 0; i < actual.length; i++)
      maximum = Math.max(maximum, Math.abs(actual[i] - expected[i]))
    expect(maximum).toBeLessThanOrEqual(reference.maxByteError)
    // A model-grid mask must reconstruct every native pixel, including its final packed tail.
    const native = new Uint8Array(513 * 263 * 4).fill(127)
    for (const value of [0, 1]) {
      const result = await refineAutomaticSelection(
        gpu.device,
        native,
        guide,
        new Float32Array(mask.length).fill(value),
        513,
        263,
        128,
      )
      expect(result.byteLength).toBe(513 * 263)
      expect(result.every((pixel) => pixel === value * 255)).toBe(true)
    }
  } finally {
    gpu.close()
  }
})

test('actual sky/background workers produce native editable coverage and explain no-sky without publishing a result', async ({}, info) => {
  test.setTimeout(120000)
  const directory = info.outputPath('native-worker')
  await mkdir(directory, { recursive: true })
  const runtime = new ObjectSelectionProcess({
    workerPath: resolve('out/main/object-selection-worker.js'),
    modelDirectory: resolve('out/main/object-selection-model'),
  })
  const cases = [
    {
      name: 'golden-horizon',
      file: 'tests/fixtures/photos/mountain-ridge.jpg',
      selection: 'sky' as const,
    },
    {
      name: 'blue-needles',
      file: 'assets/tests/images/raster/wikimedia/sky-selection/originals/Treesky.jpg',
      selection: 'sky' as const,
    },
    {
      name: 'sunset-branches',
      file: 'assets/tests/images/raster/wikimedia/sky-selection/originals/Sunset_through_branches_0528.jpg',
      selection: 'sky' as const,
    },
    {
      name: 'storm',
      file: 'assets/tests/images/raster/wikimedia/sky-selection/originals/Storm_clouds_over_a_field.jpg',
      selection: 'sky' as const,
    },
    {
      name: 'architecture',
      file: 'assets/tests/images/raster/wikimedia/sky-selection/originals/Sky_bridge.jpg',
      selection: 'sky' as const,
    },
    {
      name: 'bird-background',
      file: 'assets/tests/images/raster/wikimedia/object-selection/originals/European_Robin_(Erithacus_rubecula)_with_mealworm.jpeg',
      selection: 'background' as const,
    },
  ]
  try {
    for (const fixture of cases) {
      const { data, info: image } = await sharp(fixture.file)
        .rotate()
        .toColourspace('srgb')
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true })
      const path = join(directory, `${fixture.name}.rgba`)
      await writeFile(path, data)
      const source = {
        key: sha256(data),
        path,
        width: image.width,
        height: image.height,
        format: 'rgba8' as const,
      }
      const result = await runtime.run(
        source,
        { key: source.key },
        join(directory, `${fixture.name}.png`),
        new AbortController().signal,
        fixture.selection,
      )
      expect(result).toMatchObject({ width: image.width, height: image.height, key: source.key })
      expect(result.modelIdentity).toContain(fixture.selection)
      expect(result.encodedBytes).toBeLessThanOrEqual(maskCapabilities.maxBaseEncodedBytes)
      const coverage = await sharp(result.path).toColourspace('b-w').raw().toBuffer()
      expect(coverage.byteLength).toBe(image.width * image.height)
      expect(coverage.some((value) => value > 240)).toBe(true)
      expect(coverage.some((value) => value < 15)).toBe(true)
      if (fixture.name === 'sunset-branches') {
        // Orange sky away from the sun, disconnected by branches, must also be selected.
        for (const [x, y] of [
          [0.44, 0.03],
          [0.84, 0.03],
          [0.86, 0.12],
        ])
          expect(
            coverage[Math.floor(y * image.height) * image.width + Math.floor(x * image.width)],
          ).toBeGreaterThan(200)
        expect(
          coverage[Math.floor(0.7 * image.height) * image.width + Math.floor(0.61 * image.width)],
        ).toBeLessThan(50)
      }
      expect(sha256(await readFile(result.path))).toBe(result.sha256)
      // Fit and 1:1 review artifacts stay out of Git.
      await sharp(result.path)
        .resize({ width: 900, height: 700, fit: 'inside' })
        .png()
        .toFile(join(directory, `${fixture.name}-fit.png`))
    }
    const { data, info: image } = await sharp(
      'assets/tests/images/raster/wikimedia/object-selection/originals/Mug_image.jpg',
    )
      .rotate()
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    const path = join(directory, 'no-sky.rgba'),
      output = join(directory, 'no-sky.png')
    await writeFile(path, data)
    const source = {
      key: sha256(data),
      path,
      width: image.width,
      height: image.height,
      format: 'rgba8' as const,
    }
    await expect(
      runtime.run(source, { key: source.key }, output, new AbortController().signal, 'sky'),
    ).rejects.toThrow(/No sky was found/)
    await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' })
    // Cancel a fresh automatic operation, drain its owned child, then retry the same source.
    await runtime.close()
    const cancelledOutput = join(directory, 'cancelled.png')
    const cancellation = new AbortController()
    const pending = runtime.run(
      source,
      { key: source.key },
      cancelledOutput,
      cancellation.signal,
      'sky',
    )
    const rejection = expect(pending).rejects.toThrow(/cancelled/i)
    cancellation.abort()
    await rejection
    await expect(readFile(cancelledOutput)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(`${cancelledOutput}.tmp`)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(
      runtime.run(source, { key: source.key }, output, new AbortController().signal, 'sky'),
    ).rejects.toThrow(/No sky was found/)
  } finally {
    await runtime.close()
  }
})

test('sky hidden by transparency produces no proposal with or without resizing', async ({}, info) => {
  const runtime = new ObjectSelectionProcess({
    workerPath: resolve('out/main/object-selection-worker.js'),
    modelDirectory: resolve('out/main/object-selection-model'),
  })
  try {
    for (const width of [640, 641]) {
      const height = 427
      const data = await sharp('tests/fixtures/photos/mountain-ridge.jpg')
        .resize(width, height)
        .ensureAlpha()
        .raw()
        .toBuffer()
      for (let i = 3; i < width * Math.floor(height * 0.68) * 4; i += 4) data[i] = 0
      const path = info.outputPath(`ridge-${width}.rgba`)
      const output = info.outputPath(`ridge-${width}.png`)
      await writeFile(path, data)
      const key = sha256(data)
      await expect(
        runtime.run(
          { key, path, width, height, format: 'rgba8' },
          { key },
          output,
          new AbortController().signal,
          'sky',
        ),
      ).rejects.toThrow(/No sky was found/)
      await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' })
    }
  } finally {
    await runtime.close()
  }
})

test('sky scores interpolate within the letterbox before first-label argmax on the guide grid', async () => {
  const gpu = await createObjectSelectionGpu(128)
  const n = 160 ** 2
  const scores = new Float32Array(133 * n)
  for (let i = 0; i < n; i++) {
    scores[119 * n + i] = ((i % 160) + Math.floor(i / 160)) / 320
    scores[116 * n + i] = 0.25
    scores[132 * n + i] = 0.25
  }
  try {
    for (const [width, height] of [
      [640, 317],
      [511, 640],
    ]) {
      const actual = await gpu.projectSky(scores, width, height)
      let error = 0,
        flips = 0
      for (let i = 0; i < 128 ** 2; i++) {
        const x = Math.max(0, (((i % 128) + 0.5) * width) / 512 - 0.5)
        const y = Math.max(0, ((Math.floor(i / 128) + 0.5) * height) / 512 - 0.5)
        const sky = (x + y) / 320
        error = Math.max(
          error,
          Math.abs(actual[3 * i] - sky),
          Math.abs(actual[3 * i + 1] - Math.max(0.25, sky)),
        )
        if (actual[3 * i + 2] !== (sky > 0.25 ? 119 : 116)) flips++
      }
      expect(error).toBeLessThanOrEqual(1e-6)
      expect(flips).toBe(0)
    }
  } finally {
    gpu.close()
  }
})

test('only the sky guide composites transparent RGB over black before sampling', async () => {
  const gpu = await createObjectSelectionGpu(128)
  try {
    const rgba = Buffer.alloc(128 * 128 * 4, Buffer.from([197, 84, 38, 128]))
    rgba[3] = 0
    const guide = await gpu.preprocess(rgba, 128, 128, true)
    expect(guide[0]).toBe(0)
    expect(guide[1]).toBeCloseTo(98 / 255, 6)
    const original = await gpu.preprocess(rgba, 128, 128)
    expect(original[0]).toBeCloseTo(197 / 255, 6)
    expect(original[1]).toBeCloseTo(197 / 255, 6)
  } finally {
    gpu.close()
  }
})

test('native canopy recovery respects fractional regions, color falloff, clipped channels and odd tails', async () => {
  const gpu = await createObjectSelectionGpu(128)
  const width = 513,
    height = 117
  const rgba = Uint8Array.from(
    { length: width * height * 4 },
    (_, i) => (i * 31 + Math.floor(i / 32)) % 256,
  )
  const guide = new Float32Array(3 * 128 ** 2).fill(0.5)
  const region = Float32Array.from({ length: 128 ** 2 }, (_, i) => (i % 128) / 127)
  const palette = [
    [0.5, 0.4, 0.7, 0],
    [0.4, 0.75, 0.9, 0],
  ]
  const smooth = (a: number, b: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)
  }
  try {
    const actual = await refineAutomaticSelection(
      gpu.device,
      rgba,
      guide,
      new Float32Array(128 ** 2).fill(0.5),
      width,
      height,
      128,
      { palette, region },
    )
    let error = 0
    for (let i = 0; i < actual.length; i++) {
      const opacity = rgba[4 * i + 3]
      const rgb = [0, 1, 2].map((c) => Math.floor((rgba[4 * i + c] * opacity) / 255) / 255)
      const d = Math.min(...palette.map((p) => Math.hypot(...rgb.map((v, c) => v - p[c]))))
      const weight = Math.max(0, Math.min(1, ((((i % width) + 0.5) * 128) / width - 0.5) / 127))
      const cap = Math.max(1 - smooth(0.16, 0.36, d), smooth(0.9, 1, Math.max(...rgb)))
      const alpha = Math.max(1 - smooth(0.055, 0.29, d), Math.min(0.5, cap))
      error = Math.max(
        error,
        Math.abs(actual[i] - (opacity ? Math.round((0.5 + weight * (alpha - 0.5)) * 255) : 0)),
      )
    }
    expect(actual.length).toBe(width * height)
    expect(error).toBeLessThanOrEqual(1)
  } finally {
    gpu.close()
  }
})

test('sky guidance on flat RGB is two reflected radius-four box averages', async () => {
  const edge = 128
  const gpu = await createObjectSelectionGpu(edge)
  const mask = Float32Array.from({ length: edge ** 2 }, (_, i) => Number((i % edge) % 13 < 5))
  const average = (row: Float32Array) =>
    row.map((_, x) => {
      let sum = 0
      for (let i = x - 4; i <= x + 4; i++)
        sum += row[i < 0 ? -i - 1 : i >= edge ? 2 * edge - 1 - i : i]
      return sum / 9
    })
  try {
    const actual = await refineAutomaticSelection(
      gpu.device,
      Buffer.alloc(mask.length * 4, Buffer.from([0, 0, 0, 255])),
      new Float32Array(mask.length * 3),
      mask,
      edge,
      edge,
      edge,
      { region: new Float32Array(mask.length), palette: [] },
    )
    const expected = average(average(mask.slice(0, edge)))
    expect(
      actual.every((value, i) => Math.abs(value - Math.round(255 * expected[i % edge])) <= 1),
    ).toBe(true)
  } finally {
    gpu.close()
  }
})
