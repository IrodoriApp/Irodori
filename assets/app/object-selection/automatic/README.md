# Automatic sky and background models

The isolated Node worker loads one FP32 graph at a time with the native
WebGPU provider in ONNX Runtime 1.31.1. Setup and inference run offline.
A GPU failure leaves existing masks unchanged and allows an explicit retry.

## Select Sky

[TU/e's EoMT-S checkpoint](https://huggingface.co/tue-mps/coco_panoptic_eomt_small_640_2x/tree/10f5326794a8ce7e0e975791033ae1c13aec3767)
and the [Greycard ONNX export](https://huggingface.co/jessolmstead/greycard-sky/tree/c30732066a8e738b971a458906af01ca02174728)
use the [MIT license](LICENSE-EoMT.txt). The [training configuration](https://github.com/tue-mps/eomt/blob/aa017c34afbe023de9462b17ae6067b52fef9867/configs/dinov2/coco/panoptic/eomt_small_640_2x.yaml)
identifies a [DINOv2 backbone](https://github.com/facebookresearch/dinov2/blob/7764ea0f912e53c92e82eb78a2a1631e92725fc8/README.md#license)
under [Apache-2.0](LICENSE-DINOv2.txt). See [NOTICE](NOTICE) for credits and changes.

Irodori adds a semantic output to the fixed 640 × 640 export. It combines
200 predictions into 133 COCO class scores on a 160 × 160 grid, preserving
the original weights. The worker fits each photo inside the input, pads on
the right or bottom, and runs ImageNet-normalized color and luminance views
sequentially. It maps the unpadded image back to the 128 × 128 RGB guide.
Sky (119) and tree (116) predictions help distinguish gaps in foliage from
other regions, including water. The guide and colors sampled from confident
sky regions refine the native-size coverage. Inspect fine edges before accepting.

## Select Background

The [BiRefNet Lite ONNX export](https://huggingface.co/CoderViking/birefnet-lite-onnx/tree/dc06453148f01ef4131f17e9b791345e32e8ee78)
remains unchanged under [MIT](LICENSE-BiRefNet.txt). It receives a 1024 × 1024
ImageNet-normalized input. The worker inverts the predicted foreground
probability and uses the existing RGB guide to reconstruct native coverage.

## Packaging and verification

Copy this directory including all licenses and [NOTICE](NOTICE).
[The manifest](manifest.json) pins each chunk, gzip archive, reconstructed graph
and source revision. Two sky chunks and four background chunks total
**254,145,741 bytes**. The reconstructed graphs are 96,025,697 and 199,681,624
bytes respectively. Each chunk is at most 49 MiB.

Run `npm run setup:object-selection` for offline verification of all model
bytes, including SAM. Append `-- --output <directory>` to reconstruct the
four ONNX files. See the [reproduction and reference checks](../../../../scripts/research/sky-selection/README.md)
and [selection contract](../../../../docs/features/sky-background-selection.md)
for independent numerical tests and photographic limitations.
