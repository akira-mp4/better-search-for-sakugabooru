"""Turns the Real-ESRGAN "animevideov3" ncnn model files into ONNX (for Windows) and .weights (for Mac), with the same weights.

The result takes and returns plain 8-bit RGB pixels (1, height, width, 3), so nothing around it has to
convert numbers. ncnn finishes 2x and 3x by shrinking the 4x picture with a bicubic filter. The same filter
is written here as an ordinary convolution, which every graphics card can run.

The outermost pixels of what it returns are unreliable: SakugaEngine cuts frames into overlapping tiles and
drops them.

Usage: python convert_model.py <ncnn models folder> <output folder>     (needs numpy and onnx)
"""
import sys
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

FP16_TAG = 0x01306B47
NAME = "realesr-animevideov3"


def read_layers(param: Path, binary: Path) -> list[tuple]:
    """(kind, weights...) for every layer that has weights, in order."""
    data, pos, layers = binary.read_bytes(), 0, []

    def take(dtype, count):
        nonlocal pos
        out = np.frombuffer(data, dtype, count, pos)
        pos += out.nbytes
        return out

    for line in param.read_text().splitlines()[2:]:
        kind, _, n_in, n_out, *rest = line.split()
        opts = dict(o.split("=") for o in rest[int(n_in) + int(n_out):])
        if kind == "Convolution":
            out_ch, size = int(opts["0"]), int(opts["6"])
            tag = int(take("<u4", 1)[0])
            if tag != FP16_TAG or opts["1"] != "3" or opts["4"] != "1":
                raise ValueError(f"unexpected convolution: {line}")
            weight = take("<f2", size).reshape(out_ch, -1, 3, 3)
            pos += -pos % 4
            layers.append(("conv", weight, take("<f4", out_ch).astype("f2")))
        elif kind == "PReLU":
            layers.append(("prelu", take("<f4", int(opts["0"])).astype("f2").reshape(-1, 1, 1)))
    if pos != len(data):
        raise ValueError(f"{binary.name}: {len(data) - pos} bytes left over")
    return layers


def cubic(x: float) -> float:
    """ncnn's bicubic weights (a = -0.75)."""
    a, x = -0.75, abs(x)
    if x <= 1:
        return (a + 2) * x**3 - (a + 3) * x**2 + 1
    return a * x**3 - 5 * a * x**2 + 8 * a * x - 4 * a if x < 2 else 0.0


def shrink_kernels(scale: int) -> np.ndarray:
    """1-D filters turning 4 pixels into `scale` pixels. They reach 1 pixel outside the group of 4."""
    centers = [(i + 0.5) * 4 / scale - 0.5 for i in range(scale)]
    return np.array([[cubic(p - c) for p in range(-1, 5)] for c in centers])


def build(layers: list[tuple], scale: int) -> onnx.ModelProto:
    nodes, consts = [], []

    def const(name, value):
        consts.append(numpy_helper.from_array(np.ascontiguousarray(value), name))
        return name

    def node(op, inputs, output, **attrs):
        nodes.append(helper.make_node(op, inputs, [output], name=output, **attrs))
        return output

    x = node("Cast", ["pixels"], "as_float", to=TensorProto.FLOAT16)
    x = node("Mul", [x, const("to_unit", np.float16(1 / 255))], "unit")
    x = node("Transpose", [x], "planes", perm=[0, 3, 1, 2])
    first = x
    for i, (kind, *w) in enumerate(layers):
        if kind == "conv":
            x = node("Conv", [x, const(f"w{i}", w[0]), const(f"b{i}", w[1])], f"conv{i}", kernel_shape=[3, 3], pads=[1, 1, 1, 1])
        else:
            x = node("PRelu", [x, const(f"s{i}", w[0])], f"prelu{i}")
    # The network predicts what to add to the picture blown up 4x with plain square pixels. Each colour's 16
    # values are one 4x4 square, so adding the pixel to all 16 does the same thing with less memory.
    repeat = np.repeat(np.eye(3, dtype="f2"), 16, axis=0).reshape(48, 3, 1, 1)
    base = node("Conv", [first, const("repeat", repeat)], "base", kernel_shape=[1, 1])
    x = node("Add", [x, base], "square4")
    x = node("DepthToSpace", [x], "big4", blocksize=4, mode="CRD")
    if scale != 4:
        k = shrink_kernels(scale)
        weights = np.einsum("ay,bx->abyx", k, k).reshape(scale * scale, 1, 6, 6)
        x = node("Pad", [x, const("edges", np.array([0, 0, 1, 1, 0, 0, 1, 1], "i8"))], "padded", mode="edge")
        x = node("Conv", [x, const("shrink", np.tile(weights, (3, 1, 1, 1)).astype("f2"))], "shrunk", group=3, kernel_shape=[6, 6], strides=[4, 4])
        x = node("DepthToSpace", [x], "big", blocksize=scale, mode="CRD")
    x = node("Transpose", [x], "rows", perm=[0, 2, 3, 1])
    x = node("Mul", [x, const("to_byte", np.float16(255))], "bytes")
    x = node("Add", [x, const("half", np.float16(0.5))], "rounded")
    x = node("Clip", [x, const("low", np.float16(0)), const("high", np.float16(255))], "clipped")
    node("Cast", [x], "upscaled", to=TensorProto.UINT8)
    graph = helper.make_graph(
        nodes, f"{NAME}-x{scale}",
        [helper.make_tensor_value_info("pixels", TensorProto.UINT8, [1, "height", "width", 3])],
        [helper.make_tensor_value_info("upscaled", TensorProto.UINT8, [1, "out_height", "out_width", 3])], consts)
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 12)], producer_name="sakuga-upscaler")
    model.ir_version = 7        # what the engine inside Windows 10 understands
    onnx.checker.check_model(model)
    return model


def write_weights(path: Path, layers: list[tuple], scale: int) -> None:
    """Just the numbers, in the order engine_mac.mm uses them. It builds the network itself."""
    rows = [(0, w[0], w[1]) if kind == "conv" else (1, w[0].reshape(-1, 1, 1, 1), None) for kind, *w in layers]
    if scale != 4:
        k = shrink_kernels(scale)
        rows.append((2, np.einsum("ay,bx->abyx", k, k).reshape(scale * scale, 1, 6, 6), None))
    with open(path, "wb") as f:
        f.write(b"SKG1" + np.array([len(rows)], "<u4").tobytes())
        for kind, weight, bias in rows:
            f.write(np.array([kind, *weight.shape[:3]], "<u4").tobytes() + weight.astype("<f2").tobytes())
            if bias is not None:
                f.write(bias.astype("<f2").tobytes())


def main(models: str, out: str) -> None:
    Path(out).mkdir(parents=True, exist_ok=True)
    for scale in (2, 3, 4):
        stem = f"{NAME}-x{scale}"
        layers = read_layers(Path(models) / f"{stem}.param", Path(models) / f"{stem}.bin")
        model = build(layers, scale)
        onnx.save(model, str(Path(out) / f"{stem}.onnx"))
        write_weights(Path(out) / f"{stem}.weights", layers, scale)
        print(stem, len(layers), "layers")


if __name__ == "__main__":
    main(*sys.argv[1:])
