# Select Sky photographic probes

[The landmark set](probes.json) covers 14 original photographs with 159 sky
and 257 non-sky probes in 37 groups. The points were chosen on the source
photographs and checked on magnified native crops. No predictions supplied
the labels. Keep the same coordinates for every model, including failures.

## What to measure

Check each file's SHA-256 and auto-oriented dimensions before scoring. Use
the full native R8 coverage after edge reconstruction, before manual edits or
inversion. A point at `[x, y]` samples a square of side `2 × radius + 1`
centred on that pixel, with zero-based coordinates from the top left. The
windows within each photo are disjoint.

For each group, average the bytes in each square, then give each square equal
weight. Report mean sky coverage for sky groups and mean spill for foreground
groups. Count sky windows above 200 and foreground windows below 50 using the
unrounded means. These cutoffs follow the existing
[orange sunset checks](../../../../tests/automatic-selection-gpu.spec.ts).
Retain those original single-pixel checks separately.

- **Treesky** pairs openings among needles and leaves with the needles,
  leaves, branches and mossy trunk. Keep these groups separate. Filling every
  gap can also wash out the narrowest foreground structures.
- **Sunset and storm** separate the sun and clouds from smaller openings
  through the trees. The ridge and bridge sample both sides of the skyline.
  The blue glass in the bridge is excluded because transmission is ambiguous.
- **Valley and lake** include water as non-sky, even where it reflects bright
  clouds. Mist obscuring distant mountains has no precise boundary here.
- **No-sky controls** use a regular nine-point grid per photograph. Also
  check whether the entire proposed mask is empty. A sparse grid can miss an
  isolated false detection. Record a processing error separately from a
  successful no-sky decision.

These are sparse appearance checks. They do not measure pixel-perfect alpha,
whole-image accuracy, or generalisation to unseen scenes. In particular,
blurred needles may occupy only part of a pixel. Review both the complete
mask and native crops for lost openings, halos and foreground spill.

## Reproduction

Run `npm run verify -- --target sky-photographic-gpu`. The
[photographic test](../../../../tests/sky-photographic-gpu.spec.ts) decodes
the auto-oriented sRGB originals to RGBA8 and invokes the bundled worker.
The result directory contains the seven positive PNGs and a per-group
`metrics.json`. A successful no-sky response is equivalent to zero
coverage everywhere and must leave no output file.

[The baseline](baseline.json) records the same measurements for the
[earlier model and reconstruction](https://github.com/VaclavKlima/Irodori/tree/d18923bd6f312f2881344452d7403cae1f9986ef/src/main/object-selection).
It was measured on Apple M4 Pro using bundled Node 24.23.0, native WebGPU
and the graph identified by the uncompressed SHA-256 in `model`. To reproduce,
use that revision's RGB and luminance passes at 512 × 512. Union the winning
sky labels on the 128 × 128 grid and apply the original radius-eight guided
filter to the same RGBA8 source. Score the unmodified coverage including any
false detections on the negative controls. Count all nonzero native bytes
before rounding the group means to two decimal places. The comparison needs
no earlier model files in a current checkout.

The test holds each positive group to its previous count except for the
explicit minimums for the canopy, storm openings and sunset silhouettes.
These protect fine foreground and admit the two observed misses on the blue
sky. All seven negative scenes must now be empty, including the robin, where
the old mask contained 413,770 nonzero pixels despite passing all nine landmarks.
These photographs informed the refinement settings. Use them to detect regressions. Generalization
to other photos remains unmeasured.

## Source credits

The original files are unchanged. Only sample locations and expected classes
are recorded here. Preserve the linked source credits, licenses and applicable
ShareAlike terms with any distributed crops or annotated images.

- [Sky selection](../../images/raster/wikimedia/sky-selection/README.md) includes
  photographs by Psydeffects, Victor Glassmov, Casimir Kromkowski and Arlo Barnes.
- [Landscape fixtures](../../../../tests/fixtures/photos/CREDITS.md) include
  the ridge and alpine lake by Luca Bravo and the valley by Nathalie Lays.
- [Object selection](../../images/raster/wikimedia/object-selection/README.md)
  supplies six no-sky scenes by Mohanraj55, Rezowan, Daderot, Philip Heron,
  Dhodges and Adrian Pingstone.
- [Tea leaves](../../images/raster/wikimedia/tea-leaves/README.md) by
  Arne Hückelheim supplies a foliage control without sky.
