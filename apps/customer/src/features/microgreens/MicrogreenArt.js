import React, { useId, useMemo } from 'react';
import { View } from 'react-native';
import Svg, {
  Circle,
  ClipPath,
  Defs,
  Ellipse,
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
 * any size. They render as a finished dark tile: a night-to-forest gradient, a breathing-less lime
 * "grow light" glow, a soil band, and a lush little stand of seedlings whose stem and leaf colours
 * come from each green's own `illus` palette (pink radish stems, deep-red beet, magenta amaranth,
 * blue-green kale…), so a tile reads as the real thing without looking like any one brand's photo.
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

/**
 * A leaf outline, base at (0,0), tip at (0,-len). `shape` picks the silhouette so each green reads
 * as its real cotyledon: a heart with a tip notch, a narrow lance, a rounded oblong, a broad paddle,
 * a fat pea leaflet, or the default slender almond.
 */
function leafPath(len, wid, shape = 'almond') {
  switch (shape) {
    case 'heart': {
      const n = len * 0.16; // the cotyledon notch at the tip
      return `M0 0 C ${-wid} ${-len * 0.32} ${-wid * 1.02} ${-len * 0.74} ${-wid * 0.42} ${-len * 0.95} C ${-wid * 0.2} ${-len} 0 ${-len + n * 0.4} 0 ${-len + n} C 0 ${-len + n * 0.4} ${wid * 0.2} ${-len} ${wid * 0.42} ${-len * 0.95} C ${wid * 1.02} ${-len * 0.74} ${wid} ${-len * 0.32} 0 0 Z`;
    }
    case 'lance':
      return `M0 0 C ${-wid * 0.55} ${-len * 0.4} ${-wid * 0.5} ${-len * 0.82} 0 ${-len} C ${wid * 0.5} ${-len * 0.82} ${wid * 0.55} ${-len * 0.4} 0 0 Z`;
    case 'oblong':
      return `M0 0 C ${-wid} ${-len * 0.34} ${-wid} ${-len * 0.76} 0 ${-len} C ${wid} ${-len * 0.76} ${wid} ${-len * 0.34} 0 0 Z`;
    case 'paddle':
      return `M0 0 C ${-wid * 1.1} ${-len * 0.46} ${-wid * 0.92} ${-len * 0.9} 0 ${-len} C ${wid * 0.92} ${-len * 0.9} ${wid * 1.1} ${-len * 0.46} 0 0 Z`;
    case 'round':
      return `M0 0 C ${-wid} ${-len * 0.55} ${-wid * 0.9} ${-len * 0.84} 0 ${-len} C ${wid * 0.9} ${-len * 0.84} ${wid} ${-len * 0.55} 0 0 Z`;
    default:
      return `M0 0 C ${-wid} ${-len * 0.32} ${-wid * 0.72} ${-len * 0.82} 0 ${-len} C ${wid * 0.72} ${-len * 0.82} ${wid} ${-len * 0.32} 0 0 Z`;
  }
}

/** Per-archetype cotyledon proportions. len/wid are at s=1; spread is the splay angle in degrees. */
const LEAF_SPEC = {
  sprout: { shape: 'almond', len: 28, wid: 10, spread: 36 },
  heart: { shape: 'heart', len: 26, wid: 16, spread: 30 },
  notched: { shape: 'heart', len: 21, wid: 11, spread: 34 },
  oblong: { shape: 'oblong', len: 25, wid: 9, spread: 28 },
  lance: { shape: 'lance', len: 33, wid: 7, spread: 18 },
  paddle: { shape: 'paddle', len: 30, wid: 18, spread: 42 },
  pea: { shape: 'round', len: 22, wid: 15, spread: 30 },
  ruffle: { shape: 'almond', len: 28, wid: 12, spread: 36 },
  coriander: { shape: 'lance', len: 20, wid: 4.2, spread: 0 },
};

/**
 * One seedling: a curved stem and a pair (or more) of cotyledon leaves, with a lighter sheen leaf
 * laid over each for depth. `type` switches the silhouette — a pea shoot gets a curling tendril, a
 * sunflower gets broad leaves and its seed hull, kale gets a ruffled third leaflet.
 * @param {{ x:number, baseY:number, h:number, lean:number, s:number, stem:string, leaf:string,
 *   type?:string, dim?:number }} p
 */
function Seedling({ x, baseY, h, lean, s = 1, stem, leaf, type = 'sprout', dim = 1 }) {
  const tipX = lean;
  const tipY = -h;
  const hi = lighten(leaf, 0.42);
  const stemW = Math.max(1.3, 2.2 * s);
  const spec = LEAF_SPEC[type] || LEAF_SPEC.sprout;
  const leafLen = spec.len * s;
  const leafWid = spec.wid * s;
  const spread = spec.spread;
  const d = leafPath(leafLen, leafWid, spec.shape);

  return (
    <G transform={`translate(${x} ${baseY})`} opacity={dim}>
      {/* stem */}
      <Path
        d={`M0 0 Q ${lean * 0.35} ${-h * 0.55} ${tipX} ${tipY}`}
        stroke={stem}
        strokeWidth={stemW}
        strokeLinecap="round"
        fill="none"
      />
      {/* seed hull — the striped casing a sunflower pushes up on */}
      {type === 'paddle' ? (
        <Ellipse
          cx={tipX - 7 * s}
          cy={tipY + leafLen * 0.5}
          rx={3.4 * s}
          ry={5 * s}
          fill="#2B2015"
          stroke="#EADFCA"
          strokeWidth={0.8 * s}
          transform={`rotate(-18 ${tipX - 7 * s} ${tipY + leafLen * 0.5})`}
        />
      ) : null}
      {/* leaves splay from the stem tip */}
      <G transform={`translate(${tipX} ${tipY})`}>
        {type === 'coriander' ? (
          // a fine, feathery frond: several thin fingers fanning from the tip
          [-46, -23, 0, 23, 46].map((a, i) => {
            const fl = leafLen * (i === 2 ? 1 : i === 0 || i === 4 ? 0.72 : 0.9);
            return (
              <G key={a} transform={`rotate(${a})`}>
                <Path d={leafPath(fl, leafWid, 'lance')} fill={leaf} />
                <Path d={leafPath(fl * 0.8, leafWid * 0.5, 'lance')} fill={hi} opacity={0.4} />
              </G>
            );
          })
        ) : (
          <>
            {/* left leaf */}
            <G transform={`rotate(${-spread})`}>
              <Path d={d} fill={leaf} />
              <Path
                d={leafPath(leafLen * 0.82, leafWid * 0.5, spec.shape)}
                fill={hi}
                opacity={0.55}
              />
            </G>
            {/* right leaf */}
            <G transform={`rotate(${spread})`}>
              <Path d={d} fill={leaf} />
              <Path
                d={leafPath(leafLen * 0.82, leafWid * 0.5, spec.shape)}
                fill={hi}
                opacity={0.5}
              />
            </G>
            {/* kale: an extra centre leaflet so it reads fuller / ruffled */}
            {type === 'ruffle' ? (
              <G transform="rotate(0)">
                <Path
                  d={leafPath(leafLen * 0.95, leafWid * 0.85, 'almond')}
                  fill={lighten(leaf, 0.1)}
                />
                <Path
                  d={leafPath(leafLen * 0.72, leafWid * 0.4, 'almond')}
                  fill={hi}
                  opacity={0.5}
                />
              </G>
            ) : null}
            {/* pea shoot: a curling tendril reaching up and over */}
            {type === 'pea' ? (
              <Path
                d={`M2 ${-leafLen * 0.3} C ${10 * s} ${-leafLen * 0.9} ${16 * s} ${-leafLen * 0.4} ${11 * s} ${-leafLen * 0.1} C ${8 * s} ${leafLen * 0.05} ${13 * s} ${leafLen * 0.12} ${15 * s} ${-leafLen * 0.05}`}
                stroke={stem}
                strokeWidth={Math.max(1, 1.5 * s)}
                fill="none"
                strokeLinecap="round"
              />
            ) : null}
          </>
        )}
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

/** A green seedling colour/shape, from its own illus palette, with a sensible default. */
function greenSpec(g) {
  const key = g?.key || '';
  const art = GREEN_ART[key] || {};
  return {
    stem: g?.illus?.stem || art.stem || '#CDE8A8',
    leaf: g?.illus?.leaf || art.leaf || '#4FB06E',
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
 *   glow?: string }} props
 *   `item` — a green card ({ key, illus }) for kind="green", or a pack ({ id, greens }) for "pack".
 */
export function MicrogreenArt({ item, kind = 'green', size = 66, radius = 16, glow, style }) {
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
          <Stop offset="0" stopColor="#102A1C" />
          <Stop offset="0.55" stopColor={colors.night2} />
          <Stop offset="1" stopColor={colors.night} />
        </LinearGradient>
        <RadialGradient id={glowId} cx="50%" cy="64%" r="60%">
          <Stop offset="0" stopColor={accent} stopOpacity="0.5" />
          <Stop offset="0.5" stopColor={accent} stopOpacity="0.12" />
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
        {/* grow-light glow rising from the soil */}
        <Rect x={0} y={0} width={vb.w} height={vb.h} fill={`url(#${glowId})`} />

        {/* soil / tray band */}
        <Rect
          x={0}
          y={soilY}
          width={vb.w}
          height={vb.h - soilY}
          fill={colors.night}
          opacity={0.9}
        />
        <Rect x={0} y={soilY} width={vb.w} height={2} fill={accent} opacity={0.35} />
        {/* a few seeds on the soil */}
        {Array.from({ length: kind === 'pack' ? 7 : 4 }).map((_, i) => (
          <Circle
            key={i}
            cx={(vb.w / (kind === 'pack' ? 8 : 5)) * (i + 1)}
            cy={soilY + (kind === 'pack' ? 10 : 8)}
            r={kind === 'pack' ? 2.1 : 1.8}
            fill="#C8B68A"
            opacity={0.5}
          />
        ))}

        {/* seedlings — drawn back-to-front so the fainter, set-back ones sit behind */}
        {seedlings.map((sd, i) => (
          <Seedling key={i} baseY={soilY} {...sd} />
        ))}

        {/* top sheen for the glass-tile feel */}
        <Rect x={0} y={0} width={vb.w} height={vb.h * 0.5} fill={`url(#${sheen})`} />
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
