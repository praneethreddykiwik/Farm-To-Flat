# Camera-lens model

The small image model that names the produce in a customer's photo (search → camera). The API asks it **first**,
and it answers on its own only when it is sure and the product is one its tests showed it gets right. Every other
photo goes to Groq, as before. Server code: `apps/api/src/lib/lens-model.js`. Model files: `apps/api/models/lens/`.
Switch it off without a deploy by setting `LENS_MODEL=off` on the server.

## Rebuild from scratch

```bash
cd ml/lens
uv venv --python 3.12 .venv && . .venv/bin/activate
uv pip install torch torchvision timm onnx onnxscript onnxruntime pillow requests numpy scikit-learn tqdm imagehash transformers
python scripts/fetch_mendeley.py rtx9ngb68j 2 banglavegnet224 resized_images_224x224   # BanglaVegNet
git clone --depth 1 https://github.com/marcusklasson/GroceryStoreDataset data/raw/grocerystore
python scripts/fetch_web.py          # Openverse + iNaturalist, ~17k photos (Openverse allows 1,000 requests a day)
python scripts/prepare.py            # junk filter, split by photographer/observation, near-duplicate removal
python scripts/make_catalogue_test.py
python scripts/probe.py vit_base_patch16_clip_224.openai     # caches CLIP features of every photo
PYTHONPATH=scripts python scripts/build_clip.py               # head, gate, ONNX export
# per-channel 8-bit version (87 MB), then set the gate on IT, since it is what ships:
python -c "from onnxruntime.quantization import *; quantize_dynamic('runs/clip/lens.fp32.onnx','runs/clip/lens.pc.onnx',weight_type=QuantType.QInt8,per_channel=True,nodes_to_exclude=['/head/Gemm'])"
PYTHONPATH=scripts python scripts/finalize_int8.py
python scripts/make_credits.py
cp runs/clip/lens.pc.onnx ../../apps/api/models/lens/lens.onnx && cp runs/clip/gate.json ../../apps/api/models/lens/
```

`data/` and `runs/` are not committed.

## The model

OpenAI CLIP ViT-B/16 image encoder (MIT licence), kept frozen, with a logistic-regression head trained on our
photos, compressed to 8-bit (87 MB). A fine-tuned MobileNetV4 (`train.py`, `evaluate.py`) was tried first and
rejected: 35% on the catalogue phone-like set against CLIP's 55%. Apple's MobileCLIP was ruled out because its
weights are licensed for research only.

Results of the shipped model (`runs/clip/report.txt`), on test photos NOT used to set the gate, compressed the
way the app sends them (JPEG quality 0.55):

|                                        | answered by our model     | right              |
| -------------------------------------- | ------------------------- | ------------------ |
| produce photos (1,126)                 | 23.7%                     | 264 of 267 (98.9%) |
| catalogue phone-like (300)             | 14.0%                     | 42 of 42           |
| photos of things we don't sell (1,035) | 5 wrongly answered (0.5%) |                    |

25 products are allowed; every other photo goes to Groq. The server's own preprocessing (sharp) makes the same
answer-or-Groq decision as Python on 98.6% of 500 photos checked, with the same accuracy (69/70 vs 72/73).

**Production switch:** loaded, the model adds about 160 MB to the API (171 → 331 MB measured locally), so
production runs it only when `LENS_MODEL=on` is set on Render. Turn it on once the memory graph shows the
room at the evening peak (under ~250 MB before), or after moving to the 1 CPU / 2 GB plan.

## What it is trained on

Only photos whose licence allows commercial use: CC0, public domain, CC BY, CC BY-SA. No non-commercial (NC)
or no-derivatives (ND) photos, and no scraping of search engines.

- **Openverse** (mostly Flickr) and **iNaturalist**: every photo used is listed with its author, licence and
  page in `photo-credits.csv`.
- **BanglaVegNet** (Mendeley Data rtx9ngb68j v2), CC BY 4.0: vegetables photographed at markets in Bangladesh.
- **Grocery Store Dataset** (Klasson, Zhang, Kjellström, WACV 2019), MIT licence.
- The image encoder is **OpenAI CLIP ViT-B/16** (MIT licence), used as released; only the head is ours.

No customer photo is used for training.

## The gate

`finalize_int8.py` sets the rule written into `gate.json`, from the outputs of the 8-bit model that ships:

- **threshold**: the lowest confidence at which the model's answers on half the test photos are at least 97% right.
- **allow**: products whose answered photos in that half are at least 95% right, with at least 5 answered.

The halves are split by photographer / iNaturalist observation, and results are reported on the other half.

A product that is not on the list always goes to Groq, however sure the model is. If Groq is down or busy, the
model's best guess is offered as a tentative "Looks like…" (confidence capped below the app's "sure" line).

## Testing

Two test sets, never trained on:

1. Held-out web and dataset photos, split by photographer or observation, so no near-copy of a test photo is in training.
2. Our own catalogue photos made phone-like (cut out, cropped, rotated, on wood, cloth or a cluttered counter,
   dimmed or brightened, blurred, heavily compressed): the same kind of test the 21 Nov 2026 CLIP trial scored
   54.7% top-1 and 70.2% top-3 on.
