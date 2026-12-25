import React, { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSelector } from 'react-redux';
import Svg, { Ellipse, Polygon } from 'react-native-svg';
import Animated, {
  Easing,
  runOnJS,
  useAnimatedProps,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withDecay,
  withDelay,
  withTiming,
} from 'react-native-reanimated';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { selectReducedMotion } from '../features/ui/uiSlice';
import { lowEnd } from '../lib/deviceTier';
import { clamp01, leaderIndex, shortLabel } from '../lib/leaderboard';
import { colors, fonts } from '../theme';

const AnimatedPolygon = Animated.createAnimatedComponent(Polygon);
const LABEL_W = 40; // half-width box each tower label is centred in (screen px)

// Scene is a small town of boxes on the ground plane (y up). We place one box per tower on a grid,
// then view it through a fixed 2:1 isometric camera whose azimuth (`theta`) the finger spins. All the
// geometry is plain SVG polygons whose points are recomputed on the UI thread by Reanimated, so the
// spin is smooth and still ships over the air — no native 3D module. Reduce-motion / low-end phones
// get the same scene held at a fixed angle.
const STEP = 46; // gap between plots
const FOOT = 15; // half-footprint of a tower
const BASEH = 66; // base tower height
const ROT = 0.011; // radians of spin per finger-pixel
const BUCKET = Math.PI / 12; // re-sort front-to-back every 15°

/** Isometric projection of a world point (x,y,z) at azimuth theta → [screenX, screenY]. */
function proj(x, y, z, c, s) {
  'worklet';
  const X = x * c - z * s;
  const Z = x * s + z * c;
  return [X - Z, (X + Z) * 0.5 - y];
}

/**
 * The two wall faces of a tower that currently face the camera, left-to-right. A side face is
 * visible when its rotated outward normal leans toward the viewer (Dx+Dz>0); at any angle that is
 * the two adjacent near faces. Returned in world coords so the caller can raise them to any height.
 */
function visibleFaces(theta, wx, wz, s) {
  'worklet';
  const c = Math.cos(theta);
  const sn = Math.sin(theta);
  const defs = [
    { nx: 1, nz: 0, b0: [wx + s, wz + s], b1: [wx + s, wz - s] },
    { nx: -1, nz: 0, b0: [wx - s, wz - s], b1: [wx - s, wz + s] },
    { nx: 0, nz: 1, b0: [wx - s, wz + s], b1: [wx + s, wz + s] },
    { nx: 0, nz: -1, b0: [wx + s, wz - s], b1: [wx - s, wz - s] },
  ];
  const out = [];
  for (let k = 0; k < 4; k += 1) {
    const d = defs[k];
    const Dx = d.nx * c - d.nz * sn;
    const Dz = d.nx * sn + d.nz * c;
    if (Dx + Dz > 0.0001) {
      const p0 = proj(d.b0[0], 0, d.b0[1], c, sn);
      const p1 = proj(d.b1[0], 0, d.b1[1], c, sn);
      out.push({ b0: d.b0, b1: d.b1, cx: (p0[0] + p1[0]) / 2 });
    }
  }
  out.sort((a, b) => a.cx - b.cx);
  return out;
}

/** Front-to-back order of the towers at a given angle (nearest drawn last). */
function depthOrder(model, theta) {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  return model
    .map((b) => ({ i: b.index, d: b.wx * c - b.wz * s + (b.wx * s + b.wz * c) }))
    .sort((a, b) => a.d - b.d)
    .map((o) => o.i);
}

/** One tower per item on a centred grid; back-to-front spin needs them centred on the origin. */
function townModel(list, row) {
  const n = list.length;
  const cols = row ? n : Math.min(n, Math.max(1, Math.ceil(Math.sqrt(n * 1.4))));
  const rows = Math.ceil(n / cols);
  return list.map((it, k) => {
    const i = k % cols;
    const j = Math.floor(k / cols);
    const hy = BASEH * (0.82 + 0.18 * (((k * 37) % 11) / 10));
    return {
      index: k,
      wx: (i - (cols - 1) / 2) * STEP,
      wz: (j - (rows - 1) / 2) * STEP,
      s: FOOT,
      hy,
    };
  });
}

/**
 * The community as a little isometric town you can spin with a finger (WP-17): one building per
 * tower, each filling with "energy" up to its share of homes that ordered this month — the fullest
 * wears a crown. Drag left/right to rotate the whole town 360°; let go and it eases to a stop. Tap a
 * tower to pick it. Pure SVG + Reanimated, so it ships over the air; held still with reduce motion.
 *
 * @param {{
 *   items: { key: string, label: string, fill: number, mine?: boolean }[],
 *   selected?: number|null,
 *   onSelect?: (index: number) => void,
 *   row?: boolean,
 *   dim?: boolean,
 *   height?: number,
 *   accessibilityLabel?: string,
 * }} props
 */
export function CommunityTowers({
  items,
  selected = null,
  onSelect,
  row = false,
  dim = false,
  height = 240,
  accessibilityLabel,
}) {
  const reduced = useSelector(selectReducedMotion);
  const list = (items || []).slice(0, 20);
  const model = useMemo(() => townModel(list, row), [list, row]);
  const leader = dim ? -1 : leaderIndex(list.map((x) => x.fill));
  const spin = !!onSelect && !reduced && !lowEnd && list.length > 1;

  const theta = useSharedValue(0);
  const start = useSharedValue(0);
  const [bucket, setBucket] = useState(0);
  const [box, setBox] = useState({ w: 1, h: 1 });

  // The scene's extent changes as it turns, so size the viewBox to the whole 360° sweep once.
  const vb = useMemo(() => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let a = 0; a < Math.PI * 2; a += Math.PI / 12) {
      const c = Math.cos(a);
      const s = Math.sin(a);
      for (const b of model) {
        for (const sx of [-1, 1]) {
          for (const sz of [-1, 1]) {
            for (const hy of [0, b.hy]) {
              const X = (b.wx + sx * b.s) * c - (b.wz + sz * b.s) * s;
              const Z = (b.wx + sx * b.s) * s + (b.wz + sz * b.s) * c;
              const px = X - Z;
              const py = (X + Z) * 0.5 - hy;
              if (px < minX) minX = px;
              if (px > maxX) maxX = px;
              if (py < minY) minY = py;
              if (py > maxY) maxY = py;
            }
          }
        }
      }
    }
    if (!Number.isFinite(minX)) return { str: '0 0 100 60', minX: 0, minY: 0, w: 100, h: 60 };
    const padX = 16;
    const padTop = 16;
    const padBot = 20;
    const x0 = minX - padX;
    const y0 = minY - padTop;
    const w = maxX - minX + padX * 2;
    const h = maxY - minY + padTop + padBot;
    return {
      str: `${x0.toFixed(1)} ${y0.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)}`,
      minX: x0,
      minY: y0,
      w,
      h,
    };
  }, [model]);

  // Re-sort front-to-back only every 15°: the paint order changes slowly, the motion stays per-frame.
  useAnimatedReaction(
    () => Math.round(theta.value / BUCKET),
    (k, prev) => {
      if (k !== prev) runOnJS(setBucket)(k);
    },
  );
  const order = useMemo(
    () => (spin ? depthOrder(model, bucket * BUCKET) : depthOrder(model, 0)),
    [model, bucket, spin],
  );

  // Tap-to-select: map the touch into viewBox space (xMidYMid meet) and pick the nearest roof.
  const pick = (vx, vy) => {
    if (!onSelect) return;
    const scale = Math.min(box.w / vb.w, box.h / vb.h);
    const offX = (box.w - vb.w * scale) / 2;
    const offY = (box.h - vb.h * scale) / 2;
    const sx = vb.minX + (vx - offX) / scale;
    const sy = vb.minY + (vy - offY) / scale;
    const c = Math.cos(theta.value);
    const sn = Math.sin(theta.value);
    let best = -1;
    let bestD = 36 * 36;
    for (const b of model) {
      const X = b.wx * c - b.wz * sn;
      const Z = b.wx * sn + b.wz * c;
      const px = X - Z;
      const py = (X + Z) * 0.5 - b.hy;
      const d = (px - sx) ** 2 + (py - sy) ** 2;
      if (d < bestD) {
        bestD = d;
        best = b.index;
      }
    }
    if (best >= 0) onSelect(best);
    else if (selected != null) onSelect(selected);
  };

  const gesture = useMemo(() => {
    const pan = Gesture.Pan()
      .activeOffsetX([-12, 12]) // let vertical drags scroll the page
      .onBegin(() => {
        start.value = theta.value;
      })
      .onUpdate((e) => {
        theta.value = start.value + e.translationX * ROT;
      })
      .onEnd((e) => {
        theta.value = withDecay({ velocity: e.velocityX * ROT, deceleration: 0.997 });
      });
    const tap = Gesture.Tap()
      .maxDistance(10)
      .onEnd((e) => {
        runOnJS(pick)(e.x, e.y);
      });
    return Gesture.Race(pan, tap);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, box, vb, selected]);

  if (!list.length) return null;

  // Screen scale the SVG resolves to (xMidYMid meet), used to size the overlay letters so they match
  // the buildings on any card width.
  const labelScale = vb.w > 0 && vb.h > 0 ? Math.min(box.w / vb.w, box.h / vb.h) : 1;
  const labelFont = Math.max(7, Math.min(13, 9 * labelScale));

  const scene = (
    <Svg width="100%" height="100%" viewBox={vb.str} preserveAspectRatio="xMidYMid meet">
      <Ellipse
        cx={0}
        cy={0}
        rx={vb.w * 0.42}
        ry={vb.w * 0.2}
        fill={colors.canvasDeep}
        opacity={0.9}
      />
      {order.map((idx) => (
        <Building
          key={list[idx].key}
          b={model[idx]}
          item={list[idx]}
          theta={theta}
          reduced={reduced || !spin}
          leader={idx === leader}
          selected={selected === idx}
          dim={dim}
        />
      ))}
    </Svg>
  );

  return (
    <View
      style={{ height, width: '100%' }}
      onLayout={(e) => setBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}
      accessible={!onSelect}
      accessibilityRole="image"
      accessibilityLabel={accessibilityLabel}
    >
      {spin ? (
        <GestureDetector gesture={gesture}>
          <View collapsable={false} style={{ flex: 1 }}>
            {scene}
          </View>
        </GestureDetector>
      ) : (
        scene
      )}
      {/* Letters as an overlay, moved on the UI thread in lockstep with the buildings (see
          TowerLabel). pointerEvents none so the spin/tap gestures still reach the scene. */}
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        {list.map((it, idx) => (
          <TowerLabel
            key={it.key}
            b={model[idx]}
            item={it}
            theta={theta}
            box={box}
            vb={vb}
            fontSize={labelFont}
            color={dim && !it.mine ? colors.ink2 : colors.white}
          />
        ))}
      </View>
    </View>
  );
}

function Building({ b, item, theta, reduced, leader, selected, dim }) {
  const lv = useSharedValue(reduced ? clamp01(item.fill) : 0);
  useEffect(() => {
    const to = clamp01(item.fill);
    if (reduced) {
      lv.value = to;
      return;
    }
    lv.value = withDelay(
      120 + b.index * 60,
      withTiming(to, { duration: 1000, easing: Easing.out(Easing.cubic) }),
    );
  }, [item.fill, reduced, b.index, lv]);

  const wall0 = useAnimatedProps(() => {
    const c = Math.cos(theta.value);
    const sn = Math.sin(theta.value);
    const f = visibleFaces(theta.value, b.wx, b.wz, b.s)[0];
    if (!f) return { points: '', opacity: 0 };
    const B0 = proj(f.b0[0], 0, f.b0[1], c, sn);
    const B1 = proj(f.b1[0], 0, f.b1[1], c, sn);
    const T0 = proj(f.b0[0], b.hy, f.b0[1], c, sn);
    const T1 = proj(f.b1[0], b.hy, f.b1[1], c, sn);
    return {
      points: `${B0[0]},${B0[1]} ${B1[0]},${B1[1]} ${T1[0]},${T1[1]} ${T0[0]},${T0[1]}`,
      opacity: 1,
    };
  });
  const wall1 = useAnimatedProps(() => {
    const c = Math.cos(theta.value);
    const sn = Math.sin(theta.value);
    const f = visibleFaces(theta.value, b.wx, b.wz, b.s)[1];
    if (!f) return { points: '', opacity: 0 };
    const B0 = proj(f.b0[0], 0, f.b0[1], c, sn);
    const B1 = proj(f.b1[0], 0, f.b1[1], c, sn);
    const T0 = proj(f.b0[0], b.hy, f.b0[1], c, sn);
    const T1 = proj(f.b1[0], b.hy, f.b1[1], c, sn);
    return {
      points: `${B0[0]},${B0[1]} ${B1[0]},${B1[1]} ${T1[0]},${T1[1]} ${T0[0]},${T0[1]}`,
      opacity: 1,
    };
  });
  const liq0 = useAnimatedProps(() => {
    const level = lv.value;
    if (level <= 0.012) return { points: '', opacity: 0 };
    const c = Math.cos(theta.value);
    const sn = Math.sin(theta.value);
    const f = visibleFaces(theta.value, b.wx, b.wz, b.s)[0];
    if (!f) return { points: '', opacity: 0 };
    const fy = level * b.hy;
    const B0 = proj(f.b0[0], 0, f.b0[1], c, sn);
    const B1 = proj(f.b1[0], 0, f.b1[1], c, sn);
    const M0 = proj(f.b0[0], fy, f.b0[1], c, sn);
    const M1 = proj(f.b1[0], fy, f.b1[1], c, sn);
    return {
      points: `${B0[0]},${B0[1]} ${B1[0]},${B1[1]} ${M1[0]},${M1[1]} ${M0[0]},${M0[1]}`,
      opacity: 0.95,
    };
  });
  const liq1 = useAnimatedProps(() => {
    const level = lv.value;
    if (level <= 0.012) return { points: '', opacity: 0 };
    const c = Math.cos(theta.value);
    const sn = Math.sin(theta.value);
    const f = visibleFaces(theta.value, b.wx, b.wz, b.s)[1];
    if (!f) return { points: '', opacity: 0 };
    const fy = level * b.hy;
    const B0 = proj(f.b0[0], 0, f.b0[1], c, sn);
    const B1 = proj(f.b1[0], 0, f.b1[1], c, sn);
    const M0 = proj(f.b0[0], fy, f.b0[1], c, sn);
    const M1 = proj(f.b1[0], fy, f.b1[1], c, sn);
    return {
      points: `${B0[0]},${B0[1]} ${B1[0]},${B1[1]} ${M1[0]},${M1[1]} ${M0[0]},${M0[1]}`,
      opacity: 0.95,
    };
  });

  const roofProps = useAnimatedProps(() => {
    const c = Math.cos(theta.value);
    const sn = Math.sin(theta.value);
    const r0 = proj(b.wx + b.s, b.hy, b.wz + b.s, c, sn);
    const r1 = proj(b.wx + b.s, b.hy, b.wz - b.s, c, sn);
    const r2 = proj(b.wx - b.s, b.hy, b.wz - b.s, c, sn);
    const r3 = proj(b.wx - b.s, b.hy, b.wz + b.s, c, sn);
    return {
      points: `${r0[0]},${r0[1]} ${r1[0]},${r1[1]} ${r2[0]},${r2[1]} ${r3[0]},${r3[1]}`,
    };
  });

  const crownProps = useAnimatedProps(() => {
    const c = Math.cos(theta.value);
    const sn = Math.sin(theta.value);
    const p = proj(b.wx, b.hy, b.wz, c, sn);
    const x = p[0];
    const y = p[1] - 9;
    const w = 7;
    return {
      points: `${x - w},${y} ${x - w},${y - 6} ${x - w / 2},${y - 3} ${x},${y - 8} ${x + w / 2},${y - 3} ${x + w},${y - 6} ${x + w},${y}`,
    };
  });

  const wallL = dim ? colors.canvas : colors.white;
  const wallR = dim ? colors.canvasDeep : colors.leafSoft;
  const liqL = dim ? colors.mint : colors.sprout;
  const liqR = dim ? colors.leafSoft : colors.sproutDeep;
  const edge = selected ? colors.leafDeep : colors.hairline;
  const edgeW = selected ? 1.8 : 0.8;
  const roofFill = item.mine ? colors.leaf : dim ? colors.canvasDeep : colors.leafDeep;

  return (
    <>
      {/* right wall (behind), then liquid, then left wall + liquid, then roof on top */}
      <AnimatedPolygon animatedProps={wall1} fill={wallR} stroke={edge} strokeWidth={edgeW} />
      <AnimatedPolygon animatedProps={liq1} fill={liqR} />
      <AnimatedPolygon animatedProps={wall0} fill={wallL} stroke={edge} strokeWidth={edgeW} />
      <AnimatedPolygon animatedProps={liq0} fill={liqL} />
      <AnimatedPolygon
        animatedProps={roofProps}
        fill={roofFill}
        stroke={edge}
        strokeWidth={edgeW}
      />
      {leader ? (
        <AnimatedPolygon
          animatedProps={crownProps}
          fill={colors.amber}
          stroke={colors.white}
          strokeWidth={0.8}
        />
      ) : null}
    </>
  );
}

/**
 * The tower's letter, rendered as a reanimated RN <Text> laid over the SVG rather than as an SVG
 * <Text>: in react-native-svg 15 an animated SVG Text updates off the UI thread and trails the
 * Polygon buildings during a spin (the letters slide off their roofs). An Animated.View transform is
 * the canonical UI-thread path, so it moves in exact lockstep with the walls. We project the roof
 * centre on the UI thread, then map viewBox space → screen with the same xMidYMid-meet maths the
 * <Svg> uses, so the letter sits where the SVG would have drawn it.
 */
function TowerLabel({ b, item, theta, box, vb, fontSize, color }) {
  const style = useAnimatedStyle(() => {
    const scale = vb.w > 0 && vb.h > 0 ? Math.min(box.w / vb.w, box.h / vb.h) : 0;
    const offX = (box.w - vb.w * scale) / 2;
    const offY = (box.h - vb.h * scale) / 2;
    const c = Math.cos(theta.value);
    const sn = Math.sin(theta.value);
    const [px, py] = proj(b.wx, b.hy, b.wz, c, sn);
    const sx = offX + (px - vb.minX) * scale;
    const sy = offY + (py - vb.minY) * scale + 3 * scale;
    return /** @type {any} */ ({
      transform: [{ translateX: sx - LABEL_W / 2 }, { translateY: sy - fontSize * 0.6 }],
    });
  });
  return (
    <Animated.View style={[styles.label, style]} pointerEvents="none">
      <Text
        numberOfLines={1}
        style={{ fontSize, fontFamily: fonts.bodyMedium, color, textAlign: 'center' }}
      >
        {shortLabel(item.label)}
      </Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  label: { position: 'absolute', left: 0, top: 0, width: LABEL_W },
});
