"""Reproduce the bundled EoMT-S graph from its pinned ONNX export and official weights."""

import argparse
import hashlib
import importlib.metadata
from pathlib import Path
import platform
import urllib.request

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
from safetensors.numpy import load

CHECKPOINT = "tue-mps/coco_panoptic_eomt_small_640_2x/resolve/10f5326794a8ce7e0e975791033ae1c13aec3767"
EXPORT = "jessolmstead/greycard-sky/resolve/c30732066a8e738b971a458906af01ca02174728"
# Each local name maps to the original path, byte count and SHA-256.
SOURCES = {
    "model.safetensors": (f"{CHECKPOINT}/model.safetensors", 95927796, "516b0b23acace639cc27739593881dda1c0010b3bec06aae138b615717fb8855"),
    "eomt.onnx": (f"{EXPORT}/eomt-s-coco-640.onnx", 96025182, "805ed0fb363784811a7f3979335c2c64a7d40f91ae943326f79a56ff477f372d"),
}
OUTPUT = (1, 133, 160, 160)
GRAPH = (96025697, "dd16a542f7693a595c276eb0acf390582a3a01d1e9819aeb46aec257da9bba83")


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def checked(path, size, digest):
    if path.is_symlink() or not path.is_file() or path.stat().st_size != size:
        raise ValueError(f"Expected a regular {size}-byte file at {path}.")
    data = path.read_bytes()
    if sha256(data) != digest:
        raise ValueError(f"Unexpected SHA-256 for {path}.")
    return data


def download_missing(root):
    root.mkdir(parents=True, exist_ok=True)
    for name, (source, size, digest) in SOURCES.items():
        path = root / name
        if path.exists():
            continue
        with urllib.request.urlopen(f"https://huggingface.co/{source}", timeout=180) as response:
            data = response.read(size + 1)
        if len(data) != size or sha256(data) != digest:
            raise ValueError(f"Unexpected download for {name}.")
        with path.open("xb") as output:
            output.write(data)


def verify_weights(graph, checkpoint):
    # The loss buffer and disabled attention masks have no inference counterpart.
    weights = load(checkpoint)
    if np.any(weights.pop("attn_mask_probs")):
        raise ValueError("Unexpected masked attention in the official model.")
    del weights["criterion.empty_weight"]

    def key(array):
        if array.dtype != np.float32:
            raise ValueError("Expected FP32 weights.")
        return array.shape, sha256(array.tobytes())

    remaining = {key(v): name for name, v in weights.items()}
    # The exporter adds a batch dimension to queries and transposes projections.
    for value in graph.initializer:
        tensor = numpy_helper.to_array(value)
        if value.name == "onnx::Expand_1702":
            tensor = tensor.squeeze(axis=0)
        if key(tensor) not in remaining and tensor.ndim == 2:
            tensor = tensor.T
        if remaining.pop(key(tensor), None) is None:
            raise ValueError(f"No matching checkpoint tensor for {value.name}.")
    if remaining or len(graph.initializer) != len(weights):
        raise ValueError("Checkpoint coverage is incomplete.")
    return len(weights)


def prepare(root):
    graph_file = checked(root / "eomt.onnx", *SOURCES["eomt.onnx"][1:])
    checkpoint = checked(root / "model.safetensors", *SOURCES["model.safetensors"][1:])
    model = onnx.load_model_from_string(graph_file)
    graph = model.graph
    matched = verify_weights(graph, checkpoint)
    for name, values in {
        "start": [0], "stop": [133], "axis": [2],
        "flat_shape": [1, 200, 160 * 160], "semantic_shape": OUTPUT,
    }.items():
        graph.initializer.append(numpy_helper.from_array(np.array(values, dtype=np.int64), name))

    def append(op, inputs, output, **attrs):
        graph.node.append(helper.make_node(op, inputs, [output], name=output, **attrs))

    # Normalize with the no-object logit present, then drop that class.
    append("Softmax", ["class_queries_logits"], "classes", axis=-1)
    append("Slice", ["classes", "start", "stop", "axis"], "objects")
    append("Transpose", ["objects"], "scores", perm=[0, 2, 1])
    append("Sigmoid", ["masks_queries_logits"], "masks")
    append("Reshape", ["masks", "flat_shape"], "flat_masks")
    append("MatMul", ["scores", "flat_masks"], "flat_semantic")
    append("Reshape", ["flat_semantic", "semantic_shape"], "semantic")
    del graph.output[:]
    graph.output.append(helper.make_tensor_value_info("semantic", TensorProto.FLOAT, OUTPUT))
    onnx.checker.check_model(model)
    result = model.SerializeToString()
    if (len(result), sha256(result)) != GRAPH:
        raise ValueError("The derived graph differs from the pinned candidate.")
    with (root / "semantic.onnx").open("xb") as output:
        output.write(result)
    print(f"{matched} matching tensors, {len(result)} bytes, SHA-256 {sha256(result)}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path("artifacts/sky-selection/conversion"))
    parser.add_argument("--download", action="store_true", help="Download missing pinned inputs.")
    args = parser.parse_args()
    if platform.python_version() != "3.12.16":
        parser.error("Use an isolated Python 3.12.16 environment.")
    for pin in Path(__file__).with_name("requirements.txt").read_text().splitlines():
        if not pin or pin.startswith("#"):
            continue
        package, version = pin.split("==")
        if package != "opencv-contrib-python-headless" and importlib.metadata.version(package) != version:
            parser.error(f"Install the pinned dependencies, including {pin}.")
    if args.download:
        download_missing(args.root)
    prepare(args.root)


if __name__ == "__main__":
    main()
