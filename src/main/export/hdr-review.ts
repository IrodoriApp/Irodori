import { open, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { encodeHdr, luminance, type RGB } from '../../shared/hdr'
import {
  HDR_REVIEW_PIXEL_LIMIT,
  hdrReviewViews,
  validateNativeInspectionBounds,
  type HdrReview,
  type HdrReviewTarget,
  type HdrPoint,
  type HdrSpot,
  type HdrReviewView,
  type InspectionBounds,
} from '../../shared/inspection'
import {
  hdrReviewAllocation,
  requireExportAllocation,
  type ExportAdmission,
} from '../../shared/export-resources'
import { RawGpuRenderer } from '../gpu/raw-renderer'
import { resizeLinearGpu } from './resize'
import { measurementShader, reviewLimits, reviewMeasurements } from './hdr-review-measurements'

interface ReviewInput {
  path: string
  directory: string
  sourceWidth: number
  sourceHeight: number
  /** Photo rendition strips contain SDR RGB followed by HDR RGB. Proofs contain decoded HDR RGBA. */
  channels: 4 | 6
  bounds: InspectionBounds
  width: number
  height: number
  view: HdrReviewView
  target?: HdrReviewTarget
  clippingMap?: boolean
  /** Full-photo coordinates. The photo renderer has already extracted the region. */
  photoSpots?: { points: HdrPoint[]; origin: HdrPoint }
  admission: ExportAdmission
}

const scale = { highlights: 10, '-1ev': 2, '-2ev': 4, '-3ev': 8 }

// A reduced overlay retains the highest band in every cell, even for one bright native pixel.
// The high byte orders the packed colors. It is discarded before encoding.
function shader(overlay: boolean, input: ReviewInput) {
  return `
struct Params { stride:u32, channels:u32, left:u32, top:u32, cols:u32, rows:u32, width:u32, height:u32, count:u32, divisor:u32, peak:f32, headroom:f32 }
@group(0) @binding(0) var<uniform> p:Params;
@group(0) @binding(1) var<storage,read> pixels:array<f32>;
@group(0) @binding(2) var<storage,read_write> stats:array<atomic<u32>>;
@group(0) @binding(3) var<storage,read_write> result:array<${overlay ? 'atomic<u32>' : 'f32'}>;
${measurementShader(typeof input.target === 'object' && input.target.colorSpace === 'srgb')}
@compute @workgroup_size(64) fn review(@builtin(global_invocation_id) id:vec3u) {
  if(id.x>=p.count){return;}
  let x=id.x%p.cols;
  let y=id.x/p.cols;
  let i=((y+select(0u,1u,p.top>0u))*p.stride+p.left+x)*p.channels+select(0u,3u,p.channels==6u);
  let rgb=vec3f(pixels[i],pixels[i+1u],pixels[i+2u]);
  if(any((bitcast<vec3u>(rgb)&vec3u(0x7f800000u))==vec3u(0x7f800000u))){
    atomicOr(&stats[6],1u);return;
  }
  let l=max(0.,dot(rgb,luma));
  let warning=measure(i,rgb,l,x,y+p.top);
  atomicAdd(&stats[0],1u);
  if(l>1.){atomicAdd(&stats[1],1u);}
  if(l>2.){atomicAdd(&stats[2],1u);}
  if(l>4.){atomicAdd(&stats[3],1u);}
  if(l>8.){atomicAdd(&stats[4],1u);}
  atomicMax(&stats[5],bitcast<u32>(l));
  ${
    overlay
      ? `
  let dst=(p.top+y)*p.height/p.rows*p.width+x*p.width/p.cols;
  var color=u32(round(160.*sqrt(min(1.,l))))*0x010101u;
  ${
    input.clippingMap
      ? 'if(warning!=0u){color=warning;}'
      : `if(l>1.){color=0x01ffff00u;}
  if(l>2.){color=0x0200ffffu;}
  if(l>4.){color=0x030080ffu;}
  if(l>8.){color=0x04ff00ffu;}`
  }
  atomicMax(&result[dst],color);`
      : `
  let linear=toSrgb*rgb/f32(p.divisor);
  result[id.x*3u]=linear.r;
  result[id.x*3u+1u]=linear.g;
  result[id.x*3u+2u]=linear.b;`
  }
}`
}

/** Consume final linear Rec.2020 once. Neither the camera transform nor adjustments run again. */
export async function reviewHdrPixels(
  input: ReviewInput,
): Promise<{ rgb: Buffer; hdrReview: HdrReview }> {
  const {
    path,
    directory,
    sourceWidth,
    sourceHeight,
    channels,
    bounds,
    width,
    height,
    view,
    admission,
  } = input
  validateNativeInspectionBounds(bounds, sourceWidth, sourceHeight)
  if (
    !hdrReviewViews.includes(view) ||
    ![width, height].every(Number.isSafeInteger) ||
    width < 1 ||
    height < 1 ||
    width > bounds.width ||
    height > bounds.height ||
    width * height > HDR_REVIEW_PIXEL_LIMIT
  )
    throw new Error('Invalid HDR review geometry or view.')
  const overlay = view === 'overlay'
  if (input.clippingMap && (!overlay || !input.target))
    throw new Error('A clipping map requires an overlay and an HDR target.')
  const spots: HdrSpot[] = []
  const allocation = hdrReviewAllocation(
    sourceWidth,
    sourceHeight,
    channels,
    bounds,
    width,
    height,
    overlay,
    admission,
  )
  requireExportAllocation(allocation)
  const rgb = Buffer.alloc(width * height * 3)
  const resize = !overlay && (bounds.width !== width || bounds.height !== height)
  const scratch = join(directory, 'hdr-review.f32')
  const writeRgb = (data: Float32Array, y: number) => {
    for (let i = 0; i < data.length; i++)
      rgb[y * width * 3 + i] = Math.round(255 * encodeHdr(Math.max(0, Math.min(1, data[i]))))
  }
  const renderer = new RawGpuRenderer()
  const buffers: GPUBuffer[] = []
  const file = await open(path, 'r')
  let linear: Awaited<ReturnType<typeof open>> | undefined
  let counters: Uint32Array
  try {
    try {
      if ((await file.stat()).size !== sourceWidth * sourceHeight * channels * 4)
        throw new Error('Incomplete linear HDR review source.')
      if (resize) linear = await open(scratch, 'wx')
      const { device } = await renderer.mergeDevice()
      const pipeline = await device.createComputePipelineAsync({
        label: 'Irodori HDR review',
        layout: 'auto',
        compute: {
          module: device.createShaderModule({ code: shader(overlay, input) }),
          entryPoint: 'review',
        },
      })
      const allocate = (size: number, usage: number) => {
        if (size > device.limits.maxBufferSize || size > device.limits.maxStorageBufferBindingSize)
          throw new Error('HDR review exceeds the GPU buffer limit.')
        const b = device.createBuffer({ size, usage })
        buffers.push(b)
        return b
      }
      device.pushErrorScope('out-of-memory')
      device.pushErrorScope('validation')
      const params = allocate(48, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST)
      const source = allocate(
        allocation.stripBytes,
        GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      )
      const stats = allocate(
        allocation.statsBytes,
        GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
      )
      const output = allocate(
        allocation.outputBytes,
        GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
      )
      const staging = allocate(
        allocation.stagingBytes,
        GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      )
      const group = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [params, source, stats, output].map((buffer, binding) => ({
          binding,
          resource: { buffer },
        })),
      })
      const readback = async (buffer: GPUBuffer, size: number) => {
        const command = device.createCommandEncoder()
        command.copyBufferToBuffer(buffer, 0, staging, 0, size)
        device.queue.submit([command.finish()])
        await staging.mapAsync(GPUMapMode.READ, 0, size)
        try {
          return staging.getMappedRange(0, size).slice(0)
        } finally {
          staging.unmap()
        }
      }
      const strip = Buffer.alloc(allocation.stripBytes)
      device.queue.writeBuffer(params, 40, new Float32Array(reviewLimits(input.target)))
      for (let top = 0; top < bounds.height;) {
        // Reserve one row in the same bounded buffer for the previous strip's edge.
        const halo = Number(top > 0)
        const rows = Math.min(allocation.rows - halo, bounds.height - top)
        const size = (rows + halo) * sourceWidth * channels * 4,
          offset = (top + bounds.y - halo) * sourceWidth * channels * 4
        let read = 0
        while (read < size) {
          const { bytesRead } = await file.read(strip, read, size - read, offset + read)
          if (!bytesRead) throw new Error('Incomplete HDR review strip.')
          read += bytesRead
        }
        // Read at most eight native samples from the same strips used by the GPU.
        // The delivered image may be reduced, false-colored, or exposure shifted.
        const samples = input.photoSpots
        if (samples) {
          for (const [index, { x, y }] of samples.points.entries()) {
            const row = y - samples.origin.y - top
            if (row < 0 || row >= rows) continue
            const offset = (((row + halo) * sourceWidth + x - samples.origin.x) * 6 + 3) * 4
            const rgb: RGB = [
              strip.readFloatLE(offset),
              strip.readFloatLE(offset + 4),
              strip.readFloatLE(offset + 8),
            ]
            const relativeLuminance = luminance(rgb)
            spots[index] = {
              x,
              y,
              rgb,
              relativeLuminance,
              stopsAboveReferenceWhite: relativeLuminance > 0 ? Math.log2(relativeLuminance) : null,
            }
          }
        }
        device.queue.writeBuffer(source, 0, strip, 0, size)
        const count = rows * bounds.width
        device.queue.writeBuffer(
          params,
          0,
          new Uint32Array([
            sourceWidth,
            channels,
            bounds.x,
            top,
            bounds.width,
            bounds.height,
            width,
            height,
            count,
            view === 'overlay' ? 1 : scale[view],
          ]),
        )
        const encoder = device.createCommandEncoder()
        const pass = encoder.beginComputePass()
        pass.setPipeline(pipeline)
        pass.setBindGroup(0, group)
        pass.dispatchWorkgroups(Math.ceil(count / 64))
        pass.end()
        device.queue.submit([encoder.finish()])
        if (overlay) await device.queue.onSubmittedWorkDone()
        else {
          const values = await readback(output, count * 12)
          if (linear) await linear.writeFile(Buffer.from(values))
          else writeRgb(new Float32Array(values), top)
        }
        top += rows
      }
      counters = new Uint32Array(await readback(stats, allocation.statsBytes))
      if (overlay) {
        const words = new Uint32Array(await readback(output, allocation.outputBytes))
        for (let i = 0; i < words.length; i++) {
          rgb[i * 3] = words[i]
          rgb[i * 3 + 1] = words[i] >>> 8
          rgb[i * 3 + 2] = words[i] >>> 16
        }
      }
      const validation = await device.popErrorScope(),
        memory = await device.popErrorScope()
      if (validation || memory)
        throw new Error(`HDR review GPU failure: ${(validation ?? memory)!.message}`)
      if (counters[6] || counters[0] !== bounds.width * bounds.height)
        throw new Error('Invalid HDR review pixels.')
    } finally {
      for (const buffer of buffers) buffer.destroy()
      renderer.close()
      await Promise.all([file.close(), linear?.close()])
    }
    if (resize)
      await resizeLinearGpu(scratch, bounds.width, bounds.height, width, height, 3, writeRgb, {
        policy: admission.policy,
        reservation: {
          ...admission.reservation,
          ramBytes: admission.reservation.ramBytes + rgb.byteLength,
        },
      })
  } finally {
    if (linear) await rm(scratch, { force: true })
  }
  return {
    rgb,
    hdrReview: {
      view,
      domain: channels === 6 ? 'rendered-hdr' : 'decoded-hdr-export',
      description:
        (input.clippingMap
          ? 'Clipping map in order of priority. Red above headroom, magenta negative gamut, yellow high channel. Counts may overlap.'
          : view === 'overlay'
            ? 'Brightest native luminance per cell. Cyan >1×, yellow >2×, orange >4×, magenta >8× white.'
            : `Linear HDR divided by ${scale[view]} for display in sRGB. Bright or saturated colors can clip in this view.`) +
        ' Native Rec.2020 Float32 luminance relative to white before reduction. Rounding can affect thresholds. Percentiles use 1/16 stop bins. Contrast averages adjacent Michelson values (0–1). P3 simulations are models.',
      referenceWhite: 1,
      nativePixels: counters[0],
      aboveWhite: counters[1],
      above2x: counters[2],
      above4x: counters[3],
      above8x: counters[4],
      peakWhite: new Float32Array(counters.buffer)[5],
      ...reviewMeasurements(counters, channels === 6, input.target),
      ...(input.photoSpots && { spots }),
    },
  }
}
