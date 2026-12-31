import React, { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { ProductImage } from '../../ui';
import { colors } from '../../theme';

/** The pack's photos, in order: the `images` list if present, else the single `image`, else none. */
export function packImages(plan) {
  if (Array.isArray(plan?.images) && plan.images.length) return plan.images;
  return plan?.image ? [plan.image] : [];
}

/**
 * An auto-scrolling photo carousel for a microgreens pack — used on the browse tile and the pack
 * detail hero. Fills its parent (which sets the size and rounded clip); pages through the owner's
 * photos on a timer, pausing while the shopper is touching it, with page dots. A single photo draws
 * as a plain image (no timer, no dots).
 *
 * @param {{ images: string[], name?: string, renderWidth?: number, interval?: number,
 *           dots?: boolean, dotAlign?: 'top'|'bottom' }} props
 */
export function PackImageCarousel({
  images,
  name,
  renderWidth = 640,
  interval = 3200,
  dots = true,
  dotAlign = 'bottom',
}) {
  const list = images || [];
  const [{ w, h }, setSize] = useState({ w: 0, h: 0 });
  const [active, setActive] = useState(0);
  const ref = useRef(null);
  const idx = useRef(0);
  const paused = useRef(false);

  const many = list.length > 1;

  useEffect(() => {
    if (!many || w <= 0) return undefined;
    const timer = setInterval(() => {
      if (paused.current) return;
      idx.current = (idx.current + 1) % list.length;
      ref.current?.scrollTo({ x: idx.current * w, animated: true });
      setActive(idx.current);
    }, interval);
    return () => clearInterval(timer);
  }, [many, w, list.length, interval]);

  const onScroll = (e) => {
    if (w <= 0) return;
    const i = Math.round(e.nativeEvent.contentOffset.x / w);
    idx.current = i;
    if (i !== active) setActive(i);
  };

  return (
    <View
      style={StyleSheet.absoluteFill}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        setSize((s) => (s.w === width && s.h === height ? s : { w: width, h: height }));
      }}
    >
      <ScrollView
        ref={ref}
        horizontal
        style={styles.scroll}
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        scrollEnabled={many}
        onScroll={onScroll}
        scrollEventThrottle={16}
        onTouchStart={() => {
          paused.current = true;
        }}
        onScrollBeginDrag={() => {
          paused.current = true;
        }}
        onMomentumScrollEnd={() => {
          paused.current = false;
        }}
      >
        {list.map((uri, i) => (
          <View key={`${uri}-${i}`} style={{ width: w, height: h }}>
            {w > 0 ? (
              <ProductImage
                uri={uri}
                name={name}
                size="fill"
                radius={0}
                renderWidth={renderWidth}
                transition={0}
              />
            ) : null}
          </View>
        ))}
      </ScrollView>
      {dots && many ? (
        <View
          style={[styles.dots, dotAlign === 'top' ? styles.dotsTop : styles.dotsBottom]}
          pointerEvents="none"
        >
          {list.map((_, i) => (
            <View key={i} style={[styles.dot, i === active && styles.dotActive]} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // flexGrow:0 keeps the horizontal strip at its own (item) height — repo convention.
  scroll: { flexGrow: 0 },
  dots: {
    position: 'absolute',
    left: 0,
    right: 0,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 5,
  },
  dotsBottom: { bottom: 10 },
  dotsTop: { top: 12 },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: 'rgba(255,255,255,0.55)',
  },
  dotActive: {
    width: 16,
    backgroundColor: colors.white,
  },
});
