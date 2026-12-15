"""Build lens.onnx, the "eyes" of Drishti: a photo in, 768 numbers out. What those numbers mean is learned
separately (head.bin, scripts/drishti_train.py), so this file only changes if the encoder itself changes.

Weights are stored in 8 bits, small blocks each with its own scale, and the maths is done in float
(MatMulNBits). Never use quantize_dynamic here: 8-bit maths overflows on x86 servers without VNNI, which is
how production came to read every photo as potato (15 Dec 2026; see build_nbits.py).

Usage: LENS_ENC=<timm encoder> HF_HUB_OFFLINE=1 python scripts/build_eyes.py <out dir> [block size]
"""
import os
import sys

import numpy as np
import onnx
import onnxruntime as ort
import timm
import torch
from onnxruntime.quantization.matmul_nbits_quantizer import MatMulNBitsQuantizer

out, block = sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 128
os.makedirs(out, exist_ok=True)
enc = timm.create_model(os.environ["LENS_ENC"], pretrained=True, num_classes=0).eval()
for m in enc.modules():
    if hasattr(m, "fused_attn"):
        m.fused_attn = False
tmp = os.path.join(out, "fp32.onnx")
x = torch.randn(1, 3, 224, 224)
torch.onnx.export(enc, x, tmp, input_names=["image"], output_names=["features"], opset_version=17, dynamo=False)
q = MatMulNBitsQuantizer(onnx.load(tmp), bits=8, block_size=block, is_symmetric=True, accuracy_level=0)
q.process()
f = os.path.join(out, "lens.onnx")
onnx.save_model(q.model.model, f)
os.remove(tmp)
size = os.path.getsize(f)
with torch.no_grad():
    a = enc(x).numpy()[0]
b = ort.InferenceSession(f, providers=["CPUExecutionProvider"]).run(None, {"image": x.numpy()})[0][0]
print(f"{size / 1e6:.1f} MB ({size / 2**20:.1f} MiB), agreement with full precision "
      f"{float(a @ b / np.linalg.norm(a) / np.linalg.norm(b)):.5f}")
assert size < 100 * 2**20, "GitHub refuses files of 100 MiB or more"
