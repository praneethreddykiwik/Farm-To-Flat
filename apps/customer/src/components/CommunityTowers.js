import React, { useEffect, useMemo } from 'react';
import { View } from 'react-native';
import { useSelector } from 'react-redux';
import Svg, { ClipPath, Defs, G, Polygon, Rect, Text as SvgText } from 'react-native-svg';
import Animated, {
  Easing,
  useAnimatedProps,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { selectReducedMotion } from '../features/ui/uiSlice';
import { lowEnd } from '../lib/deviceTier';
import { clamp01, leaderIndex, shortLabel, towerLayout } from '../lib/leaderboard';
import { colors, fonts } from '../theme';

const AnimatedRect = Animated.createAnimatedComponent(Rect);

/**
 * The community as a little isometric town (WP-17): one building per tower, each filling with
 * "energy" up to its share of homes that ordered this month — the fullest one wears a crown.
 * Pseudo-3D in plain SVG (two skewed faces and a roof per building) and Reanimated: no native
 * module, so it ships over the air. With "reduce motion" on, the levels are simply drawn.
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
  height = 220,
  accessibilityLabel,
}) {
  const reduced = useSelector(selectReducedMotion);
  const list = (items || []).slice(0, 20);
  const layout = useMemo(() => towerLayout(list.length, { row }), [list.length, row]);
  const leader = dim ? -1 : leaderIndex(list.map((x) => x.fill));
  if (!list.length) return null;
  return (
    <View
      style={{ height, width: '100%' }}
      accessible={!onSelect}
      accessibilityRole="image"
      accessibilityLabel={accessibilityLabel}
    >
      <Svg width="100%" height="100%" viewBox={layout.viewBox} preserveAspectRatio="xMidYMid meet">
        <Ground items={layout.items} />
        {layout.items.map((g) => (
          <Building
            key={list[g.index].key}
            geo={g}
            item={list[g.index]}
            index={g.index}
            leader={g.index === leader}
            selected={selected === g.index}
            dim={dim}
            reduced={reduced}
            onPress={onSelect ? () => onSelect(g.index) : undefined}
          />
        ))}
      </Svg>
    </View>
  );
}

/** A soft isometric plot under the town, so the buildings stand on something. */
function Ground({ items }) {
  if (!items.length) return null;
  const xs = items.map((g) => g.cx);
  const ys = items.map((g) => g.gy);
  const pad = 30;
  const top = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: Math.min(...ys) - pad / 2 };
  const left = { x: Math.min(...xs) - pad * 1.4, y: (Math.min(...ys) + Math.max(...ys)) / 2 + 4 };
  const right = { x: Math.max(...xs) + pad * 1.4, y: left.y };
  const bottom = { x: top.x, y: Math.max(...ys) + pad / 2 + 6 };
  return (
    <Polygon
      points={`${top.x},${top.y} ${right.x},${right.y} ${bottom.x},${bottom.y} ${left.x},${left.y}`}
      fill={colors.canvasDeep}
      opacity={0.9}
    />
  );
}

function Building({ geo, item, index, leader, selected, dim, reduced, onPress }) {
  const { cx, gy, a, b, h } = geo;
  const level = useSharedValue(reduced ? clamp01(item.fill) : 0);
  const wave = useSharedValue(0);
  useEffect(() => {
    const to = clamp01(item.fill);
    if (reduced) {
      level.value = to;
      wave.value = 0;
      return;
    }
    level.value = withDelay(
      120 + index * 70,
      withTiming(to, { duration: 1100, easing: Easing.out(Easing.cubic) }),
    );
    // A slow ripple on the surface once it has filled — off on phones that need it easy.
    if (!lowEnd && to > 0.02)
      wave.value = withDelay(
        1300 + index * 70,
        withRepeat(
          withSequence(
            withTiming(1, { duration: 1400, easing: Easing.inOut(Easing.sin) }),
            withTiming(0, { duration: 1400, easing: Easing.inOut(Easing.sin) }),
          ),
          -1,
        ),
      );
  }, [item.fill, reduced, index, level, wave]);

  // The liquid, in each face's own (unskewed) coordinates: the face is a plain rectangle there and
  // the group's skew turns it into the slanted wall, so the surface slants with the wall too.
  const liquidLeft = useAnimatedProps(() => {
    const f = Math.max(
      0,
      Math.min(h, level.value * h + (level.value > 0.02 ? wave.value * 1.6 : 0)),
    );
    return { y: gy - f, height: f };
  });
  const liquidRight = useAnimatedProps(() => {
    const f = Math.max(
      0,
      Math.min(h, level.value * h + (level.value > 0.02 ? (1 - wave.value) * 1.6 : 0)),
    );
    return { y: gy - f, height: f };
  });

  const id = `t${index}`;
  const roofY = gy - h;
  const roof = [
    `${cx},${roofY}`,
    `${cx - a},${roofY - a / 2}`,
    `${cx - a + b},${roofY - a / 2 - b / 2}`,
    `${cx + b},${roofY - b / 2}`,
  ].join(' ');
  const wallL = dim ? colors.canvas : colors.white;
  const wallR = dim ? colors.canvasDeep : colors.leafSoft;
  const liquidL = dim ? colors.mint : colors.sprout;
  const liquidR = dim ? colors.leafSoft : colors.sproutDeep;
  const edge = selected ? colors.leafDeep : colors.hairline;
  const edgeW = selected ? 1.8 : 0.8;
  // Window rows, faint, so a tower reads as a building and not a box.
  const floors = Math.max(3, Math.round(h / 12));
  const windows = [];
  for (let f = 1; f < floors; f += 1) windows.push(gy - (h * f) / floors);

  return (
    <G onPress={onPress} accessibilityLabel={item.label}>
      <Defs>
        <ClipPath id={`${id}l`}>
          <Rect x={cx - a} y={gy - h} width={a} height={h} />
        </ClipPath>
        <ClipPath id={`${id}r`}>
          <Rect x={cx} y={gy - h} width={b} height={h} />
        </ClipPath>
      </Defs>
      {/* left wall: (x, y) → (x, y + 0.5(x − cx)) */}
      <G transform={`matrix(1 0.5 0 1 0 ${-0.5 * cx})`}>
        <Rect
          x={cx - a}
          y={gy - h}
          width={a}
          height={h}
          fill={wallL}
          stroke={edge}
          strokeWidth={edgeW}
        />
        <G clipPath={`url(#${id}l)`}>
          <AnimatedRect
            x={cx - a}
            width={a}
            fill={liquidL}
            opacity={0.95}
            animatedProps={liquidLeft}
          />
          {windows.map((y) => (
            <Rect
              key={y}
              x={cx - a + 4}
              y={y - 1}
              width={a - 8}
              height={1.2}
              fill={colors.ink}
              opacity={0.06}
            />
          ))}
        </G>
      </G>
      {/* right wall: (x, y) → (x, y − 0.5(x − cx)) */}
      <G transform={`matrix(1 -0.5 0 1 0 ${0.5 * cx})`}>
        <Rect
          x={cx}
          y={gy - h}
          width={b}
          height={h}
          fill={wallR}
          stroke={edge}
          strokeWidth={edgeW}
        />
        <G clipPath={`url(#${id}r)`}>
          <AnimatedRect
            x={cx}
            width={b}
            fill={liquidR}
            opacity={0.95}
            animatedProps={liquidRight}
          />
          {windows.map((y) => (
            <Rect
              key={y}
              x={cx + 3}
              y={y - 1}
              width={b - 6}
              height={1.2}
              fill={colors.ink}
              opacity={0.08}
            />
          ))}
        </G>
      </G>
      <Polygon
        points={roof}
        fill={item.mine ? colors.leaf : dim ? colors.canvasDeep : colors.leafDeep}
        stroke={edge}
        strokeWidth={edgeW}
      />
      {leader ? (
        <Polygon
          points={crown(cx - a / 2 + b / 2, roofY - a / 2 - b / 2 - 4)}
          fill={colors.amber}
          stroke={colors.white}
          strokeWidth={0.8}
        />
      ) : null}
      {/* On the roof, not on the ground: a front tower hides the ground in front of the one behind
          it, but every roof is visible (towers are drawn back to front). */}
      <SvgText
        x={cx + (b - a) / 2}
        y={roofY - (a + b) / 4 + 3}
        fontSize={9}
        fontFamily={fonts.bodyMedium}
        fill={dim && !item.mine ? colors.ink2 : colors.white}
        textAnchor="middle"
      >
        {shortLabel(item.label)}
      </SvgText>
    </G>
  );
}

/** A small three-point crown, centred on (x, y) bottom. */
function crown(x, y) {
  const w = 7;
  return [
    `${x - w},${y}`,
    `${x - w},${y - 6}`,
    `${x - w / 2},${y - 3}`,
    `${x},${y - 8}`,
    `${x + w / 2},${y - 3}`,
    `${x + w},${y - 6}`,
    `${x + w},${y}`,
  ].join(' ');
}
