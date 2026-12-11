# Owner steps from the 11 Dec tracker (rows 138–159)

Things only you can do, because they live in your accounts rather than in our code.

## 1. WhatsApp shows "F2F": change it to Fooducia (rows 140, 147)

There are three separate things: the **display name** (the name above the chat), the **profile photo**, and the **message wording** (the templates).

### a) Display name → "Fooducia"

1. Sign in to business.facebook.com with the Meta account that owns the WhatsApp number used by MSG91.
2. Open **WhatsApp Manager** → **Phone numbers** → click the number.
3. Hover over the current name and click the **pen icon**. Type `Fooducia` and submit.
4. Meta reviews the new name, usually within 1–2 days. Watch for the approval email or the status in WhatsApp Manager.
5. **After approval, the number must be re-registered within 14 days, or the new name never appears.** In MSG91 go to WhatsApp → your number and use its re-register/refresh option. If you can't find it, ask MSG91 support to re-register the number for the approved display name.
6. Meta's naming rules: the name should match your brand on the website (fooducia.health) and app stores. A name that differs from the business's legal name may be refused. If that happens, reply with a link to fooducia.health and the store listing.
7. If the number has the blue "Official Business Account" tick, the name can only be changed through Meta direct support.

### b) Profile photo

1. WhatsApp Manager → Phone numbers → the number → **Profile** (or MSG91 → WhatsApp → Profile, if it is shown there).
2. Upload the Fooducia logo as a **square PNG or JPG, at least 640 × 640 px, under 5 MB**. Leave space around the edges, because WhatsApp crops it to a circle.
3. Update the "About", website (https://fooducia.health) and email fields at the same time.
4. Meta checks the photo before it shows up.

### c) Message wording (templates)

The text customers receive (order confirmed, out for delivery, and so on) is held in **MSG91 / Meta templates, not in the app**.

1. MSG91 → WhatsApp → **Templates**. Open each template we use and replace "F2F" or "Farm to Flat" with "Fooducia".
2. An approved template can't always be edited. If it can't, create a new one with the same variables, in the same order, and get it approved.
3. **If a template's name changes**, send me the new names. The server reads them from its settings (MSG91*WA_TEMPLATE*\* on Render), and I'll tell you exactly which ones to change. Don't delete an old template until the new one is live.
4. Order numbers look like `F2F-4220`. That prefix comes from our code, not WhatsApp. Changing it (to `FD-…`, say) is possible but affects invoices, support searches and old orders. Tell me if you want it.

## 2. Play Store developer name → "Kiwik Business Consultancy" (row 158)

I took the name "Kiwik Business Consultancy" from the sheet. Use the exact legal name on your registration documents.

The name under the app ("Praneeth Ramaswamy") comes from a **personal** developer account. An organisation name needs an **organisation** account.

1. Play Console → **Settings → Developer account → About you / Account details**. Check whether Google offers **"Change account type to organisation"**.
2. If it does: create an **organisation payments profile** for Kiwik Business Consultancy, and get a **D-U-N-S number** for the company (free from Dun & Bradstreet, takes days to weeks). Then verify the organisation and set the developer name. The app, its reviews and its history stay as they are.
3. If it doesn't: create a new organisation developer account for Kiwik (one-time US$25, D-U-N-S needed). Then use Play Console → **Transfer apps** to move "Fooducia" across. After a transfer:
   - The app signing key moves with the app.
   - API access, service accounts (the EAS submit key), linked Firebase and testers do **not** move. Tell me and I'll redo the EAS submit setup.
4. Keep the contact email, website and privacy policy URL the same, so the listing doesn't need re-review.

## 3. Other items waiting on you

- **Row 139 (Android opens two copies):** fixed in native code, so it reaches phones with the **next Play Store build**, not an over-the-air update.
- **Row 145 (order lock time):** each community's cut-off is set in Admin → Communities. When none is set, the default is 3:45 AM. To use "order by 9 PM, delivered 7–11", press **"Apply 9 PM · 7–11 to all"**, which is still on your list.
- **Row 141 ("Which mornings…"):** say whether to keep this one-time question after a delivery or remove it.
- **Row 159 (WELCOMEBACK):** check Admin → Coupons → WELCOMEBACK. It is 50% off: confirm who may use it (first order or returning customers) and its minimum order and cap.
- **Shipping:** all fixes are committed on the local branch `fix/tracker-2026-12-11`. Nothing has been pushed. Pushing to main deploys the API and admin, and app screens then need an OTA update. Each step needs your go-ahead.
