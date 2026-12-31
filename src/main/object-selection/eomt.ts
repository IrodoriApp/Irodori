import sharp from 'sharp'

// The exported COCO model expects unwarped RGB with black right/bottom padding.
// Resize once in the isolated native image worker. Only pack the bounded input
// tensor twice, using the same samples for both color and luminance.
export const skyInputEdge = 640
export const skyGuideEdge = 128
export const skyClass = 119
export const treeClass = 116
export const skyScoreShape = [1, 133, 160, 160] as const
export const noSkyMessage =
  'No sky was found. Existing masks are unchanged. Use Paint/Erase or indicate an object instead.'

export async function prepareSkyInput(rgba: Buffer, width: number, height: number) {
  // Match the guide and padding even when sharp skips resizing a 640-pixel input.
  const { data, info } = await sharp(rgba, { raw: { width, height, channels: 4 } })
    .flatten({ background: '#000000' })
    .resize(skyInputEdge, skyInputEdge, { fit: 'inside', kernel: 'linear' })
    .raw()
    .toBuffer({ resolveWithObject: true })
  const mean = [0.485, 0.456, 0.406],
    std = [0.229, 0.224, 0.225]
  function normalize(monochrome: boolean) {
    const plane = skyInputEdge * skyInputEdge
    const input = new Float32Array(3 * plane)
    for (let c = 0; c < 3; c++) input.fill(-mean[c] / std[c], c * plane, (c + 1) * plane)
    for (let y = 0; y < info.height; y++)
      for (let x = 0; x < info.width; x++) {
        const i = (y * info.width + x) * 3
        const luminance = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]
        for (let c = 0; c < 3; c++)
          input[c * plane + y * skyInputEdge + x] =
            ((monochrome ? luminance : data[i + c]) / 255 - mean[c]) / std[c]
      }
    return input
  }
  return { normalize, width: info.width, height: info.height }
}

// COCO panoptic predictions often treat the canopy as solid. Allow weaker
// evidence only inside trees. Keep competing labels (especially water) intact.
export class SkyPrediction {
  readonly sky = new Float32Array(skyGuideEdge ** 2)
  readonly winner = new Uint8Array(this.sky.length)
  private readonly highest = new Float32Array(this.sky.length)

  addView(scores: Float32Array) {
    if (scores.length !== 3 * this.sky.length || !scores.every(Number.isFinite))
      throw new Error('Invalid sky projection. Retry GPU.')
    for (let i = 0; i < this.sky.length; i++) {
      this.sky[i] = Math.max(this.sky[i], scores[3 * i])
      if (scores[3 * i + 1] > this.highest[i]) {
        this.highest[i] = scores[3 * i + 1]
        this.winner[i] = scores[3 * i + 2]
      }
    }
  }

  mask() {
    const mask = this.sky.map((s, i) =>
      Number(
        (this.winner[i] === skyClass && s > 0.85) || (this.winner[i] === treeClass && s > 0.15),
      ),
    )
    if (!mask.some(Boolean)) throw new Error(noSkyMessage)
    return mask
  }

  // Quantize only for grouping. Use the actual means of the dominant colors.
  // Ignoring rare bins prevents isolated flare and branch colors spreading.
  foliage(guide: Float32Array) {
    const n = this.sky.length
    const bins = new Map<number, number[]>()
    let seeds = 0
    const bin = (x: number) => Math.min(7, Math.floor(x * 8))
    for (let i = 0; i < n; i++) {
      if (this.winner[i] !== skyClass || this.sky[i] <= 0.5) continue
      seeds++
      const r = guide[i],
        g = guide[n + i],
        b = guide[2 * n + i]
      const key = bin(r) * 64 + bin(g) * 8 + bin(b)
      const sample = bins.get(key) ?? [0, 0, 0, 0]
      sample[0] += r
      sample[1] += g
      sample[2] += b
      sample[3]++
      bins.set(key, sample)
    }
    const palette = [...bins.values()]
      .filter((s) => s[3] >= Math.max(3, 0.05 * seeds))
      .sort((a, b) => b[3] - a[3])
      .slice(0, 16)
      .map(([r, g, b, w]) => [r / w, g / w, b / w, 0])
    const region = this.sky.map((s, i) =>
      this.winner[i] === treeClass ? Math.min(1, s / 0.01) : 0,
    )
    return { palette, region }
  }
}
