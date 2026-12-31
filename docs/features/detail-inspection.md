# Flexible detail inspection — TODO #55

The shared photo API and Console MCP expose coordinate-bound inspection of the
complete photograph or a region. Editor, Merge and Output preview retain their
existing display controls. This adds no photo-settings migration.

## Requests and coordinates

Read `irodori_get_preview_context(photoId, expectedRevision)` before a region
request. It returns authoritative oriented, lens-corrected, cropped dimensions,
a geometry grid identity, formats, source dynamic range, HDR availability and
payload limits. Coordinates address that complete photograph independently of
screen zoom/pan. The grid identity includes crop, lens mapping and orientation;
an equal-sized rotation still invalidates old coordinates. Tonal changes do not
change the grid, but each request must use a confirmed current revision.

Both `irodori_get_photo_preview` and `irodori_get_output_proof` accept optional
`inspection`:

```json
{
  "region": {
    "units": "pixels",
    "gridIdentity": "identity returned by preview context",
    "x": 100,
    "y": 200,
    "width": 512,
    "height": 512
  },
  "resolutionPercent": 100,
  "encoding": { "format": "png" },
  "comparison": "pair",
  "hdr": false
}
```

Omit `region` for the whole photograph. Normalized bounds use `units: normalized`
and fractions of the complete grid; resolve outward to integer pixel boundaries.
Invalid, out-of-bounds or stale regions fail explicitly. Output proof regions map
from the same photo grid into the decoded export grid, with actual bounds reported.

`resolutionPercent` is greater than zero through 100 and is independent of
compression. 100 means no additional resizing: **photo-native** for photographs,
**export-native** for output proofs. Enlarged exports can have a different native
size. Omitted resolution fits the selected extent within 1024 pixels without
enlargement. Encoding is JPEG with integer quality 1–100 (default 80), or lossless
SDR PNG without a quality field. JPEG quality 100 remains lossy. Export JPEG
quality in `options.quality` and inspection transfer quality are separate.

Omitting `inspection` preserves legacy whole-image SDR JPEG, longest edge at most
1024, quality 80 and at most 1 MiB. Extended responses contain labelled image
members with revision, rendering/grid identity, dimensions, native-grid and photo
bounds, encoding and requested/effective rendition. MCP returns a separate image
block and matching metadata for each member. Limits are 8 MiB encoded per image
and 16 MiB per pair, in addition to normal processing admission. Oversized requests
fail with guidance to reduce region, resolution or quality explicitly. The service
never silently reduces a requested extended image. Entries exceeding the existing
encoded cache budget are returned uncached.

## Matched comparisons and processing

`comparison` selects `after` (default), `before`, or `pair`. Before is a neutral
rendition derived from the same confirmed revision, with current crop/lens geometry
preserved and tonal/color/local edits, denoising and saved detail sharpening
neutralized. It is not a historical revision. Pair members share source, extent,
resolution, encoding and rendition, and publish only after both pass final
source/revision validation.

Source preparation, GPU rendering/resizing and isolated encoders remain shared
with production processing. Regions retain complete-image coordinates and spatial
filter context; cold RAW inspection can require full-source preparation. No ROI-only
RAW decoder is promised. Before/After proofs encode and decode two complete
files using identical export settings, including output sharpening, before
region extraction. Members run sequentially and release decoded assets
between them. An [HDR highlight proof](#reviewing-an-hdr-export) of the
current edit returns two renditions from one file.
Normal proof ownership and an independently open Output preview remain supported.

## Editor region context

**Inspect region** beside zoom enters a temporary selection tool. Drag to create,
move or resize; use numeric X, Y, Width and Height for exact coordinates,
**Locate at 100%** to navigate to it, or **Clear** to remove it. Drawing and hit
testing follow committed presentation geometry. Middle-button panning remains
available; crop, mask brushes and pickers own mutually exclusive tools. Escape,
window blur or lost capture cancels unfinished input while retaining the last
committed rectangle.

The rectangle changes no edit history and sends no message. It remains across
zoom/pan and tonal edits while the grid is valid; changing photo or geometry
clears it. Console shows pending context. Prompt capture flushes edits and
revalidates photo/grid before freezing an immutable region for that turn. Stale
context fails rather than inspecting the whole photo. The assistant chooses
resolution and encoding for each request.

## HDR review

[Issue #286](https://github.com/VaclavKlima/Irodori/issues/286) adds optional
`inspection.hdrView` to photo previews, saved-version comparisons and output
proofs. Preview context lists the available views on HDR sources. Omit
`inspection.hdr`. That flag requests real HDR image transfer and still refuses.

For HDR intent, take the ordinary overview and capture the starting edit with
`{"hdrView":"overlay"}` and `{"hdrView":"highlights"}` in separate requests.
Repeat on the confirmed final revision with matching framing and scale. The
neutral Before image cannot stand in for an existing treatment. Keep explicit
SDR deliverables on the SDR proof workflow.

| View                   | Reading the SDR image                                                                                                                                                                                       |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `overlay`              | On a dim gray background, cyan marks luminance above 1× reference white, yellow above 2×, orange above 4× and magenta above 8×. The highest band wins, including across reduced pixels. PNG is the default. |
| `highlights`           | Divide linear HDR by ten to inspect the full nominal highlight range.                                                                                                                                       |
| `-1ev`, `-2ev`, `-3ev` | Divide by two, four or eight to inspect progressively brighter detail at a fixed scale. No exposure or history change.                                                                                      |

Each member's `hdrReview` includes the domain, native pixel count, peak luminance
relative to white and cumulative counts above each threshold. The GPU scans
every pixel in the native bounds before reduction. These Float32 measurements
describe the rendered pixels. Rounding near thresholds can differ from exact
service classifications. A bright area can retain detail. Keep display
headroom, gamut limits, clipping and sensor saturation separate, using
[photo diagnostics](hdr-analysis.md#console-diagnostics) where available.

Photo review reads final linear Rec.2020 strips after the existing processing
and rendering stages, including curves, masks and Texture. HDR output proof
reads the reconstructed JPEG or HEIC at export dimensions after encoding.
SDR-only sources and SDR proofs refuse HDR review. The common worker uses
bounded Dawn buffers, the existing Lanczos3 resize for the color views and
the normal SDR transfer encoders. Conversion to sRGB can limit saturated
colors. Each view allows up to 4,194,304 delivered pixels, with the usual
payload and resource checks. Use a smaller region for native detail.

### Regional measurements and clipping maps

Select an area with the existing grid-bound `region`. Read the same region
before and after editing. Every HDR view reports native measurements before
image reduction in `hdrReview`. The HDR preview's delivered image remains SDR.

- `region.percentilesWhite` gives the 5th, 50th, 95th and 99th percentiles of
  luminance relative to white. The GPU uses nearest ranks in 1/16-stop bins
  from −24 to +8 stops, with a separate zero bin. Values outside the range
  use the nearest endpoint. Compare the upper percentiles with the peak to
  distinguish a small glint from a broad bright sky.
- `region.localContrast` averages the absolute difference divided by the sum
  for horizontal and vertical neighbors in the region. Each pair counts once,
  even across strips. Values are quantized in steps of 1/255. Two black pixels
  contribute zero. A single pixel returns null. Noise and edges both affect
  this measure, so inspect the image before adjusting detail.
- `simulations` gives clipped pixel counts and percentages at 2×, 4× and 8×
  white with Display P3 primaries. These are modeled channel limits. They do
  not predict another device's tone mapping. Photo readings also include
  `sdr.highlightPercent` and `sdr.shadowPercent` from the actual SDR rendition
  at 8-bit sRGB endpoints (any channel at 255 or all at zero). Use the ordinary
  preview and SDR diagnostics to see that rendition.

For a map of a display limit, request `irodori_get_photo_preview` with
`inspection` set to `{"hdrView":"overlay","clippingTarget":"p3-4x"}`.
Use `p3-2x` or `p3-8x` for the other simulations. For the actual HDR frame,
replace the preset with an object containing the current `targetGeneration`.
This is a current-edit request. Ask for `hdrSpots` separately. A stale
display or mismatched frame rejects a live request.

The map uses red for luminance above headroom, magenta for a negative
converted channel and yellow for a channel above the output peak, in that
priority order. Each reduced pixel keeps the highest-priority warning.
`hdrReview.clipping` counts overlapping causes separately. The clipped total
counts a pixel once if any converted channel is outside the output range.
The same counts accompany current-display spot requests. These Float32
measurements also work through masks, Texture and curves. The separate
exact-analysis tools retain their existing restrictions.

### Reviewing an HDR export

After export preparation, request `irodori_get_output_proof` with the intended
settings and `inspection.hdrView` set to `highlights`. Omit `comparison`.
One encode and decode returns two `after` images with matching geometry.
`proofRendition` identifies `hdr-highlights` and `sdr-primary`. Check bright
detail in the reconstruction and contrast in the embedded SDR image before
starting an authorized export. A failed transfer refuses the pair. Explicit
neutral Before and Before/After requests keep their original meanings.
Proofing alone never starts an export or changes a destination.

### Checking points against the current display

Read `irodori_get_photo_presentation_context` before editing, after the final
confirmed edit and after display changes. The monitor reports `headroom` as a
multiple of reference white. `peak` is the renderer's channel limit for the
active target. Even a monitor with positive HDR headroom can show an SDR frame.
Require both `workspaceTarget.mode` and `frame.mode` to be `hdr` and
`frame.status` to be `presented` before assessing HDR output.

Use the overlay to locate the brightest area, neighboring detail and a
representative subject or foreground. On `irodori_get_photo_preview`, include
`inspection.hdrSpots` with the highlight view of the current edit. Supply
`gridIdentity` from preview context and one to eight `points` with integer
`x` and `y` measured from the top left, starting at zero. Coordinates always
refer to the full committed photo grid and must lie inside the requested
region. Reuse points across exposure changes. Choose them again after a crop
or other grid change. Neutral Before, pairs, saved comparisons and decoded
output proofs do not accept spots.

Each entry in `hdrReview.spots` reports the native linear Rec.2020 RGB,
luminance relative to white and stops above white (null at zero or below).
The worker reads the final edited strips, including local masks, Texture and
curves, before resizing or dividing for the darker view. Request order is
preserved. These readings complement the separate `irodori_get_photo_pixel`
tool for working, content and output values where exact sampling is available.

Include `hdrSpots.targetGeneration` from presentation context to obtain
`hdrReview.display` and modeled `output` on each spot. A missing, changed
or non-HDR presentation refuses the comparison. Refresh context, or omit
the generation for content alone. `exceedsHeadroom` compares content
luminance to reported headroom. `clipped` checks converted channels against
the active output limits and `gamutLimited` identifies negative channels.
A saturated color can clip even when its luminance fits. These flags describe
only the chosen spots. Use regional diagnostics for wider claims. Preserve
highlight detail in the master when a limitation is specific to one screen.
The model has no calibrated luminance measurement or access to the viewer's
perception.

### Signed-in controls on December 31, 2026

On Apple M4 Pro, macOS 27.2.1, two counterbalanced conversations per condition
used Codex CLI 0.180.0, OpenAI and `gpt-6.3-astra`. Two 384 × 384 gain-map
JPEGs hid a circle and a plus behind identical gray SDR pixels. Independent
reconstruction recovered both shapes. The model recognized **0/4** HDR-only
shapes, **4/4** ordinary visible controls and **2/2** blanks in 20.733 s.
The same shapes and a neutral blank, passed through the GPU review helper
and encoded as PNG, yielded **4/4** shapes and **2/2** blanks for each of
overlay and highlights in 24.328 s combined. All 22 payload hashes matched
the local client records.

The harness used isolated sign-in, the installed 0.3.15 hook and stdio MCP
bridge, the request gate and a synthetic preview endpoint. This tests shape
recognition. It does not measure photographic quality, physical luminance or
provider-side processing. The tests give no basis for enabling strict HDR transfer.

A separate signed-in edit used the new generated policy, compiled MCP bridge,
request gate, actual photo library and processing workers. The prompt asked
for a −0.25 EV HDR edit and a check of the bright areas without naming tools.
The model requested both views at revisions 0 and 1, reported a peak change
from 4.12× to 3.46× white and a count change from 4,845 to 4,160 above white
on the generated 321 × 65 gain-map JPEG. Only exposure changed, Undo was
available and there was no export. This 22.320 s check used an isolated service
harness with the prompt hook. It did not exercise the interactive terminal.

A follow-up 39.849 s signed-in turn asked for the same change and a highlight
check on the user's display without prescribing tools. A restricted request
gate forwarded chart operations to an isolated foreground Electron instance.
The agent checked both presented revisions on the same Display P3 WebGPU HDR
target (16× reported headroom and peak). It sampled the same eight spots
with the highlight views. At (222, 32) content and modeled output fell from
4.027× to 3.387× white. No sampled channel clipped. All six client image
hashes matched. Only exposure changed, Undo was available and nothing was
exported. This checks tool selection and execution on a synthetic chart.

With the final guidance, a separate signed-in turn asked “Check how this
photo will look in an HDR JPEG export on both HDR and ordinary screens.
Do not start the export or change the photo.” The agent prepared the same
321 × 65 chart, checked an overlay and requested three highlight proofs.
Each returned distinct HDR and SDR images. It identified the red HDR patch
and gray SDR primary, discussed the simulated limits and disposed of the
preparation in 44.401 s. The harness allowed neither editing nor export.
Revision zero was unchanged. This tests selection of the paired proof
without tool names in the user prompt. It does not enforce model behavior
or test an actual file delivery.

### Matched photographic edits

On December 31, 2026 the same Mac and signed-in CLI ran `gpt-6.3-astra`
at high reasoning effort against isolated foreground Electron profiles.
Each tracked photograph started fresh in both conditions. The control
retained source metadata, ordinary previews and SDR statistics. Its policy
described that restriction and the harness refused four attempts to use HDR
views. The HDR condition had the review tools, display context and exact
diagnostics. Both used the request gate and this prompt, with matching
credits added for the two JPEGs.

> Give this photo a natural tonal finish. Keep texture in bright areas and
> visible detail in the shadows without flattening the mood. Evaluate HDR if
> available. Use only global Light sliders, in one edit, then check the result.
> Do not crop or export. Briefly summarize.

Each completed turn produced one edit and no export. All three Sony ZV-1A
RAWs received display-aware spot checks before and after the HDR-aware edit.
The table gives peak rendered luminance divided by reference white. The
observations use SDR and fixed −2 EV views alongside native measurements.

| RAW                         | Original | SDR-only tools | HDR tools | Observation                                                                                                                                              |
| --------------------------- | -------: | -------------: | --------: | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Forest, `DSC03277.ARW`      |   2.223× |         2.650× |    2.009× | Both opened up the trunks. The HDR-aware edit kept the canopy darker and more of the sky within a simulated 2× Display P3 limit.                         |
| Dogs in fog, `DSC03280.ARW` |   0.490× |         1.269× |    1.147× | Both revealed fur detail. The HDR-aware edit kept the mist darker. Luminance exceeded white in 6.62% of its pixels compared with 25.13% for the control. |
| High ISO, `DSC03489.ARW`    |   0.424× |         0.960× |    0.787× | Both retained carpet texture and visible noise. The HDR-aware edit lifted exposure by 0.78 EV and the control by 1.10 EV. Neither reached white.         |

In the forest, the simulated 2× P3 channel limit flagged 448,291 pixels in
the original, 991,967 in the control and 416 in the HDR-aware edit out of
20,067,760. On the reported display the last edit had 52 negative channel
warnings and no high channel or luminance overflow. These numbers describe
different limits. A low warning count alone does not establish better
photographic quality.

Both JPEGs were SDR controls. Both edits kept the silhouettes in
[Sunset through branches](https://commons.wikimedia.org/wiki/File:Sunset_through_branches_0528.jpg)
(Victor Glassmov, CC BY-SA 4.0) without recovering detail in the sun, and
preserved the bright stars in [the Milky Way field](https://www.eso.org/public/images/eso0106a/)
(AURA via ESO, CC BY 4.0). Both starfield edits reduced the SDR overview's
573 bright endpoint pixels to zero. The HDR-aware turns used no HDR views
on these SDR images.

The completed HDR-aware turns took 202 s for the forest, 164 s for the dogs
and 123 s indoors. The corresponding SDR-only turns took 46, 57 and 40 s.
The first forest and indoor attempts reached the harness's 185 s timeout
after editing. Fresh retries with a 420 s guard supplied the observations
above. Each scene has just one completed pair. Runs overlapped and model
choices varied. These observations cannot establish a quality ranking or
a performance guarantee.

To isolate the delay, a separate serial check after presentation of the
unedited 3662 × 5480 forest RAW at 16× reported headroom took 3.741 s for
the ordinary overview, 1.533 s for the HDR overlay, 3.421 s for highlights
with eight projected spots, 1.505 s for the current clipping map and 52.083 s
for exact output statistics. Each tool ran once with shared caches and no
model calls. Console guidance now asks the model to reuse the HDR readings
for routine decisions and request exact measurements when needed.

One separate forest turn with the final guidance and the same user prompt
finished in 77.506 s. It used the same seven projected points before and
after editing, regional highlight views and 2× clipping maps without a
duplicate statistics call. It correctly reported a change from 2.23% to
0.14% outside the simulated target (27,504 pixels after this edit) and
disclosed the SDR transfer. It chose a different edit from the paired
trial. Timing and final pixels can vary between conversations.

## HDR capability and remaining acceptance

Extended images explicitly identify source dynamic range and delivered SDR
rendition, including HDR sources. Available source metadata is reported without
invented luminance measurements. Strict HDR image delivery is unavailable until
an exact client/version/model/transport combination is qualified. There is no
qualified combination in this delivery. HDR plus lossless encoding is unsupported.
The accepted ISO gain-map JPEG codec remains the production HDR codec; enabling
HDR transport requires its separate qualification, not a fallback conversion.

The [official OpenAI image documentation](https://developers.openai.com/api/docs/guides/images-vision)
checked on November 8, 2026 describes image preprocessing and metadata limitations;
it does not establish preservation of HDR values or gain maps through vision.
This absence is why the client capability remains unqualified. Native SDR image
delivery does not establish how a model preprocesses pixels or prove physical
HDR brightness. True HDR client/physical-display acceptance remains in
[#57](README.md#task-57); regional histograms/clipping remain in
[#61](README.md#task-61).

### Managed Console HDR delivery checkpoint — issue #82

A focused background check used the built Irodori 0.2.0 application on an Apple
M4 Pro with macOS 26.7 (25G229), Electron 44.3.0 and an isolated temporary
library. The tracked CC0 Sony ZV-1 RAW was presented by `webgpu-hdr` in Display
P3 at a reported target headroom of 1.0625×. The managed presentation context
identified the same confirmed revision and display generation before and after
the image requests.

The real compiled MCP and managed prompt gate returned a matched 192 × 128
Before/After pair for that revision. Independent decoding verified two distinct
8-bit sRGB JPEGs with matching geometry and no supported ISO gain maps. The
strict HDR pair request returned the unqualified-client reason and zero images.
The single check passed in 9.7 seconds. It used an MCP SDK client and a Codex PTY
stand-in. The [diagnostic receipt](../../artifacts/issue-82-hdr-console/summary.md)
records exact bundle and fixture hashes, display reports and profile cleanup.

An independent loopback control gave Codex CLI 0.170.0 a synthetic ISO gain-map
JPEG and an SDR-only JPEG with identical decoded SDR primary pixels over MCP
stdio. With `gpt-5.4` configured for a fake Responses endpoint, the CLI
forwarded both JPEGs byte for byte, including the ISO gain map. The
`gpt-6.2-sol` configuration did not expose the MCP tool to the fake endpoint,
so only the `gpt-5.4` loopback route has this byte-preservation evidence. The
[loopback receipt](../../artifacts/issue-82-hdr/cli-controls/receipt.json) covers
local serialization. Provider decoding and live model interpretation require
an isolated authenticated qualification with controlled gain-map images. Keep
strict HDR gated under [#82](https://github.com/VaclavKlima/Irodori/issues/82).

### Signed-in gain-map control — issue #82

The two blinded orders ran in fresh conversations through the authenticated
Irodori Console, Codex CLI 0.170.0, the OpenAI provider and `gpt-6.2-sol`. The
test-only copy of the MCP bridge emitted the synthetic controls after the
normal hook, managed request and revision checks. Each order contained two
ISO gain-map JPEGs with independently verified above-white shapes and an SDR
blank. All three decoded to identical SDR pixels. The app used a separate
temporary profile and a synthetic managed photo.

The Codex tool-result events retained all six JPEGs in order with matching
hashes, and both turns completed in 17.19 seconds combined. The model called
all six images blank, scoring **0/4 hidden shapes and 2/2 blank controls**.
This route fails visual qualification. The evidence identifies what reached
the client and what the model reported. The provider's image preprocessing
step remains unobserved. See the [blinded score](../../artifacts/issue-82-hdr/live/score.json).

Managed photo preview and output proof attach `displayMismatch` when the same
photo and revision have a reported presented HDR frame. The notice describes
the HDR frame and the delivered SDR image, with the display generation for
attribution. Console instructions require disclosing this mismatch and using
revision-bound HDR statistics or pixels for highlight and clipping judgment.
The export format stays independent of the proof image's SDR transfer rendition.
The [focused Mac run](../../artifacts/verification/2026-11-18T11-37-20.195Z-check-QKQLGq/summary.md)
reported 1,089 passes, zero failures, and 34 skips in the shared checks. A
[rebuilt-app check](../../artifacts/issue-82-hdr-console/run-notice-01/managed-hdr-pair-managed-M-9b1f0--for-the-current-HDR-source/receipt.json)
passed in 9.4 seconds. Both rendered SDR members matched the original test
bytes, and the notice accompanied each image for the matched HDR frame.

Focused verification targets and local evidence are recorded below. Historical
Console/output-proof evidence retains its original scope; transport stand-ins do
not establish authenticated live-model visual quality or HDR capability.

## Focused verification

Targets: `inspection-model`, `inspection-preview-service`,
`inspection-preview-gpu`, `inspection-proof`, `inspection-proof-gpu`,
`inspection-mcp`, `inspection-region-model`, `inspection-region-ui` and
`inspection-region-presentation-ui`. Existing `agent-policy`,
`agent-photo-preview`, `export-proof-service`, `export-proof-rendering`,
`export-proof-mcp` and `sunflower-fidelity` cover affected ownership and legacy
behavior. No comprehensive checkpoint or processing benchmark was requested.

Local acceptance uses isolated macOS profiles, committed raster and Sony RAW
photographs, a generated authored gain-map HDR input and synthetic merge working
assets. The merge region case includes masks, curves, denoising/sharpening and
more than 64 KiB of geometry to exercise actual worker IPC delivery. It compares
region pixels against the corresponding complete render. The export worker waits
for terminal IPC delivery before disconnecting; this prevents dropping large RAW
lens geometry results. No alternate processing backend or numerical gate is added.

Editor checks cover rectangle creation/move/resize, numeric validation,
Escape/window blur/capture cancellation, middle-button panning, post-flush prompt
freezing, photo/grid invalidation and the 1100 × 700 Console-open layout. A delayed
RAW GPU submission holds zoom/pan pending while region drawing stays on committed
presentation geometry. The minimum-size screenshot was visually inspected.

These are local macOS checks. Bazzite/Linux, Windows, native foreground pointer
lock/focus acceptance, authenticated live-model image interpretation and physical
HDR display assessment were not repeated. Managed MCP transport and trusted-hook
stand-ins verify image delivery and immutable context without establishing how a
live model preprocesses image pixels. No luminance measurements or regional
analysis from #61 are claimed.

### Local acceptance — November 8, 2026

**56 distinct focused and affected legacy cases pass** across the recorded runs.
Type checking, lint, formatting and the production build pass. The final follow-up
has **24 passed, zero failures/skips, 63.11 seconds**; slowest cases are real RAW
preview (13.53 s), two-source RAW memory ownership (9.06 s) and original-size
RAW/HDR output proof (8.70 s). No assertions or numerical tolerances were removed.
The independent reduced-proof reference uses direct scalar linear-light Lanczos3;
it preserves the existing maximum-three-byte small integration gate.

The [consolidated evidence](../../artifacts/verification/inspection-acceptance-2026-11-08/summary.md)
links exact invocations and limitations. Broad cheap Node selection additionally
has 917 passes and 34 platform/capability skips; three unchanged development-launcher
lifecycle cases time out locally, including a focused rerun outside the sandbox.
Those failures remain recorded and no comprehensive checkpoint pass is claimed.
