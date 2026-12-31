# Sky and background model reproduction

Production uses native WebGPU in the bundled Node worker. The separate Python
environments below are only for reproducing the graph and checking every
output against the original checkpoints. Keep models, references, profiles
and diagnostic images under ignored `artifacts/` directories.

## Reproduce the sky graph

Use isolated Python 3.12.16 and the conversion pins. Start with a new output
directory. Omit `--download` for offline reproduction from previously verified
inputs in that directory.

```sh
python3.12 -m venv artifacts/sky-selection/convert-env
artifacts/sky-selection/convert-env/bin/python -m pip install -r scripts/research/sky-selection/requirements.txt
artifacts/sky-selection/convert-env/bin/python scripts/research/sky-selection/prepare-sky.py --download
```

[The converter](prepare-sky.py) fetches only the pinned
[TU/e checkpoint](https://huggingface.co/tue-mps/coco_panoptic_eomt_small_640_2x/tree/10f5326794a8ce7e0e975791033ae1c13aec3767)
as `model.safetensors` and [Greycard ONNX export](https://huggingface.co/jessolmstead/greycard-sky/tree/c30732066a8e738b971a458906af01ca02174728)
as `eomt.onnx`. Both downloads must match the byte lengths and SHA-256 values
in the [model manifest](../../../assets/app/object-selection/automatic/manifest.json).
It matches all 242 FP32 initializers by shape and bytes, allowing transposed
linear layers and the query batch dimension. The disabled attention mask
probabilities and loss weight are excluded from this mapping.

Class softmax includes the no-object logit. Drop that class before multiplying
the 133 foreground and scene scores by the sigmoid masks. The resulting FP32
shape is `[1,133,160,160]`. The checked graph must match SHA-256
`dd16a542f7693a595c276eb0acf390582a3a01d1e9819aeb46aec257da9bba83`.
The converter writes `artifacts/sky-selection/conversion/semantic.onnx` once.
Use `--root` to choose another working directory. It never writes application assets.

The committed sky archive reproduces with the bundled macOS arm64 Node 24.23.0
runtime, `node:zlib` `gzipSync(graph, { level: 9 })`, split after 49 MiB.
Different zlib versions may compress the same graph differently. Verify the
delivered chunks offline with `npm run setup:object-selection`. The unmodified
[BiRefNet Lite export](https://huggingface.co/CoderViking/birefnet-lite-onnx/tree/dc06453148f01ef4131f17e9b791345e32e8ee78)
uses the same archive layout. Include the
[attribution and licenses](../../../assets/app/object-selection/automatic/NOTICE)
with the models. Historical [Mask2Former reproduction](https://github.com/VaclavKlima/Irodori/blob/v0.3.15/scripts/research/sky-selection/README.md)
applies only to builds using that earlier graph.

## Reproducible Mac official-weight qualification

The [original reference harness](https://github.com/VaclavKlima/Irodori/issues/118)
now checks the EoMT-S sky graph and the unchanged background graph. Use
Python 3.12.16 and a fresh reference directory. The macOS environment uses
PyTorch's macOS wheels. On Linux, install the CPU-only torch and torchvision
wheels from the PyTorch CPU index and use `reference-requirements.txt`.

```sh
python3.12 -m venv artifacts/sky-selection/reference-env
artifacts/sky-selection/reference-env/bin/python -m pip install -r scripts/research/sky-selection/reference-requirements-macos.txt
node scripts/research/sky-selection/model-reference-child.mjs prepare artifacts/sky-selection/model-reference
artifacts/sky-selection/reference-env/bin/python scripts/research/sky-selection/generate-model-reference.py artifacts/sky-selection/model-reference --models artifacts/sky-selection/reference-models --download
npm run verify -- --target automatic-selection-reference-gpu
```

The [bundled Node harness](model-reference-child.mjs) records original photograph,
generator and tensor hashes. It uses production sky input preparation for
Treesky, sunset and storm photographs in color and luminance, and the GPU
background sampler for the robin. The [FP32 generator](generate-model-reference.py)
authenticates the checkpoint files, configuration and reviewed BiRefNet sources
before loading. The download flag only permits missing pinned files. With
those files available, omit the flag for offline operation. Use fresh tensors
when changing the generator or input preparation. An alternate reference
directory can be supplied to the verification target via
`IRODORI_AUTOMATIC_REFERENCE_DIR`.

The independent CPU oracle uses PyTorch in evaluation mode, strict checkpoint
loading and torchvision deformable convolution for BiRefNet. EoMT-S class
probabilities and sigmoid masks are combined by `einsum('bqc,bqhw->bchw')`.
The test compares 20,428,800 sky-model scores and 1,048,576 background logits
against native WebGPU on identical little-endian FP32 inputs. Every value must
meet `abs(actual - reference) <= 1e-3 + 1e-3 * abs(reference)`. There must be
zero raw-grid changes in sky or tree argmax decisions, sky score comparisons
at 0.85, 0.15 and 0.5, or background logit comparisons at zero.

Both native profiles must contain only `WebGpuExecutionProvider`. Missing
references leave verification incomplete. Physical adapter observation on
Linux uses separate DRM evidence. On macOS, the native provider profile
does not identify the physical adapter.

## Sampling and edge checks

The [Torch sampling vectors](generate-sampling-reference.py) exercise the
shared GPU sampler at the existing `1e-6` RGB error bound. The 512-pixel
vectors describe that sampler's legacy mode. EoMT-S uses aspect-preserving
640-pixel input preparation. The official-weight comparison starts from the
exact prepared tensors and does not independently validate the resize.

[OpenCV and Float64 references](generate-guided-reference.py) check the common
RGB guided reconstruction at a one-byte tolerance. The OpenCV guide uses
0–255 RGB and epsilon scaled by 255² to avoid the normalized FP32 inverse
degeneracy. Check foliage recovery separately on the
[photographic probes](../../../assets/tests/references/sky-study/README.md).
Numerical agreement alone cannot establish photographic accuracy.
