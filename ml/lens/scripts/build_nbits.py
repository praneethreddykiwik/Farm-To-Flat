"""
Rebuild the shipped photo-search model in a form that gives the same answers on every processor
(15 Dec 2026).

Why: the shipped model was built with quantize_dynamic, which squeezes every layer's in-between
values (activations) to 8 bits on each photo. That (a) hit a saturating instruction on x86 servers
without VNNI, so production read every photo as potato or garlic, and (b) even where it works the
answer depends on the processor's fast path (held-out right-first-time 77.7% on a Mac's, 65.7% with
the exact maths).

MatMulNBits keeps only the WEIGHTS in 8 (or 4) bits, in small blocks each with its own scale, and does
the maths in float. Same file size at 8 bits, no activation rounding, no saturating instruction.

Nothing is retrained: the encoder is the same public CLIP ViT-B/16 (timm), and the head (our trained
part) is copied out of the shipped model, (see below).

Usage: HF_HUB_OFFLINE=1 python scripts/build_nbits.py <bits 8|4> <out dir>
"""
import json
import os
import shutil
import sys

import numpy as np
import onnx
import timm
import torch
from onnx import numpy_helper
from onnxruntime.quantization.matmul_nbits_quantizer import MatMulNBitsQuantizer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
API = os.path.join(ROOT, "..", "..", "apps", "api", "models", "lens")
bits, OUT = int(sys.argv[1]), sys.argv[2]
SHIPPED = sys.argv[3] if len(sys.argv) > 3 else os.path.join(API, "lens.onnx")
os.makedirs(OUT, exist_ok=True)
gate = json.load(open(os.path.join(API, "gate.json")))

shipped = onnx.load(SHIPPED)
init = {i.name: numpy_helper.to_array(i) for i in shipped.graph.initializer}
# The head was meant to stay in float, but quantize_dynamic's exclude list named a node that does not
# exist, so it was stored as int8 per output with one scale each (zero point 0): recover it exactly as
# the shipped model used it.
assert not init["head.weight_Transposed_zero_point"].any()
W = (init["head.weight_Transposed_quantized"].astype(np.float32) * init["head.weight_Transposed_scale"]).T
b = init["head.bias"]
assert W.shape == (len(gate["keys"]), 768), W.shape


class Lens(torch.nn.Module):
    def __init__(self):
        super().__init__()
        self.enc = timm.create_model(gate["arch"], pretrained=True, num_classes=0)
        self.head = torch.nn.Linear(768, len(gate["keys"]))
        self.head.weight.data = torch.tensor(W)
        self.head.bias.data = torch.tensor(b)

    def forward(self, x):
        return self.head(torch.nn.functional.normalize(self.enc(x), dim=-1))


fp32 = os.path.join(OUT, "lens.fp32.onnx")
torch.onnx.export(Lens().eval(), torch.randn(1, 3, gate["size"], gate["size"]), fp32, input_names=["image"],
                  output_names=["logits"], opset_version=17, dynamo=False,
                  dynamic_axes={"image": {0: "n"}, "logits": {0: "n"}})
m = onnx.load(fp32)
q = MatMulNBitsQuantizer(m, bits=bits, block_size=32, is_symmetric=True, accuracy_level=0,
                         nodes_to_exclude=["/head/Gemm", "/head/MatMul"])
q.process()
onnx.save_model(q.model.model, os.path.join(OUT, "lens.onnx"))
shutil.copy(os.path.join(API, "gate.json"), os.path.join(OUT, "gate.json"))
print(f"{bits}-bit model", round(os.path.getsize(os.path.join(OUT, 'lens.onnx')) / 1e6), "MB;",
      "fp32", round(os.path.getsize(fp32) / 1e6), "MB", flush=True)
