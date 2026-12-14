import React, { useEffect, useState } from 'react';
import { AccessibilityInfo, StyleSheet, View } from 'react-native';
import Animated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { colors } from '../theme';
import { kv } from '../lib/kv';
import * as SplashScreen from 'expo-splash-screen';
import { MAX_HOLD_MS } from '../lib/bootTiming';
import { LEAVES, WORD_ASPECT, Wordmark } from './BrandMark';
import { FirstRunIntro } from './FirstRunIntro';
import { decideFirstRunIntro } from '../lib/firstRunIntro';
import { loadUpdates } from '../lib/updatesModule';

/**
 * The opening of the app.
 *
 * Every launch: the three leaves of the mark unfurl one after another, and "fooducia" is written
 * in beside them — about a second and a half, on the same off-white as the system splash screen
 * underneath, so the hand-over from one to the other is invisible.
 *
 * The very first launch on a phone: the logo then gives way to the introduction (FirstRunIntro):
 * choose a language, a three-step story of the overnight harvest, and the overnight clock with
 * one button to start. That is shown once and remembered on the phone; after it, only the logo.
 *
 * It takes the system splash down itself, the moment it is on screen, and starts drawing; it
 * steps aside only once the app behind it is ready (`start`). The screens underneath load meanwhile.
 */

const SEEN_KEY = 'ui.introSeen.v1';

const readSeen = () => {
  try {
    return !!kv.getString(SEEN_KEY);
  } catch {
    return true; // a phone that cannot remember should not be shown the introduction every time
  }
};
const markSeen = () => {
  try {
    kv.setString(SEEN_KEY, new Date().toISOString());
  } catch {
    /* nothing to do */
  }
};

/** Read once, at start: show the introduction on this launch? Rules in lib/firstRunIntro.js. */
const isFirstRun = () => {
  const { show, markSeen: mark } = decideFirstRunIntro({
    seen: readSeen(),
    updates: loadUpdates(),
    dev: __DEV__,
  });
  if (mark) markSeen();
  return show;
};

const MARK = 132;
const WORD_W = 236;

/** One leaf, growing from the foot of its stem. */
function Leaf({ leaf, delay, go }) {
  const p = useSharedValue(0);
  useEffect(() => {
    if (go) p.value = withDelay(delay, withSpring(1, { damping: 13, stiffness: 120, mass: 0.9 }));
  }, [go, delay, p]);
  const k = MARK / 1000;
  const style = useAnimatedStyle(() => ({
    opacity: Math.min(1, p.value * 3),
    transform: /** @type {any} */ ([
      { rotate: `${(1 - p.value) * -55}deg` },
      { scale: 0.35 + 0.65 * p.value },
    ]),
  }));
  return (
    <Animated.Image
      source={leaf.src}
      resizeMode="contain"
      style={[
        {
          position: 'absolute',
          left: leaf.x * k,
          top: leaf.y * k,
          width: leaf.w * k,
          height: leaf.h * k,
          transformOrigin: '4% 96%',
        },
        style,
      ]}
    />
  );
}

/**
 * @param {{ start: boolean, onDone?: () => void }} props  `start`: the app behind is ready to be
 *   seen. `onDone`: called once the logo steps aside (for the start-up timings).
 */
export function BrandIntro({ start, onDone }) {
  const [firstRun] = useState(isFirstRun);
  const [gone, setGone] = useState(false);
  const [reduce, setReduce] = useState(false);
  const [showLines, setShowLines] = useState(false);

  const word = useSharedValue(0); // the wordmark being written in, 0 → 1
  const lift = useSharedValue(0); // the logo rising to make room for the introduction
  const out = useSharedValue(1); // the whole cover, 1 = shown

  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled?.()
      .then((v) => setReduce(!!v))
      .catch(() => {});
  }, []);

  // The drawing starts the moment this is on screen — it does not wait for the app behind it, so
  // there is never a blank screen between the system splash and the logo. Only the stepping aside
  // waits for the app to be ready (`start`).
  const [played, setPlayed] = useState(false);
  const [drawn, setDrawn] = useState(false);
  const onShown = () => {
    if (played) return;
    setPlayed(true);
    SplashScreen.hideAsync().catch(() => {});
  };

  useEffect(() => {
    if (!played) return undefined;
    const fast = reduce ? 0.4 : 1;
    word.value = withDelay(
      520 * fast,
      withTiming(1, { duration: 700 * fast, easing: Easing.out(Easing.cubic) }),
    );
    const t = setTimeout(() => setDrawn(true), 1650 * fast);
    return () => clearTimeout(t);
  }, [played, reduce, word]);

  // Drawn and still waiting: give it MAX_HOLD_MS, then step aside regardless (not on the very first
  // launch, where the introduction and its button are the point).
  const [waitedEnough, setWaitedEnough] = useState(false);
  useEffect(() => {
    if (!drawn || start || firstRun) return undefined;
    const t = setTimeout(() => setWaitedEnough(true), MAX_HOLD_MS);
    return () => clearTimeout(t);
  }, [drawn, start, firstRun]);
  const go = start || waitedEnough;

  useEffect(() => {
    if (!drawn || !go) return undefined;
    if (firstRun) {
      // The logo lifts away and the introduction fades in on the same off-white behind it.
      lift.value = withTiming(1, { duration: 520, easing: Easing.inOut(Easing.cubic) });
      const t = setTimeout(() => setShowLines(true), 380);
      return () => clearTimeout(t);
    }
    // Every other launch: the logo has had its moment and the app is ready — step aside.
    out.value = withTiming(0, { duration: 380, easing: Easing.in(Easing.quad) }, (done) => {
      if (done) runOnJS(setGone)(true);
    });
    onDone?.();
    return undefined;
  }, [drawn, go, firstRun, lift, out, onDone]);

  const finish = () => {
    markSeen();
    out.value = withTiming(0, { duration: 420, easing: Easing.in(Easing.quad) }, (done) => {
      if (done) runOnJS(setGone)(true);
    });
  };

  const cover = useAnimatedStyle(() => ({ opacity: out.value }));
  const lockup = useAnimatedStyle(() => ({
    opacity: 1 - lift.value,
    transform: /** @type {any} */ ([
      { translateY: -lift.value * 60 },
      { scale: 1 - lift.value * 0.08 },
    ]),
  }));
  const wordClip = useAnimatedStyle(() => ({ width: WORD_W * word.value }));
  const wordIn = useAnimatedStyle(() => ({
    opacity: Math.min(1, word.value * 2),
    transform: [{ translateY: (1 - word.value) * 8 }],
  }));

  if (gone) return null;

  return (
    <Animated.View
      style={[StyleSheet.absoluteFill, styles.root, cover]}
      pointerEvents={firstRun ? 'auto' : 'none'}
      accessibilityViewIsModal={firstRun}
    >
      <Animated.View
        style={[styles.lockup, lockup]}
        accessible
        accessibilityLabel="Fooducia"
        onLayout={onShown}
      >
        <View style={{ width: MARK, height: MARK }}>
          {LEAVES.map((leaf, i) => (
            <Leaf key={i} leaf={leaf} delay={i * 140} go={played} />
          ))}
        </View>
        <Animated.View style={[styles.wordWrap, wordIn]}>
          <Animated.View style={[{ overflow: 'hidden', height: WORD_W / WORD_ASPECT }, wordClip]}>
            <Wordmark width={WORD_W} />
          </Animated.View>
        </Animated.View>
      </Animated.View>

      {firstRun && showLines ? <FirstRunIntro onDone={finish} /> : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: {
    zIndex: 1000,
    elevation: 1000,
    backgroundColor: colors.canvas,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lockup: { alignItems: 'center' },
  wordWrap: { marginTop: 10, width: WORD_W, alignItems: 'flex-start' },
});
