# Microgreens — what I need from you to finish the build

_Prepared 23 Dec 2026 for Sunny (owner), by Vivek. This lists the inputs still needed from your
side to complete the remaining spec items. Everything that does **not** need you has been built —
see the build tracker artifact for the full picture._

The module is being completed end to end. Most of the remaining work is already done and in review
(payment, persistence, the delivery engine, renewal, capacity + waitlist, the evening-before prompt,
non-delivery days, change-size pricing). A few items are **blocked only on information from you** —
once you provide the items below, the matching feature is ready to switch on.

---

## 1. Greens per pack, grams per green per size, and the Ultimate rotation · _blocks M2, M4, M16, R18, R19_

The load sheet had the pack summaries, nutrition, label and image prompts — but **not** the actual
list of which greens go in each pack, how many grams of each per size, or the rotation plan for the
Ultimate Wellness box. I need, for each of the four packs:

| Pack                   | What I need                                                                             |
| ---------------------- | --------------------------------------------------------------------------------------- |
| Daily Wellness         | The exact greens in a box, and grams of each for Single / Couple / Family               |
| Immunity & Antioxidant | Same                                                                                    |
| Diabetic Wellness      | Same                                                                                    |
| Ultimate Wellness      | Same **plus** the rotation: which greens in which week, for at least the next few weeks |

**Why it's needed:** the packing/harvest list (M17), the grower's sowing list (M16) and the label
(M18) all print grams per green; the rotating-greens feature (R19) needs the forward rotation. The
app currently shows the provisional greens from the spec — these are marked "provisional" until you
confirm.

**How to give it to me:** a simple table (one row per green per pack, with grams for each size) is
perfect — a photo of a handwritten sheet is fine. For the Ultimate rotation, just "week of DD/MM →
these greens."

---

## 2. The grower's phone number(s) · _blocks M15–M18 (grower app login)_

The grower gets a **separate role and their own app screens** (no web, no household names, phone,
address, payment or prices — only what they need to sow, harvest and hand over). Login is by phone,
like a customer. I need **the phone number(s)** the grower(s) will sign in with.

**Why it's needed:** the grower app can't be switched on for a real person until it knows which
number is a grower. The grower-facing data (today's sowing list, tomorrow's harvest & pack list,
label export) is already built behind the admin for now, so ops can run it by hand until the grower
app login is live.

---

## 3. One real reference photo of each green · _blocks the final M14a photography_

The AI image prompts are in and placeholder art is in the cards. For the finished look I'd like
**one clear phone photo of each of the twelve greens** from the grower, as a reference — you can
upload each straight into the admin (Microgreens → the green's photo), or send them to me.

---

## 4. Label licence lines · _M18_

The label wording is done. The only gap is the **FSSAI licence number** (and any other licence line
you're required to print). Send me the number(s) and I'll place them on the label template.

---

## 5. Decisions you can make whenever you like (no rush — sensible defaults are in)

These are already built with a default; change them in **admin → Microgreens → settings** (or tell
me and I'll set them):

- **Non-delivery days (R3):** which weekday(s), if any, you never deliver on, and any holiday dates.
  Default: deliver every day.
- **Capacity caps (R20):** max new subscriptions per day (default 10) and max active at once
  (default 100). At the cap, the app shows "Join the waitlist".
- **Add-on no-minimum (M11/R15):** on a delivery day a subscriber can add vegetables to the same
  delivery with no ₹200 minimum. Default: on.
- **Per-pack tax:** starts at 0% for every pack, as the spec requires. Change per pack only if a
  pack ever becomes taxable.

---

## Before microgreens is fully live (operational, not information)

Carried over from the payment PRs — these are yours to do on deploy:

1. Run the subscriptions table migration on Supabase (I never run SQL on the live database).
2. Confirm the production Razorpay keys are the intended live keys.
3. Approve the WhatsApp templates if you want WhatsApp confirmations (subscription started / renewal
   due); until a template is approved, those stay as in-app notifications only.
4. After the server + admin deploy, I'll publish the customer OTA from a clean-main worktree.

---

_Give me items 1 and 2 and the grower app + the real greens/grams can be switched on; items 3–5 can
follow at any time without holding up launch._
