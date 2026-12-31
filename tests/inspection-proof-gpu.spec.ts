import { expect, test } from '@playwright/test'
import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { inspectionContext } from '../src/main/agent/inspection-source'
import { proofFixture } from './export-proof.helpers'
import { sha, syntheticExportSource } from './export.helpers'
import { cropAdmission } from './crop-frame.helpers'
import { reviewHdrPixels } from '../src/main/export/hdr-review'
import { identity } from '../src/main/export/files'
import { decodeOutputProof } from '../src/main/export/proof-decode'
import { hdrJpegFixture } from './hdr-jpeg.helpers'

test('one HDR proof decode yields matched highlights and native embedded SDR or fails together', async () => {
  const root = test.info().outputPath('matched-proof')
  await mkdir(root)
  const chart = await hdrJpegFixture(root)
  const geometry = { width: chart.width, height: chart.height }
  const source = await syntheticExportSource(root, chart.width, chart.height, () => [1, 1, 1])
  source.identity = identity(await lstat(source.path))
  const { gridIdentity } = inspectionContext(source, geometry)
  let renders = 0,
    decodes = 0
  const f = await proofFixture({
    source,
    render: async (job) => {
      renders++
      const path = join(job.directory, 'output.jpg')
      await writeFile(path, chart.bytes)
      return { path, geometry, sourceGeometry: geometry, sha256: sha(chart.bytes) }
    },
    decode: async (path, directory, job) => {
      const result = await decodeOutputProof(path, directory, job)
      if (++decodes === 2) result.sdrPrimary = undefined
      return result
    },
  })
  try {
    const request = f.request()
    request.options.output = 'hdr'
    const region = { units: 'pixels' as const, gridIdentity, x: 210, y: 5, width: 32, height: 60 }
    const options = {
      region,
      hdrView: 'highlights' as const,
      encoding: { format: 'png' as const },
      resolutionPercent: 100,
    }
    const { members } = await f.proofs.inspect(request, options)
    expect([renders, decodes]).toEqual([1, 1])
    expect(members.map((m) => m.proofRendition)).toEqual(['hdr-highlights', 'sdr-primary'])
    expect(members[0].renderingIdentity).not.toEqual(members[1].renderingIdentity)
    expect(members[0].bounds).toEqual(members[1].bounds)
    expect(members[0].hdrReview!.peakWhite).toBeCloseTo(4, 0)
    expect(members[1].hdrReview).toBeUndefined()
    const expected = await sharp(chart.sdr)
      .extract({ left: 210, top: 5, width: 32, height: 60 })
      .removeAlpha()
      .raw()
      .toBuffer()
    const actual = await sharp(Buffer.from(members[1].data, 'base64'))
      .removeAlpha()
      .raw()
      .toBuffer()
    expect(actual.equals(expected)).toBe(true)
    expect(members[0].data).not.toEqual(members[1].data)
    await expect(
      f.proofs.inspect({ ...request, token: crypto.randomUUID() }, options),
    ).rejects.toThrow('Invalid decoded output inspection image')
    expect([renders, decodes]).toEqual([2, 2])
    expect(f.proofs.bytes).toBe(0)
    expect(f.library.exports.leased([source.photo.id])).toBe(false)
    expect(await readdir(join(f.root, 'library', 'cache', 'output-proofs'))).toEqual([])
  } finally {
    await f.close()
  }
})

test('display review separates high luminance, negative gamut and channel overflow, and reads actual SDR', async () => {
  const directory = test.info().outputPath('display-targets')
  await mkdir(directory)
  const path = join(directory, 'targets.f32')
  // Distinct SDR primary followed by native Rec.2020. In P3 the third red channel
  // exceeds 2× while luminance is 1.26× and both other channels remain positive.
  await writeFile(
    path,
    new Float32Array([
      1, 0.1, 0.1, 4, 4, 4, 0, 0, 0, 1, 0, 0, 0.5, 0.5, 0.5, 2, 1, 1, 0.5, 0.5, 0.5, 1, 1, 1,
    ]),
  )
  const input = {
    directory,
    path,
    channels: 6 as const,
    sourceWidth: 4,
    sourceHeight: 1,
    bounds: { x: 0, y: 0, width: 4, height: 1 },
    width: 4,
    height: 1,
    view: 'overlay' as const,
    clippingMap: true,
    admission: cropAdmission(),
  }
  const { rgb, hdrReview } = await reviewHdrPixels({ ...input, target: 'p3-2x' })
  expect([...rgb]).toEqual([255, 0, 0, 255, 0, 255, 255, 255, 0, 160, 160, 160])
  expect(hdrReview).toMatchObject({
    simulations: [
      { target: 'p3-2x', clippedPercent: 75 },
      { target: 'p3-4x', clippedPercent: 25 },
      { target: 'p3-8x', clippedPercent: 25 },
    ],
    clipping: {
      target: 'p3-2x',
      clipped: 3,
      clippedPercent: 75,
      gamutLimited: 1,
      highChannel: 2,
      exceedingHeadroom: 1,
    },
    sdr: { highlightPercent: 25, shadowPercent: 25 },
    region: { percentilesWhite: { p50: 1, p95: 4, p99: 4 } },
  })
  expect(hdrReview.region!.percentilesWhite.p05).toBeCloseTo(0.2627, 2)
  const reduced = await reviewHdrPixels({ ...input, target: 'p3-2x', width: 1 })
  expect([...reduced.rgb]).toEqual([255, 0, 0])
  expect(reduced.hdrReview.clipping).toEqual(hdrReview.clipping)
  const live = await reviewHdrPixels({
    ...input,
    target: {
      colorSpace: 'srgb',
      headroom: 2.5,
      peak: 2.5,
      targetGeneration: 0,
      physicalOutputVerified: false,
    },
  })
  expect(live.hdrReview.clipping).toMatchObject({
    target: 'current',
    highChannel: 2,
    gamutLimited: 1,
  })
  await expect(reviewHdrPixels(input)).rejects.toThrow('HDR target')
})

test('HDR review reads only native bounds, keeps a single bright pixel across strips and refuses invalid data', async () => {
  const directory = test.info().outputPath('linear-proof')
  await mkdir(directory)
  const path = join(directory, 'linear.f32')
  const pixels = new Float32Array(12 * 67 * 4)
  // A 10×65 rectangle offset by one in both dimensions, on a much brighter surround.
  for (let y = 0; y < 67; y++)
    for (let x = 0; x < 12; x++) {
      const level =
        x < 1 || x > 10 || y < 1 || y > 65
          ? 16
          : y === 65 && x % 2 === 1
            ? [0.5, 1.5, 3, 6, 9][Math.floor((x - 1) / 2)]
            : 0
      pixels.set([level, level, level, 1], (y * 12 + x) * 4)
    }
  await writeFile(path, pixels)
  const input = {
    directory,
    path,
    channels: 4 as const,
    sourceWidth: 12,
    sourceHeight: 67,
    bounds: { x: 1, y: 1, width: 10, height: 65 },
    width: 5,
    height: 1,
    view: 'overlay' as const,
    admission: cropAdmission(),
  }
  const overlay = await reviewHdrPixels(input)
  expect(overlay.hdrReview).toMatchObject({
    nativePixels: 650,
    aboveWhite: 4,
    above2x: 3,
    above4x: 2,
    above8x: 1,
  })
  expect(overlay.hdrReview.peakWhite).toBeCloseTo(9, 5)
  // Nine horizontal and five vertical black/positive edges. The latter span
  // the strip boundary. The 16× surround must not contribute.
  expect(overlay.hdrReview.region!.localContrast).toBeCloseTo(14 / (9 * 65 + 10 * 64), 8)
  expect(overlay.hdrReview.region!.percentilesWhite.p99).toBe(0)
  expect(overlay.hdrReview.sdr).toBeUndefined()
  const single = await reviewHdrPixels({
    ...input,
    width: 1,
    height: 1,
    bounds: { x: 1, y: 65, width: 1, height: 1 },
  })
  expect(single.hdrReview.region).toMatchObject({
    localContrast: null,
    percentilesWhite: { p50: 0.5 },
  })
  expect([...overlay.rgb.subarray(3)]).toEqual([0, 255, 255, 255, 255, 0, 255, 128, 0, 255, 0, 255])
  const detail = await reviewHdrPixels({ ...input, view: '-1ev', width: 10, height: 65 })
  expect([...detail.rgb.subarray(-30, -27)]).toEqual([137, 137, 137])
  expect(detail.hdrReview.aboveWhite).toBe(overlay.hdrReview.aboveWhite)
  pixels[(65 * 12 + 1) * 4] = NaN
  await writeFile(path, pixels)
  await expect(reviewHdrPixels(input)).rejects.toThrow('Invalid HDR review pixels')
})

// Independent direct 2D reference: no production row, coefficient or GPU helpers.
function referenceResize(
  rgb: Buffer,
  width: number,
  height: number,
  outWidth: number,
  outHeight: number,
) {
  const linear = Array.from(rgb, (value) => {
    const encoded = value / 255
    return encoded <= 0.04045 ? encoded / 12.92 : ((encoded + 0.055) / 1.055) ** 2.4
  })
  const sinc = (x: number) => (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x))
  const support = (length: number, target: number, index: number) => {
    const center = ((index + 0.5) * length) / target - 0.5,
      scale = Math.max(1, length / target),
      taps: { index: number; weight: number }[] = []
    for (
      let source = Math.ceil(center - 3 * scale);
      source <= Math.floor(center + 3 * scale);
      source++
    ) {
      const distance = (source - center) / scale
      if (Math.abs(distance) < 3)
        taps.push({
          index: Math.max(0, Math.min(length - 1, source)),
          weight: sinc(distance) * sinc(distance / 3),
        })
    }
    return taps
  }
  const output = Buffer.alloc(outWidth * outHeight * 3)
  for (let y = 0; y < outHeight; y++)
    for (let x = 0; x < outWidth; x++) {
      const xx = support(width, outWidth, x),
        yy = support(height, outHeight, y)
      for (let c = 0; c < 3; c++) {
        let value = 0,
          total = 0
        for (const sx of xx)
          for (const sy of yy) {
            const weight = sx.weight * sy.weight
            value += linear[(sy.index * width + sx.index) * 3 + c] * weight
            total += weight
          }
        const channel = Math.max(0, Math.min(1, value / total))
        output[(y * outWidth + x) * 3 + c] = Math.round(
          (channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055) * 255,
        )
      }
    }
  return output
}

test('decoded proof regions resize with the common GPU backend and retain their export-native mapping', async () => {
  const f = await proofFixture({
    render: async (job) => {
      const geometry = { width: 17, height: 11 },
        pixels = Buffer.alloc(17 * 11 * 3)
      for (let y = 0; y < 11; y++)
        for (let x = 0; x < 17; x++)
          for (let c = 0; c < 3; c++)
            pixels[(y * 17 + x) * 3 + c] = (x * 17 + y * 11 + c * 60) % 256
      const path = join(job.directory, 'output.jpg')
      await sharp(pixels, { raw: { ...geometry, channels: 3 } })
        .withIccProfile('srgb')
        .jpeg({ quality: job.options.quality, chromaSubsampling: '4:4:4' })
        .toFile(path)
      return { path, geometry, sourceGeometry: geometry, sha256: sha(await readFile(path)) }
    },
  })
  try {
    const request = f.request(),
      source = f.library.exports.acquireProofSource(request.preparationId, request.photoId),
      context = inspectionContext(source.source, { width: 17, height: 11 })
    source.release()
    const region = {
        units: 'pixels' as const,
        gridIdentity: context.gridIdentity,
        x: 2,
        y: 2,
        width: 12,
        height: 8,
      },
      native = await f.proofs.inspect(request, {
        region,
        resolutionPercent: 100,
        encoding: { format: 'png' },
      }),
      reduced = await f.proofs.inspect(
        { ...request, token: crypto.randomUUID() },
        { region, resolutionPercent: 50, encoding: { format: 'png' } },
      )
    expect(reduced.members[0]).toMatchObject({
      width: 6,
      height: 4,
      native: 'export-native',
      photoBounds: { x: 2, y: 2, width: 12, height: 8 },
    })
    const nativeRgb = await sharp(Buffer.from(native.members[0].data, 'base64'))
        .removeAlpha()
        .raw()
        .toBuffer(),
      expected = referenceResize(nativeRgb, 12, 8, 6, 4),
      actual = await sharp(Buffer.from(reduced.members[0].data, 'base64'))
        .removeAlpha()
        .raw()
        .toBuffer()
    let maximum = 0
    for (let i = 0; i < actual.length; i++)
      maximum = Math.max(maximum, Math.abs(actual[i] - expected[i]))
    expect(maximum).toBeLessThanOrEqual(3)
    expect(f.proofs.bytes).toBe(0)
  } finally {
    await f.close()
  }
})
