import React, { useId, useMemo } from 'react';
import { View } from 'react-native';
import Svg, {
  Circle,
  ClipPath,
  Defs,
  G,
  LinearGradient,
  Path,
  RadialGradient,
  Rect,
  Stop,
} from 'react-native-svg';
import { colors } from '../../theme';
import { GREEN_ART } from './greenArt';

/**
 * Original, copyright-free botanical illustrations for the microgreens packs and the twelve greens —
 * drawn in SVG so they ship over the air (no image hosting, no photo licensing) and scale crisply at
 * any size. Each green has its own true-to-life cotyledon silhouette: notched brassica/radish hearts,
 * a rounded pak-choi, slim peppery turnip, broad smooth sunflower paddles (no seed hull), narrow
 * lance-shaped beet/amaranth, a ruffled kale crown, and pea shoots with real curling tendrils. Stem
 * and leaf colours come from each green's own `illus` palette (pink radish stems, white radish, deep
 * red beet, magenta amaranth, blue-green kale…), so a tile reads as the real thing without looking
 * like any one brand's photo.
 *
 * The art renders on either surface. By default it is a finished dark tile: a night-to-forest
 * gradient, a lime "grow light" glow, a soil band and a lush little stand of seedlings. Pass
 * `onLight` for the light theme — the night gradient and glow soften to a soft cream-green card so
 * the seedlings still read.
 *
 * This is the drawn fallback: a screen shows {@link MicrogreenArt} whenever a green/pack has no
 * uploaded photo (the default today — `image` is null until the owner adds one), and the real photo
 * otherwise. See `greenArt.js` for the per-green seedling shapes and colours.
 */

/** '#RRGGBB' mixed toward white by `amt` (0..1) → '#RRGGBB'. Used for leaf sheen / highlights. */
function lighten(hex, amt) {
  const h = (hex || '#4FB06E').replace('#', '');
  const n = parseInt(h.length === 3 ? h.replace(/(.)/g, '$1$1') : h, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const mix = (c) => Math.round(c + (255 - c) * amt);
  const to2 = (c) => c.toString(16).padStart(2, '0');
  return `#${to2(mix(r))}${to2(mix(g))}${to2(mix(b))}`;
}

/** '#RRGGBB' mixed toward black by `amt` (0..1). Used to keep pale stems readable on a light card. */
function darken(hex, amt) {
  const h = (hex || '#4FB06E').replace('#', '');
  const n = parseInt(h.length === 3 ? h.replace(/(.)/g, '$1$1') : h, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const mix = (c) => Math.round(c * (1 - amt));
  const to2 = (c) => c.toString(16).padStart(2, '0');
  return `#${to2(mix(r))}${to2(mix(g))}${to2(mix(b))}`;
}

/**
 * A simple leaf outline, base at (0,0), tip at (0,-len), widest around the middle.
 * `round` fattens the body into a paddle / pea-shoot leaflet; `body` tunes where it is widest
 * (lower = slimmer, lance-like; higher = rounder). `point` keeps a drawn-out pointed tip.
 */
function leafPath(len, wid, { body = 0.42, round = false } = {}) {
  const m = round ? 0.55 : body;
  const w = round ? 0.9 : 0.72;
  return `M0 0 C ${-wid} ${-len * m} ${-wid * w} ${-len * 0.82} 0 ${-len} C ${wid * w} ${-len * 0.82} ${wid} ${-len * m} 0 0 Z`;
}

/**
 * A notched cotyledon — the heart/clover silhouette of a brassica or radish seed-leaf: two rounded
 * lobes split by a cleft at the tip. Base at (0,0), lobe tips near (±,-len), cleft at -len*(1-notch).
 * `notch` is the depth of the cleft (0 ≈ round tip, 0.3 ≈ a deep heart).
 */
function notchedLeafPath(len, wid, notch = 0.22) {
  const ty = -len; // lobe-tip height
  const ny = -len * (1 - notch); // cleft bottom
  return [
    `M0 0`,
    `C ${-wid * 0.9} ${-len * 0.28} ${-wid} ${-len * 0.62} ${-wid * 0.8} ${ty}`,
    `C ${-wid * 0.52} ${ty - len * 0.05} ${-wid * 0.16} ${ny} 0 ${ny}`,
    `C ${wid * 0.16} ${ny} ${wid * 0.52} ${ty - len * 0.05} ${wid * 0.8} ${ty}`,
    `C ${wid} ${-len * 0.62} ${wid * 0.9} ${-len * 0.28} 0 0`,
    `Z`,
  ].join(' ');
}

/** A curling pea tendril, reaching up then looping into a curl. `dir` (±1) flips left/right. */
function tendrilPath(len, dir = 1) {
  const x = (f) => (f * len * dir).toFixed(2);
  const y = (f) => (f * len).toFixed(2);
  return `M${x(0.05)} ${y(-0.35)} C ${x(0.5)} ${y(-0.98)} ${x(0.86)} ${y(-0.5)} ${x(0.56)} ${y(-0.12)} C ${x(0.4)} ${y(0.08)} ${x(0.72)} ${y(0.2)} ${x(0.8)} ${y(-0.03)}`;
}

/**
 * The parameterised leaf-shape system. Each archetype sets the cotyledon length/width, how far the
 * pair splays (`spread`, degrees), the stem thickness, and the silhouette (`shape`):
 *   notch — a heart/clover cotyledon with a tip cleft (brassicas, radishes, turnip, mustard)
 *   round — a rounded, fuller body (pak-choi, fenugreek oblong, sunflower paddle, pea leaflet, kale)
 *   point — a slender pointed lance (beet, amaranth, generic sprout)
 * `crown` adds a third centre leaflet (kale); `tendril` adds curling pea tendrils.
 */
const ARCH = {
  sprout: { len: 28, wid: 10, spread: 36, shape: 'point', stemW: 2.2 },
  // broccoli: small slim notched hearts
  heart: { len: 26, wid: 13, spread: 40, shape: 'notch', notch: 0.24, stemW: 1.9 },
  // white / pink radish: LARGE hearts with a clear deep notch, thick stems
  heartLarge: { len: 33, wid: 18, spread: 44, shape: 'notch', notch: 0.3, stemW: 3.2 },
  // pak choi: short, rounded, only a slight notch
  roundNotched: { len: 20, wid: 15, spread: 46, shape: 'notch', notch: 0.12, stemW: 2.2 },
  // red turnip: small notched
  notchedSmall: { len: 19, wid: 10, spread: 38, shape: 'notch', notch: 0.22, stemW: 1.7 },
  // mustard: very small, fine notched
  fine: { len: 15, wid: 7, spread: 33, shape: 'notch', notch: 0.26, stemW: 1.3 },
  // fenugreek: slender oblong, rounded tip
  oblong: { len: 29, wid: 8, spread: 29, shape: 'round', body: 0.5, stemW: 1.7 },
  // kale: fuller ruffled crown
  ruffle: { len: 28, wid: 13, spread: 37, shape: 'round', body: 0.5, crown: true, stemW: 1.8 },
  // beetroot: narrow lance
  lance: { len: 31, wid: 7, spread: 27, shape: 'point', stemW: 2 },
  // amaranth: tiny narrow lance
  lanceTiny: { len: 17, wid: 5, spread: 25, shape: 'point', stemW: 1.3 },
  // sunflower: broad smooth paddle pair, NO seed shell
  paddlePair: { len: 32, wid: 18, spread: 40, shape: 'round', body: 0.5, stemW: 2.8 },
  // pea shoots: rounded paired leaflets + curling tendrils
  peaTendril: { len: 22, wid: 15, spread: 30, shape: 'round', body: 0.58, tendril: true, stemW: 1.8 },
};

/** Build a leaf outline for an archetype at the given (already-scaled) length/width. */
function leafShape(a, len, wid) {
  if (a.shape === 'notch') return notchedLeafPath(len, wid, a.notch ?? 0.22);
  return leafPath(len, wid, { body: a.body ?? 0.42, round: a.shape === 'round' });
}

/**
 * One seedling: a curved stem and a pair (sometimes three, with tendrils) of cotyledon leaves, with
 * a lighter sheen leaf laid over each for depth. `type` selects the archetype in {@link ARCH}.
 * `onLight` softens the sheen and darkens pale stems so they read on the light card.
 * @param {{ x:number, baseY:number, h:number, lean:number, s:number, stem:string, leaf:string,
 *   type?:string, dim?:number, onLight?:boolean }} p
 */
function Seedling({ x, baseY, h, lean, s = 1, stem, leaf, type = 'sprout', dim = 1, onLight = false }) {
  const tipX = lean;
  const tipY = -h;
  const a = ARCH[type] || ARCH.sprout;
  const hi = lighten(leaf, onLight ? 0.28 : 0.42);
  const stemCol = onLight ? darken(stem, 0.16) : stem;
  const stemW = Math.max(1.1, (a.stemW ?? 2) * s);

  const leafLen = a.len * s;
  const leafWid = a.wid * s;
  const spread = a.spread;
  const d = leafShape(a, leafLen, leafWid);
  const dHi = leafShape(a, leafLen * 0.82, leafWid * 0.5);

  return (
    <G transform={`translate(${x} ${baseY})`} opacity={dim}>
      {/* stem */}
      <Path
        d={`M0 0 Q ${lean * 0.35} ${-h * 0.55} ${tipX} ${tipY}`}
        stroke={stemCol}
        strokeWidth={stemW}
        strokeLinecap="round"
        fill="none"
      />
      {/* leaves splay from the stem tip */}
      <G transform={`translate(${tipX} ${tipY})`}>
        {/* left leaf */}
        <G transform={`rotate(${-spread})`}>
          <Path d={d} fill={leaf} />
          <Path d={dHi} fill={hi} opacity={0.5} />
        </G>
        {/* right leaf */}
        <G transform={`rotate(${spread})`}>
          <Path d={d} fill={leaf} />
          <Path d={dHi} fill={hi} opacity={0.45} />
        </G>
        {/* kale: an extra centre leaflet so it reads fuller / ruffled */}
        {a.crown ? (
          <G>
            <Path d={leafShape(a, leafLen * 0.92, leafWid * 0.82)} fill={lighten(leaf, 0.08)} />
            <Path d={leafShape(a, leafLen * 0.7, leafWid * 0.38)} fill={hi} opacity={0.5} />
          </G>
        ) : null}
        {/* pea shoots: curling tendrils reaching up and over, each side */}
        {a.tendril ? (
          <>
            <Path
              d={tendrilPath(leafLen, 1)}
              stroke={stemCol}
              strokeWidth={Math.max(0.9, 1.3 * s)}
              fill="none"
              strokeLinecap="round"
            />
            <Path
              d={tendrilPath(leafLen * 0.8, -1)}
              stroke={stemCol}
              strokeWidth={Math.max(0.8, 1.1 * s)}
              fill="none"
              strokeLinecap="round"
            />
          </>
        ) : null}
      </G>
    </G>
  );
}

/** Stable small hash so a pack's seedling arrangement never shifts between renders or screens. */
function hash(str = '') {
  let h = 0;
  for (let i = 0; i < str.length; i += 1) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return h;
}

/**
 * A green seedling colour/shape, from its own illus palette, with a sensible default. A green may
 * carry a client-only colour `nudge` (amaranth redder, kale bluer, beetroot deeper red) applied in
 * preference to the API palette — see greenArt.js. The API seed is never changed.
 */
function greenSpec(g) {
  const key = g?.key || '';
  const art = GREEN_ART[key] || {};
  const nudge = art.nudge || {};
  return {
    stem: nudge.stem || g?.illus?.stem || art.stem || '#CDE8A8',
    leaf: nudge.leaf || g?.illus?.leaf || art.leaf || '#4FB06E',
    type: art.type || 'sprout',
  };
}

// A single green tile: three seedlings (one tall, two shorter) plus two faint ones set back.
const GREEN_LAYOUT = [
  { x: 30, h: 30, lean: -3, s: 0.6, dim: 0.5, back: true },
  { x: 92, h: 29, lean: 4, s: 0.56, dim: 0.45, back: true },
  { x: 42, h: 46, lean: -7, s: 0.84, dim: 1 },
  { x: 82, h: 48, lean: 8, s: 0.88, dim: 1 },
  { x: 61, h: 62, lean: 1, s: 1, dim: 1 },
];

// A pack hero: a fuller stand across the tray, heights and lean varied for a lush, alive look.
const PACK_LAYOUT = [
  { x: 30, h: 40, lean: -5, s: 0.7, dim: 0.5, back: true },
  { x: 210, h: 42, lean: 5, s: 0.72, dim: 0.5, back: true },
  { x: 54, h: 58, lean: -8, s: 0.95, dim: 1 },
  { x: 96, h: 70, lean: -2, s: 1.05, dim: 1 },
  { x: 140, h: 66, lean: 3, s: 1.02, dim: 1 },
  { x: 184, h: 56, lean: 9, s: 0.92, dim: 1 },
  { x: 120, h: 48, lean: 0, s: 0.8, dim: 0.85 },
];

/**
 * @param {{ item?: any, kind?: 'green'|'pack', size?: number|'fill', radius?: number, style?: any,
 *   glow?: string, onLight?: boolean }} props
 *   `item` — a green card ({ key, illus }) for kind="green", or a pack ({ id, greens }) for "pack".
 *   `onLight` — render for the light theme (soft card, no night gradient/glow). Default false.
 */
export function MicrogreenArt({
  item,
  kind = 'green',
  size = 66,
  radius = 16,
  glow,
  style,
  onLight = false,
}) {
  const uid = `mg${useId()}`.replace(/:/g, '');
  const fill = size === 'fill';
  const vb = kind === 'pack' ? { w: 240, h: 150 } : { w: 120, h: 120 };
  const soilY = kind === 'pack' ? 120 : 96;
  const accent = glow || colors.sprout;

  // Which seedlings to draw, and in what colours.
  const seedlings = useMemo(() => {
    if (kind === 'pack') {
      const greens = (item?.greens || []).map(greenSpec);
      const pool = greens.length ? greens : [{ stem: '#CDE8A8', leaf: '#4FB06E', type: 'sprout' }];
      const start = hash(item?.id || '') % pool.length;
      return PACK_LAYOUT.map((pos, i) => ({ ...pos, ...pool[(start + i) % pool.length] }));
    }
    const spec = greenSpec(item);
    return GREEN_LAYOUT.map((pos) => ({ ...pos, ...spec }));
  }, [item, kind]);

  const clip = `${uid}clip`;
  const bg = `${uid}bg`;
  const glowId = `${uid}glow`;
  const sheen = `${uid}sheen`;

  const Content = (
    <Svg
      width={fill ? '100%' : size}
      height={fill ? '100%' : size}
      viewBox={`0 0 ${vb.w} ${vb.h}`}
      preserveAspectRatio="xMidYMid slice"
    >
      <Defs>
        <ClipPath id={clip}>
          <Rect x={0} y={0} width={vb.w} height={vb.h} rx={radius} ry={radius} />
        </ClipPath>
        <LinearGradient id={bg} x1="0" y1="0" x2="0" y2="1">
          {onLight
            ? [
                <Stop key="a" offset="0" stopColor="#F4F8EC" />,
                <Stop key="b" offset="0.6" stopColor="#EAF2DA" />,
                <Stop key="c" offset="1" stopColor="#DCE9C6" />,
              ]
            : [
                <Stop key="a" offset="0" stopColor="#102A1C" />,
                <Stop key="b" offset="0.55" stopColor={colors.night2} />,
                <Stop key="c" offset="1" stopColor={colors.night} />,
              ]}
        </LinearGradient>
        <RadialGradient id={glowId} cx="50%" cy="64%" r="60%">
          <Stop offset="0" stopColor={accent} stopOpacity={onLight ? 0.14 : 0.5} />
          <Stop offset="0.5" stopColor={accent} stopOpacity={onLight ? 0.04 : 0.12} />
          <Stop offset="1" stopColor={accent} stopOpacity="0" />
        </RadialGradient>
        <LinearGradient id={sheen} x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="#FFFFFF" stopOpacity="0.12" />
          <Stop offset="0.3" stopColor="#FFFFFF" stopOpacity="0.02" />
          <Stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
        </LinearGradient>
      </Defs>

      <G clipPath={`url(#${clip})`}>
        <Rect x={0} y={0} width={vb.w} height={vb.h} fill={`url(#${bg})`} />
        {/* grow-light glow rising from the soil (soft on the light card) */}
        <Rect x={0} y={0} width={vb.w} height={vb.h} fill={`url(#${glowId})`} />

        {/* soil / tray band */}
        <Rect
          x={0}
          y={soilY}
          width={vb.w}
          height={vb.h - soilY}
          fill={onLight ? '#CBB488' : colors.night}
          opacity={onLight ? 0.5 : 0.9}
        />
        <Rect x={0} y={soilY} width={vb.w} height={2} fill={accent} opacity={onLight ? 0.3 : 0.35} />
        {/* a few seeds on the soil */}
        {Array.from({ length: kind === 'pack' ? 7 : 4 }).map((_, i) => (
          <Circle
            key={i}
            cx={(vb.w / (kind === 'pack' ? 8 : 5)) * (i + 1)}
            cy={soilY + (kind === 'pack' ? 10 : 8)}
            r={kind === 'pack' ? 2.1 : 1.8}
            fill={onLight ? '#9A864F' : '#C8B68A'}
            opacity={onLight ? 0.6 : 0.5}
          />
        ))}

        {/* seedlings — drawn back-to-front so the fainter, set-back ones sit behind */}
        {seedlings.map((sd, i) => (
          <Seedling key={i} baseY={soilY} onLight={onLight} {...sd} />
        ))}

        {/* top sheen for the glass-tile feel (dark surface only) */}
        {onLight ? null : (
          <Rect x={0} y={0} width={vb.w} height={vb.h * 0.5} fill={`url(#${sheen})`} />
        )}
      </G>
    </Svg>
  );

  if (fill) {
    return (
      <View style={[{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }, style]}>
        {Content}
      </View>
    );
  }
  return (
    <View style={[{ width: size, height: size, borderRadius: radius, overflow: 'hidden' }, style]}>
      {Content}
    </View>
  );
}

export default MicrogreenArt;
