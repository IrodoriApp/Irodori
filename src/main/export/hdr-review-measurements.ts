import {
  HDR_REVIEW_COUNTERS,
  HDR_REVIEW_LUMA_BINS,
  HDR_REVIEW_CONTRAST_BINS,
} from '../../shared/export-resources'
import { REC2020_LUMINANCE, REC2020_TO_P3, REC2020_TO_SRGB } from '../../shared/hdr'
import {
  hdrSimulations,
  type HdrReviewAnalysis,
  type HdrReviewTarget,
} from '../../shared/inspection'

const contrastStart = HDR_REVIEW_COUNTERS + HDR_REVIEW_LUMA_BINS
const steps = HDR_REVIEW_CONTRAST_BINS - 1
const center = 1 + 24 * 16
const simulationPeaks = { 'p3-2x': 2, 'p3-4x': 4, 'p3-8x': 8 }
const matrix = (coefficients: readonly number[]) =>
  `mat3x3f(${[0, 1, 2].map((c) => `vec3f(${coefficients[c]},${coefficients[c + 3]},${coefficients[c + 6]})`).join(',')})`

export function reviewLimits(target?: HdrReviewTarget) {
  if (!target) return [0, 0]
  return typeof target === 'string'
    ? [simulationPeaks[target], simulationPeaks[target]]
    : [target.peak, target.headroom]
}

// Keep the classification tolerance in sync with presentHdrContent. P3 simulations
// share the primaries transform. The SDR sample comes from the actual primary.
export function measurementShader(srgb: boolean) {
  return `
const luma=vec3f(${REC2020_LUMINANCE.join(',')});
const toSrgb=${matrix(REC2020_TO_SRGB)};
const toP3=${matrix(REC2020_TO_P3)};
fn adjacent(a:f32, j:u32) {
  let b=max(0.,dot(vec3f(pixels[j],pixels[j+1u],pixels[j+2u]),luma));
  let contrast=abs(a-b)/max(a+b,1e-20);
  atomicAdd(&stats[${contrastStart}u+u32(round(contrast*${steps}.))],1u);
}
fn measure(i:u32, rgb:vec3f, l:f32, x:u32, y:u32)->u32 {
  let bin=select(0u,u32(clamp(round(log2(max(l,1e-20))*16.)+${center}.,1.,${HDR_REVIEW_LUMA_BINS - 1}.)),l>0.);
  atomicAdd(&stats[${HDR_REVIEW_COUNTERS}u+bin],1u);
  if(x>0u){adjacent(l,i-p.channels);}
  if(y>0u){adjacent(l,i-p.channels*p.stride);}
  if(p.channels==6u){
    let sdr=vec3f(pixels[i-3u],pixels[i-2u],pixels[i-1u]);
    if(any(sdr>=vec3f(${((254.5 / 255 + 0.055) / 1.055) ** 2.4}))){atomicAdd(&stats[7],1u);}
    if(all(sdr<vec3f(${0.5 / 255 / 12.92}))){atomicAdd(&stats[8],1u);}
  }
  let p3=toP3*rgb;
  let low=any(p3<vec3f(-2e-6));
  ${hdrSimulations.map((name, index) => `if(low || any(p3>vec3f(${simulationPeaks[name]}.+2e-6))){atomicAdd(&stats[${9 + index}],1u);}`).join('\n  ')}
  if(p.peak==0.){return 0u;}
  let channels=${srgb ? 'toSrgb*rgb' : 'p3'};
  let gamut=any(channels<vec3f(-2e-6));
  let high=any(channels>vec3f(p.peak+2e-6));
  if(gamut || high){atomicAdd(&stats[12],1u);}
  if(gamut){atomicAdd(&stats[13],1u);}
  if(high){atomicAdd(&stats[14],1u);}
  if(l>p.headroom){atomicAdd(&stats[15],1u);return 0x030000ffu;}
  if(gamut){return 0x02ff00ffu;}
  if(high){return 0x0100ffffu;}
  return 0u;
}`
}

/** Nearest ranks on the native luminance histogram. Contrast counts each
 * horizontal and vertical pair once, including pairs across strip boundaries. */
export function reviewMeasurements(
  stats: Uint32Array,
  photo: boolean,
  target?: HdrReviewTarget,
): HdrReviewAnalysis {
  const count = stats[0]
  const percent = (n: number) => (100 * n) / count
  const percentile = (q: number) => {
    let rank = Math.ceil(q * count)
    for (let i = 0; i < HDR_REVIEW_LUMA_BINS; i++) {
      rank -= stats[HDR_REVIEW_COUNTERS + i]
      if (rank <= 0) return i === 0 ? 0 : 2 ** ((i - center) / 16)
    }
    throw new Error('Incomplete HDR luminance histogram.')
  }
  let pairs = 0,
    total = 0
  for (let i = 0; i < HDR_REVIEW_CONTRAST_BINS; i++) {
    pairs += stats[contrastStart + i]
    total += i * stats[contrastStart + i]
  }
  return {
    region: {
      percentilesWhite: {
        p05: percentile(0.05),
        p50: percentile(0.5),
        p95: percentile(0.95),
        p99: percentile(0.99),
      },
      localContrast: pairs ? total / (pairs * steps) : null,
    },
    simulations: hdrSimulations.map((name, index) => ({
      target: name,
      clipped: stats[9 + index],
      clippedPercent: percent(stats[9 + index]),
    })),
    ...(photo && {
      sdr: { highlightPercent: percent(stats[7]), shadowPercent: percent(stats[8]) },
    }),
    ...(target && {
      clipping: {
        target: typeof target === 'string' ? target : 'current',
        clipped: stats[12],
        clippedPercent: percent(stats[12]),
        gamutLimited: stats[13],
        highChannel: stats[14],
        exceedingHeadroom: stats[15],
      },
    }),
  }
}
