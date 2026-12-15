# Camera-lens model

The small image model that names the produce in a customer's photo (search → camera). The API asks it **first**,
and it answers on its own only when it is sure and the product is one its tests showed it gets right. Every other
photo goes to Groq, as before. Server code: `apps/api/src/lib/lens-model.js`. Model files: `apps/api/models/lens/`.
Switch it off without a deploy by setting `LENS_MODEL=off` on the server.
`LENS_GROQ=off` does the opposite: Groq is never asked, and this model answers every photo by itself (marked a
best guess when it is not sure, with its next likeliest products as related; a second look at the photo's middle
is averaged in for those guesses). Unset, Groq stays on.

## Drishti v3 (15 Dec 2026): all-India coverage, and learning from feedback

Two files instead of one. `lens.onnx`, the eyes: SigLIP 2 ViT-B/16 (`vit_base_patch16_siglip_224.v2_webli`,
Apache-2.0), never changed by us. `head.bin` (0.4 MB), the knowledge: 130 classes = 51 products, 78 vegetables and
fruits we do not sell (named as such), and "other". Teaching it replaces only `head.bin` and `gate.json`.

```bash
python scripts/india_classes.py                                  # the list of classes and what to search for
python scripts/fetch_india.py commons|inat|openverse             # CC0, public domain, CC BY, CC BY-SA only
PYTHONPATH=scripts python scripts/prepare_india.py               # cleaning, views, split by photographer
export LENS_ENC=vit_base_patch16_siglip_224.v2_webli HF_HUB_OFFLINE=1 PYTHONPATH=scripts
python scripts/drishti_train.py build runs/drishti               # head, rules, exam (written into gate.json)
python scripts/build_eyes.py runs/drishti                        # lens.onnx, under GitHub's 100 MiB
node phone-test/server.mjs                                       # try it with a phone on the same Wi-Fi, and teach it
python scripts/drishti_train.py learn runs/drishti               # what the phone page runs after every 5 lessons
```

Exam, half B of photos nobody trained on (right first time): our products as photographed 84.4%, small in the
photo 73.3%, worst camera 48.2%; Indian market, old and rotten produce 91.0%; not sold, named 85.4%. Lone "sure"
answers are right 98.5% or more. Catalogue photos through the server code: 42 of 50 (the model before: 39).

Learning: 9 correct lessons took it from 1 to 9 of 9 on those photos with no exam score down. The exam does NOT
reliably catch wrong lessons: 40 tomatoes taught as potato were accepted and cost 3 of 159 tomatoes. So the phone
page asks again when the model was 90% sure of something else, and a taught version is only shipped by hand.

`base/gate.json` is the list of the 51 products and their ids; the trainer must never read the shipped gate for it.
Tinda is left out: free photos under that name are mostly melons.

The sections below describe v1 and v2.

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
# v2 (14 Dec 2026, what ships): harder training data, then a gate chosen over 13 bad-camera conditions
# Vegetable Recognition Dataset (Mendeley chv7dmvtfm): its Train folder into data/raw/vegrec_train, its Test folder
# into data/raw/vegrec_test (download them separately), then move Train photos that near-copy a Test photo out
python scripts/fetch_targeted.py && python scripts/fetch_targeted.py --round2   # lookalikes; round 1 is then filtered by scripts/curated_extra.json
PYTHONPATH=scripts python scripts/robust_head.py      # caches features, compares heads A-E on every test set
PYTHONPATH=scripts python scripts/build_robust.py     # head E -> runs/robust/E/lens.onnx + gate.json (add productThreshold, drop lemon)
python scripts/make_credits.py
cp runs/robust/E/lens.onnx runs/robust/E/gate.json ../../apps/api/models/lens/
PYTHONPATH=scripts python scripts/stress_test.py --sets   # the real-world and bad-camera test below
```

Test sets for the real-world test (never trained on): `python scripts/make_eval_sets.py` builds `data/eval/` from the
Project AgML Hugging Face mirrors of VegNet, FruitNet and the fresh/rotten fruit set, and the Vegetable Recognition
Dataset's Test folder. `compare_groq.mjs` runs photos through our model and Groq with the API's own code.

`data/` and `runs/` are not committed.

## The model

OpenAI CLIP ViT-B/16 image encoder (MIT licence), kept frozen, with a logistic-regression head trained on our
photos, compressed to 8-bit (87 MB). A fine-tuned MobileNetV4 (`train.py`, `evaluate.py`) was tried first and
rejected: 35% on the catalogue phone-like set against CLIP's 55%. Apple's MobileCLIP was ruled out because its
weights are licensed for research only.

Results of the shipped model (v2, 14 Dec 2026, `scripts/stress_test.py`), on photos never trained on, compressed
the way the app sends them (JPEG quality 0.55). "Alone" means answered without asking Groq.

|                                                          | v1 (first PR)        | v2 (ships)               |
| -------------------------------------------------------- | -------------------- | ------------------------ |
| real-world Indian, old and rotten produce (4,347)        | 867 alone, 856 right | 1,497 alone, 1,494 right |
| fruit we don't sell answered as ours (1,320)             | 13                   | 5                        |
| old / wrinkled tomatoes, top guess                       | 17%                  | 100%                     |
| held-out web photos (1,035): alone, right                | 23.0%, 98.8%         | 21.8%, 98.8%             |
| catalogue phone-like (300): alone, right                 | 42, all right        | 37, all right            |
| worst camera (dim + grainy + blurry + 320 px), top guess | 31%                  | 43%                      |

Under all 13 bad-camera conditions (480/240 px, blur, shake, dim, harsh or yellow light, WhatsApp compression,
tilt, small in frame, all at once) v2's lone answers are 97.6-100% right; on bad photos it asks Groq instead.
Still weak: guava, dried limes, unripe tomatoes (rarely answered alone), carrot (not on the list yet).

**Speed:** about 0.35 s a photo on half a CPU with 512 MB (0.05 s on a Mac); Groq took 1.1 s typically, up to 4.8 s.

**Production switch:** loaded, the model adds about 160-215 MB to the API (171 → 331 MB measured locally;
63 → 239-277 MB in a 512 MB container), so
production runs it only when `LENS_MODEL=on` is set on Render. Turn it on once the memory graph shows the
room at the evening peak (under ~250 MB before), or after moving to the 1 CPU / 2 GB plan.

## What it is trained on

Only photos whose licence allows commercial use: CC0, public domain, CC BY, CC BY-SA. No non-commercial (NC)
or no-derivatives (ND) photos, and no scraping of search engines.

- **Openverse** (mostly Flickr) and **iNaturalist**: every photo used is listed with its author, licence and
  page in `photo-credits.csv`.
- **BanglaVegNet** (Mendeley Data rtx9ngb68j v2), CC BY 4.0: vegetables photographed at markets in Bangladesh.
- **Grocery Store Dataset** (Klasson, Zhang, Kjellström, WACV 2019), MIT licence.
- **Vegetable Recognition Dataset** (Karwal, Som, Patel, Sisodia, Meerut Institute of Engineering and Technology;
  Mendeley Data chv7dmvtfm v1), CC BY 4.0: its Train folder, Indian kitchen photos (near-copies of its Test photos
  removed). Changes: resized, plus blurred / dimmed / compressed copies.
- Used only for testing, all CC BY 4.0: **VegNet** (Suryawanshi, Patil, Chumchu), **FruitNet** Indian fruits
  (Meshram, Patil), **Fresh and rotten fruits** (Sultana et al.), via the Project AgML Hugging Face mirrors.
- The image encoder is **OpenAI CLIP ViT-B/16** (MIT licence), used as released; only the head is ours.

No customer photo is used for training.

## The gate

`finalize_int8.py` sets the rule written into `gate.json`, from the outputs of the 8-bit model that ships:

- **threshold**: the lowest confidence at which the model's answers on half the test photos are at least 97% right.
- **allow**: products whose answered photos in that half are at least 95% right, with at least 5 answered.
- v2 chooses both over that half under all 13 bad-camera conditions together, then adds two rules found on the
  real-world sets: **lemon** is never answered alone (oranges, mosambi and ber look like it), and
  **productThreshold** makes pomegranate and chilli need 0.98 (apples and capsicum look like them).

The halves are split by photographer / iNaturalist observation, and results are reported on the other half.

A product that is not on the list always goes to Groq, however sure the model is. If Groq is down or busy, the
model's best guess is offered as a tentative "Looks like…" (confidence capped below the app's "sure" line).

## Testing

Two test sets, never trained on:

1. Held-out web and dataset photos, split by photographer or observation, so no near-copy of a test photo is in training.
2. Our own catalogue photos made phone-like (cut out, cropped, rotated, on wood, cloth or a cluttered counter,
   dimmed or brightened, blurred, heavily compressed): the same kind of test the 21 Nov 2026 CLIP trial scored
   54.7% top-1 and 70.2% top-3 on.
