# Microgreens redesign — foundation API (single source of truth)

This is the contract for the microgreens UI redesign. The **foundation wave** (this document)
ships three additive modules: a light-mode per-plan theme, the brand logo, and the cup hero. The
**screen-restyle wave** consumes them to re-skin the 5 subscription screens and the 2 Home entry
components. Nothing here replaces the existing dark system (`dark.js` `DARK`/`NEON`, `packTint.js`)
— those stay intact so the current screens keep working until a screen opts into light.

There are exactly **4 packs**, keyed by id: `daily-wellness`, `immunity-antioxidant`,
`diabetic-wellness`, `ultimate-wellness`. No "signature"/5th pack.

Fonts actually loaded (in `app/_layout.js`, via `@expo-google-fonts/*`): **Fraunces** (serif
display: `Fraunces_600SemiBold` / `_700Bold` / `_500Medium_Italic`), **IBM Plex Sans**
(`400/500/600`), **IBM Plex Mono** (`500Medium`). All exposed as `fonts.*` from `@f2f/tokens`
(re-exported by `src/theme`). The mockups' Fraunces requirement is met — **no font follow-up
needed.**

---

## 1. Light theme — `src/features/microgreens/light.js`

```js
import planLight, { LIGHT, PACK_LIGHT, CUP_TILE, isPremiumPack } from '../features/microgreens/light';
```

### `planLight(packId?: string) => tokens`
The per-pack light bundle. Unknown/missing id falls back to `daily-wellness`.

| key         | type                              | notes |
|-------------|-----------------------------------|-------|
| `accent`    | `string` (hex)                    | signature colour — CTA fill, ticks, active border, icon tint |
| `accentSoft`| `string` (hex)                    | softer price accent; equals `accent` on all packs except Ultimate (`#F7A9CC`) |
| `bg`        | `string` (hex)                    | page ground |
| `ink`       | `string` (hex)                    | primary text |
| `ink2`      | `string` (hex) = `#5A655C`        | secondary / supporting text |
| `cup`       | `{ bg: '#000000', center: '#0B0B0C' }` | the solid-black cup hero tile |
| `chip`      | `string` (hex)                    | derived ~12% tint of `accent` over `bg` (solid; use as a chip fill) |
| `ctaInk`    | `string` (hex)                    | dark ink that reads on the `accent` button → pass to `Button accentInk` |
| `border`    | `string` = `rgba(0,0,0,0.08)`     | hairline on light surfaces |
| `surface`   | `string` = `#FFFFFF`              | card / sheet surface |
| `premium`   | `boolean`                         | `true` only for `ultimate-wellness` |

Per-pack source values (`PACK_LIGHT`, keyed by id):

| pack id                | accent    | bg        | ink       | ctaInk    | extra |
|------------------------|-----------|-----------|-----------|-----------|-------|
| `daily-wellness`       | `#CDF56A` | `#F3F5EF` | `#16281D` | `#0C1A0C` | |
| `immunity-antioxidant` | `#F2C14E` | `#F6F2EA` | `#3A2410` | `#2A1808` | |
| `diabetic-wellness`    | `#8CDAE4` | `#EEF4F5` | `#0E2A33` | `#072029` | |
| `ultimate-wellness`    | `#F07AA8` | `#F2F4F0` | `#16281D` | `#2A0E1C` | `accentSoft #F7A9CC`, `premium` |

`isPremiumPack(packId) => boolean` — light equivalent of `packTint.premiumPackId`, keyed by id
(Ultimate is the top pack). `LIGHT` holds the shared tokens (`surface`, `border`, `ink2`, `cup`);
`CUP_TILE` is `{ bg, center }`.

**Shape parity with the dark system:** `planLight(id)` is a drop-in sibling of
`packTint.packTier(plan, plans)` — both return `{ accent, ink, chip, ... }`. To move a screen
dark→light, replace `DARK.*` + `tier.*` reads with one `const L = planLight(plan.id)` and read
`L.bg / L.ink / L.ink2 / L.accent / L.ctaInk / L.surface / L.border / L.chip`.

---

## 2. Brand logo — `src/features/microgreens/MicrogreensLogo.js`

```js
import MicrogreensLogo, { MicrogreensMark, LOGO_PAINT } from '../features/microgreens/MicrogreensLogo';
```

Concept **"Sprout seal"**: a circular ring enclosing an upright stem and two symmetric teardrop
leaves. Pure `react-native-svg`. Crisp at **size=22** (the Home header-button glyph).

### `<MicrogreensLogo />`
| prop      | type                                         | default        | notes |
|-----------|----------------------------------------------|----------------|-------|
| `size`    | `number`                                     | `64`           | all geometry scales from this |
| `variant` | `'mark' \| 'lockup'`                          | `'mark'`       | `mark` = glyph only; `lockup` = glyph + "Microgreens" wordmark (Fraunces) |
| `tone`    | `'limeOnDark' \| 'inkOnLight' \| 'mono'`      | `'limeOnDark'` | see below |
| `color`   | `string`                                     | —              | required paint for `tone="mono"` (also drives the wordmark ink) |
| `tagline` | `string`                                     | —              | lockup only, e.g. `"grown for you"` |
| `title`   | `string`                                     | `'Microgreens'`| accessibility label |
| `style`   | any                                          | —              | |

Tones: `limeOnDark` → ring+sprout `#CDF56A` (black cup tiles, night chrome); `inkOnLight` →
`#1B3A2A` (light surfaces); `mono` → `currentColor` (pass `color`). Wordmark ink: `#F3F5EF` on
dark, `#16281D` on light.

`<MicrogreensMark />` is the glyph-only component (same props minus `variant`/`tagline`).
`LOGO_PAINT = { limeOnDark, inkOnLight }`.

**Usage:** `mark` for the Home header button (`size={22}`), chips, and small chrome; `lockup` for a
landing/section hero (`size={56–72}`, optionally with `tagline`).

---

## 3. Cup hero — `src/features/microgreens/CupHero.js`

```js
import CupHero, { PACK_CUP } from '../features/microgreens/CupHero';
```

### `<CupHero packId?: string size?: number style?: any />`
Renders the pack's black cup tile (390×390 artwork) via `SvgXml`. Unknown id → the Daily cup.
`PACK_CUP` is the `{ packId: xmlString }` map. Loaded as **inlined XML strings** (`cups/xml.js`)
rendered with `SvgXml` — because `metro.config.js` has **no** `react-native-svg-transformer`, a
`.svg` cannot be imported as a component. OTA-safe, no raster, no asset hosting.

**Hero rule — admin image wins:**
```jsx
{plan.image
  ? <ProductImage uri={plan.image} name={plan.name} size="fill" radius={0} renderWidth={960} transition={0} />
  : <CupHero packId={plan.id} size={heroHeight} />}
```
(Admin can edit `pack.image`; when unset, the cup is the hero. This mirrors the existing
`plan.image ? <ProductImage/> : <MicrogreenArt/>` fallback.)

---

## 4. Screen-restyle patterns (the screen wave MUST follow these)

### (a) Colours
`const L = planLight(plan.id)`. Never hard-code pack hex; read everything from `L`. Page root
`backgroundColor: L.bg`; cards `L.surface` + `borderColor: L.border`; text `L.ink` (primary) /
`L.ink2` (secondary); active/selected uses `L.accent` (border/tick/icon); chips `backgroundColor:
L.chip`. A light screen uses `<StatusBar style="dark" />`.

### (b) Hero
`plan.image ?? <CupHero packId={plan.id} />` — see §3. For the big pack-name hero overlay, keep the
name in Fraunces; on the black cup tile use light text, on a photo keep the existing gradient scrim.

### (c) Logo
Header/chip → `<MicrogreensLogo variant="mark" size={22} tone={...} />` (`limeOnDark` on a dark/cup
context, `inkOnLight` on a light page). Landing hero → `variant="lockup"` at `size 56–72`, optional
`tagline`.

### (d) Sticky CTA bar on a light screen (exact values)
A bottom bar that floats over a **150px top fade-scrim**, so scrolling content fades into the page
bg behind the bar. Give the `ScrollView` `contentContainerStyle.paddingBottom` ≈ `insets.bottom +
140` so the last content clears the bar.

```jsx
// Scrim — sits UNDER the bar; content scrolls behind it and fades out.
<LinearGradient
  pointerEvents="none"
  colors={['rgba(0,0,0,0)', L.bg]}        // transparent → page bg  (use the bg as the solid stop)
  locations={[0, 1]}
  style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 150, zIndex: 1 }}
/>
// Bar — ABOVE the scrim.
<View style={{
  position: 'absolute', left: 0, right: 0, bottom: 0, zIndex: 2,
  paddingHorizontal: 20, paddingTop: 12,
  paddingBottom: Math.max(insets.bottom, 14),
  flexDirection: 'row', alignItems: 'center', gap: 12,
}}>
  {/* price block: Money in L.ink + "/mo" in L.ink2 */}
  <Button title={...} variant="accent" size="md" full={false}
    accentColor={L.accent} accentInk={L.ctaInk} />
</View>
```
Note: `colors[0]` must be the page bg at **0 alpha** (`rgba(...,0)`), not `'transparent'`, to avoid
a grey fade on some Android builds; `rgba(0,0,0,0)` is safe only because the solid stop `L.bg`
drives the visible colour. If a pack bg differs enough to show a seam, use that bg's own rgba-0.

### (e) Type scale (actual loaded fonts via `type`/`fonts` from `@f2f/tokens`)
| role                    | token        | family (loaded)         | size/line |
|-------------------------|--------------|-------------------------|-----------|
| Pack-name hero          | `type.hero`  | Fraunces 600            | 40 / 44   |
| Screen title            | `type.h1`    | Fraunces 600            | 30 / 34   |
| Card / block heading    | `type.h3`    | IBM Plex Sans 600       | 18 / 24   |
| Section label (caps)    | `type.micro` | IBM Plex Sans 500       | 11 / 14, +0.4 ls, uppercase |
| Body                    | `type.body`  | IBM Plex Sans 400       | 15 / 22   |
| Body (emphasis)         | `type.bodyMedium` | IBM Plex Sans 500  | 15 / 22   |
| Chips / meta            | `type.smallMedium` | IBM Plex Sans 500 | 13 / 18   |
| Price                   | `type.price` | Fraunces 600            | 20 / 24   |
| **Order ids / codes**   | `type.mono`  | **IBM Plex Mono 500**   | 13 / 18   |

Prefer the `src/ui` text components (`Display`, `Title`, `Body`, `Small`, `Label`, `Mono`, `Money`)
which already wrap these tokens; pass `color={L.ink}` / `color={L.ink2}` explicitly on a light page.

---

## Files in this foundation wave
- `src/features/microgreens/light.js` — light tokens + `planLight` / `isPremiumPack`
- `src/features/microgreens/MicrogreensLogo.js` — `MicrogreensLogo` / `MicrogreensMark`
- `src/features/microgreens/CupHero.js` — `CupHero` / `PACK_CUP`
- `src/features/microgreens/cups/xml.js` — inlined cup XML (`CUP_XML` + per-pack constants)
- `src/features/microgreens/REDESIGN_API.md` — this contract
