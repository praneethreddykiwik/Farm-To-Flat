/**
 * The voice panel: talk to the whole app.
 *
 * Opens from the mic in the search bar. While it is open the phone listens; what the shopper says
 * is understood by Fooducia's own engine (lib/voice/parse.js) and done as they speak: products go
 * into the basket, amounts change, screens open, checkout starts. The screen behind stays visible,
 * so the basket and pages change in front of them. Every line it did can be undone with one tap,
 * or by saying "undo".
 *
 * It never pays, and never cancels an order by itself: checkout ends with the Razorpay sheet's own
 * tap, and "cancel my order" opens the order so the shopper confirms there.
 *
 * Where the phone has no microphone (the simulator), or the shopper prefers, the same engine takes
 * typed words, a letter at a time, exactly as it takes speech.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, {
  Easing,
  FadeIn,
  FadeInDown,
  FadeOut,
  LinearTransition,
  SlideInDown,
  SlideOutDown,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import {
  ArrowUpRight,
  Check,
  CircleHelp,
  Keyboard as KeyboardIcon,
  Languages,
  Mic,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Undo2,
  X,
} from 'lucide-react-native';
import { useDispatch, useSelector } from 'react-redux';
import { useRouter } from 'expo-router';
import { Pressy, Small, Text } from '../ui';
import { colors } from '../theme';
import { api, useGetCartQuery, useGetCatalogQuery, useGetOrdersQuery } from '../api/api';
import { selectIsSignedIn } from '../features/auth/authSlice';
import { selectLanguage, setLanguage, showToast } from '../features/ui/uiSlice';
import { selectHousehold } from '../features/household/householdSlice';
import { pendingQty, requestQuantity } from '../lib/cartWrites';
import { haptic } from '../lib/haptics';
import { useKeyboardHeight } from '../hooks/useKeyboardHeight';
import { t } from '../lib/i18n';
import { track } from '../lib/tracking';
import { isLiveStatus, pickLiveOrder } from '../lib/liveOrder';
import { buildProductIndex } from '../lib/voice/products';
import { createVoiceSession } from '../lib/voice/session';
import { formatQty } from '../lib/voice/quantity';
import { canHear, closeVoice, useListener, useVoiceOpen } from '../lib/voice/listen';
import { VoiceMark } from './VoiceOrb';

/** Where each spoken screen name goes. */
export const SCREEN_ROUTES = {
  bag: '/cart',
  home: '/(tabs)',
  orders: '/(tabs)/orders',
  wallet: '/(tabs)/wallet',
  account: '/(tabs)/account',
  plan: '/(tabs)/plan',
  notifications: '/notifications',
  leaderboard: '/leaderboard',
  calendar: '/calendar',
  support: '/support',
  invite: '/invite',
  mornings: '/profile',
  search: '/search',
};

const SCREEN_NAMES = {
  en: {
    bag: 'Basket',
    home: 'Home',
    orders: 'Orders',
    wallet: 'Wallet',
    account: 'Account',
    plan: 'Plan',
    notifications: 'Notifications',
    leaderboard: 'Leaderboard',
    calendar: 'Calendar',
    support: 'Help',
    invite: 'Invite',
    mornings: 'Your mornings',
    search: 'Search',
  },
  hi: {
    bag: 'टोकरी',
    home: 'होम',
    orders: 'ऑर्डर',
    wallet: 'वॉलेट',
    account: 'खाता',
    plan: 'प्लान',
    notifications: 'सूचनाएँ',
    leaderboard: 'लीडरबोर्ड',
    calendar: 'कैलेंडर',
    support: 'मदद',
    invite: 'न्योता',
    mornings: 'आपकी सुबहें',
    search: 'खोज',
  },
  te: {
    bag: 'బుట్ట',
    home: 'హోమ్',
    orders: 'ఆర్డర్లు',
    wallet: 'వాలెట్',
    account: 'ఖాతా',
    plan: 'ప్లాన్',
    notifications: 'నోటిఫికేషన్లు',
    leaderboard: 'లీడర్‌బోర్డ్',
    calendar: 'క్యాలెండర్',
    support: 'సహాయం',
    invite: 'ఆహ్వానం',
    mornings: 'మీ ఉదయాలు',
    search: 'వెతుకు',
  },
};

/** How long a pause counts as "finished speaking" for the request still being said. */
const SETTLE_MS = 900;

const nameIn = (product, lang) => product?.names?.[lang] || product?.name || '';

/** One line of what was done, in the shopper's language. */
export function describeEffect(e, lang) {
  const name = nameIn(e.product, lang);
  switch (e.kind) {
    case 'added':
    case 'changed':
      return t('voiceSet', lang, { name, qty: formatQty(e.product, e.after) });
    case 'removed':
      return t('voiceRemoved', lang, { name });
    case 'unchanged':
      return t('voiceAlready', lang, { name, qty: formatQty(e.product, e.after) });
    case 'notInBasket':
      return t('voiceNotInBasket', lang, { name });
    case 'cleared':
      return t('voiceCleared', lang);
    case 'undid':
      return e.product ? `${t('voiceUndid', lang)}: ${name}` : t('voiceUndid', lang);
    case 'nothingToUndo':
      return t('voiceNothingToUndo', lang);
    case 'navigated':
      return t('voiceOpened', lang, {
        screen: (SCREEN_NAMES[lang] || SCREEN_NAMES.en)[e.screen] || e.screen,
      });
    case 'openedProduct':
      return t('voiceOpened', lang, { screen: name });
    case 'searched':
      return t('voiceSearched', lang, { q: e.query });
    case 'notUnderstood':
      return t('voiceNotUnderstood', lang, { words: (e.words || []).join(' ') });
    case 'language':
      return t('voiceLanguage', lang);
    case 'command':
      return (
        {
          CHECKOUT: t('voiceCheckout', lang),
          REPEAT_LAST: t('voiceRepeat', lang),
          TRACK: t('voiceTrack', lang),
          CANCEL_ORDER: t('voiceCancel', lang),
          STOP: t('voiceDone', lang),
          HELP: t('voiceHint', lang),
        }[e.command] || ''
      );
    default:
      return '';
  }
}

/** Pulsing ring behind the mic while it listens. */
/** Smooth, not springy: the panel glides up and settles, it does not bounce. */
const EASE_OUT = Easing.bezier(0.22, 1, 0.36, 1);
const GLIDE = LinearTransition.duration(260).easing(EASE_OUT);

/** The examples inside the hint text ("…"), as chips. */
const examplesOf = (hint) => (hint.match(/“([^”]+)”/g) || []).map((x) => x.slice(1, -1));

const ICON_OF = {
  added: Plus,
  changed: RefreshCw,
  removed: Trash2,
  cleared: Trash2,
  undid: Undo2,
  navigated: ArrowUpRight,
  openedProduct: ArrowUpRight,
  searched: Search,
  language: Languages,
  command: Check,
};

/**
 * The mic. While listening it is lit, and two rings around it grow and fade with how loud the
 * voice is (`level`, 0–1), over a slow breath so it never looks frozen between words.
 */
function MicOrb({ listening, level, onPress, label }) {
  const breath = useSharedValue(0);
  const still = useReducedMotion();
  useEffect(() => {
    cancelAnimation(breath);
    breath.value =
      listening && !still
        ? withRepeat(withTiming(1, { duration: 1600, easing: Easing.inOut(Easing.sin) }), -1, true)
        : withTiming(0, { duration: 200 });
  }, [listening, still, breath]);
  const inner = useAnimatedStyle(() => ({
    opacity: listening ? 0.42 + level.value * 0.3 : 0,
    transform: [{ scale: 1.08 + breath.value * 0.06 + level.value * 0.42 }],
  }));
  const outer = useAnimatedStyle(() => ({
    opacity: listening ? 0.18 + level.value * 0.22 : 0,
    transform: [{ scale: 1.2 + breath.value * 0.1 + level.value * 0.85 }],
  }));
  const core = useAnimatedStyle(() => ({
    transform: [{ scale: 1 + level.value * 0.06 }],
  }));
  return (
    <Pressy
      onPress={onPress}
      haptics="tap"
      scale={0.94}
      style={styles.micWrap}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Animated.View pointerEvents="none" style={[styles.ring, outer]} />
      <Animated.View pointerEvents="none" style={[styles.ring, inner]} />
      <Animated.View style={[styles.mic, listening && styles.micOn, core]}>
        <Mic size={30} color={listening ? colors.ink : colors.inkOnDark} strokeWidth={2.2} />
      </Animated.View>
    </Pressy>
  );
}

const WAVE = 29;
/** A bell: taller bars in the middle of the wave, shorter at its ends. */
const BELL = Array.from({ length: WAVE }, (_, i) => {
  const x = (i - (WAVE - 1) / 2) / ((WAVE - 1) / 2);
  return 0.25 + 0.75 * Math.exp(-2.2 * x * x);
});

function WaveBar({ i, level, clock, listening }) {
  const style = useAnimatedStyle(() => {
    const wobble =
      0.55 + 0.45 * Math.sin(clock.value * Math.PI * 2 * (1 + (i % 3) * 0.35) + i * 1.7);
    const amount = listening ? 0.12 + level.value * 0.88 : 0.08;
    return { height: 4 + 34 * BELL[i] * amount * wobble };
  });
  return <Animated.View style={[styles.waveBar, listening && styles.waveBarOn, style]} />;
}

/** The voice, drawn: bars that rise with how loud it is, centred, calm when nobody speaks. */
function VoiceWave({ level, listening }) {
  const clock = useSharedValue(0);
  const still = useReducedMotion();
  useEffect(() => {
    if (still) return undefined;
    clock.value = withRepeat(withTiming(1, { duration: 2400, easing: Easing.linear }), -1, false);
    return () => cancelAnimation(clock);
  }, [still, clock]);
  return (
    <View style={styles.wave} pointerEvents="none">
      {BELL.map((_, i) => (
        <WaveBar key={i} i={i} level={level} clock={clock} listening={listening} />
      ))}
    </View>
  );
}

function EffectRow({ e, lang, onUndo }) {
  const Icon = ICON_OF[e.kind] || CircleHelp;
  const quiet = !ICON_OF[e.kind];
  return (
    <Animated.View
      entering={FadeInDown.duration(260).easing(EASE_OUT)}
      layout={GLIDE}
      style={[styles.row, e.undone && styles.rowUndone]}
    >
      <View style={[styles.rowIcon, quiet && styles.rowIconQuiet]}>
        <Icon size={15} color={quiet ? colors.ink3 : colors.leafDeep} strokeWidth={2.4} />
      </View>
      <Small style={[styles.rowText, e.undone && styles.struck]} numberOfLines={2}>
        {describeEffect(e, lang)}
      </Small>
      {e.undo && !e.undone ? (
        <Pressy
          onPress={() => onUndo(e)}
          style={styles.undo}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel={t('voiceUndoTap', lang)}
        >
          <Undo2 size={13} color={colors.leafDeep} strokeWidth={2.4} />
          <Small style={styles.undoText}>{t('voiceUndoTap', lang)}</Small>
        </Pressy>
      ) : null}
    </Animated.View>
  );
}

export function VoiceAssistant() {
  const open = useVoiceOpen();
  const signedIn = useSelector(selectIsSignedIn);
  if (!open || !signedIn) return null;
  return <Panel />;
}

function Panel() {
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardHeight();
  const dispatch = useDispatch();
  const router = useRouter();
  const lang = useSelector(selectLanguage);
  const household = useSelector(selectHousehold);
  const catalog = useGetCatalogQuery();
  const cartQ = useGetCartQuery();
  const ordersQ = useGetOrdersQuery();

  const products = catalog.data?.products;
  const index = useMemo(() => buildProductIndex(products || []), [products]);
  const byId = useMemo(() => new Map((products || []).map((p) => [p.id, p])), [products]);
  const hints = useMemo(
    () => (products || []).flatMap((p) => [p.name, ...(p.aliases || [])]).filter(Boolean),
    [products],
  );

  // The latest basket and orders, read by the session at the moment it acts.
  const cartRef = useRef(cartQ.data?.cart);
  const ordersRef = useRef(ordersQ.data?.orders);
  useEffect(() => {
    cartRef.current = cartQ.data?.cart;
    ordersRef.current = ordersQ.data?.orders;
  }, [cartQ.data, ordersQ.data]);

  const [heard, setHeard] = useState('');
  const [effects, setEffects] = useState([]);
  const [typed, setTyped] = useState('');
  const settle = useRef(/** @type {any} */ (null));
  const stopRef = useRef(() => {});

  const close = useCallback(() => {
    stopRef.current();
    closeVoice();
  }, []);

  /** The same quantity write the + and − buttons use (instant on screen, saved a moment later). */
  const setQty = useCallback(
    (product, qty) => {
      requestQuantity(product.id, qty, {
        send: async (q) => {
          const res = await /** @type {any} */ (dispatch)(
            api.endpoints.setCartItem.initiate({ productId: product.id, quantity: String(q) }),
          ).unwrap();
          track('cart_updated', {
            product_id: product.id,
            quantity: Number(q) || 0,
            cart_value: Number(res?.cart?.subtotalPaise) || 0,
            via: 'voice',
          });
          return Number(res?.cart?.items?.find((i) => i.productId === product.id)?.quantity || 0);
        },
        onError: (e) =>
          dispatch(showToast({ title: e?.message || 'Could not update basket', tone: 'error' })),
      });
    },
    [dispatch],
  );

  const exec = useMemo(
    () => ({
      getQty: (id) => {
        const mine = pendingQty(id);
        if (mine != null) return mine;
        return Number(cartRef.current?.items?.find((i) => i.productId === id)?.quantity || 0);
      },
      setQty,
      basket: () =>
        (cartRef.current?.items || [])
          .map((i) => ({
            product: byId.get(i.productId) || { id: i.productId, name: i.name },
            qty: exec.getQty(i.productId),
          }))
          .filter((l) => l.qty > 0),
      navigate: (screen) => router.push(/** @type {any} */ (SCREEN_ROUTES[screen] || '/(tabs)')),
      openProduct: (product) => router.push(/** @type {any} */ (`/product/${product.id}`)),
      search: (query) =>
        router.push(/** @type {any} */ ({ pathname: '/search', params: { q: query } })),
      setLanguage: (l) => dispatch(setLanguage(l)),
      repeatLast: () => {
        const last = (ordersRef.current || [])
          .filter((o) => o.status === 'DELIVERED' && (o.items || []).length)
          .sort((a, b) => (a.deliveryDate < b.deliveryDate ? 1 : -1))[0];
        if (!last) {
          dispatch(showToast({ title: t('voiceNoLastOrder', lang), tone: 'neutral' }));
          return false;
        }
        for (const it of last.items) {
          if (!it.productId || it.free) continue;
          setQty(byId.get(it.productId) || { id: it.productId }, Number(it.quantity));
        }
        track('repeat_basket_used', {
          from: 'voice',
          order_id: last.id,
          items_count: last.items.length,
        });
        return true;
      },
      checkout: () => {
        stopRef.current();
        closeVoice();
        router.push('/checkout');
      },
      track: () => {
        const live = pickLiveOrder(ordersRef.current);
        if (live) router.push(/** @type {any} */ (`/order/${live.id}`));
        else {
          dispatch(showToast({ title: t('voiceNoOrder', lang), tone: 'neutral' }));
          router.push('/(tabs)/orders');
        }
      },
      cancelOrder: () => {
        const next = (ordersRef.current || []).find(
          (o) => isLiveStatus(o.status) || o.status === 'PENDING_PAYMENT',
        );
        if (next) router.push(/** @type {any} */ (`/order/${next.id}`));
        else dispatch(showToast({ title: t('voiceNoOrder', lang), tone: 'neutral' }));
      },
      stop: () => {
        stopRef.current();
        setTimeout(closeVoice, 700);
      },
    }),
    [byId, dispatch, lang, router, setQty],
  );

  // Made again when the catalogue, the household or the screen's helpers change; what was said
  // before then can no longer be undone by voice, but its lines stay on screen.
  const sessionRef = useRef(/** @type {ReturnType<typeof createVoiceSession>|null} */ (null));
  useEffect(() => {
    sessionRef.current = createVoiceSession({ index, exec, household });
  }, [index, exec, household]);

  const show = useCallback(
    (snap) => {
      const before = effects.length;
      setEffects(snap.effects);
      if (snap.effects.length > before) haptic.select();
    },
    [effects.length],
  );

  /** Every partial or final sentence, from the mic or the keyboard. */
  const onHeard = useCallback(
    (text, final) => {
      setHeard(text);
      clearTimeout(settle.current);
      const session = sessionRef.current;
      if (!session) return;
      const snap = session.update(text, { final });
      show(snap);
      if (final) {
        const done = snap.effects.filter((e) =>
          ['added', 'changed', 'removed'].includes(e.kind),
        ).length;
        // voice_order_used (tracking brief): language, how many requests were heard, how many
        // basket lines changed. Never the words.
        track('voice_order_used', {
          language: lang,
          items_heard: snap.effects.length,
          items_added: done,
        });
        return;
      }
      settle.current = setTimeout(() => show(session.update(text, { settled: true })), SETTLE_MS);
    },
    [lang, show],
  );

  const level = useSharedValue(0);
  const onLevel = useCallback(
    (l) => {
      level.value = withTiming(l, { duration: 110 });
    },
    [level],
  );
  const { listening, error, start, stop } = useListener({ lang, words: hints, onHeard, onLevel });
  useEffect(() => {
    if (!listening) level.value = withTiming(0, { duration: 200 });
  }, [listening, level]);
  // Without a microphone (simulator, or permission refused) the panel opens ready to type.
  const [typing, setTyping] = useState(!canHear);
  const inputRef = useRef(/** @type {any} */ (null));
  // The keyboard lifts the panel with an eased glide rather than a jump.
  const lift = useSharedValue(0);
  useEffect(() => {
    const pad = Math.max(insets.bottom, 16);
    lift.value = withTiming(keyboard > 0 ? keyboard - pad + 10 : 0, {
      duration: 260,
      easing: EASE_OUT,
    });
  }, [keyboard, insets.bottom, lift]);
  const liftStyle = useAnimatedStyle(() => ({ transform: [{ translateY: -lift.value }] }));
  useEffect(() => {
    stopRef.current = stop;
  }, [stop]);

  // Start listening as soon as the panel opens (on a phone), stop when it closes.
  useEffect(() => {
    if (canHear) start();
    return () => {
      clearTimeout(settle.current);
      stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const undo = (e) => {
    const session = sessionRef.current;
    if (session?.undoEffect(e)) {
      haptic.tap();
      setEffects(session.snapshot().effects);
    }
  };

  const errorText =
    error === 'no-mic'
      ? t('voiceNoMic', lang)
      : error === 'not-allowed'
        ? t('voiceMicOff', lang)
        : error
          ? t('voiceCouldNot', lang)
          : null;
  const recent = effects.slice(-6);
  const examples = examplesOf(t('voiceHint', lang));
  const status = listening
    ? t('voiceListening', lang)
    : canHear
      ? t('voiceTapToTalk', lang)
      : t('voiceTypeInstead', lang);

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <Animated.View
        entering={FadeIn.duration(260)}
        exiting={FadeOut.duration(200)}
        style={styles.scrim}
      >
        {/* Tapping outside the panel closes it. A plain Pressable: no press-scale on the screen. */}
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={close}
          accessibilityRole="button"
          accessibilityLabel={t('voiceDone', lang)}
        />
      </Animated.View>
      <Animated.View
        entering={SlideInDown.duration(380).easing(EASE_OUT)}
        exiting={SlideOutDown.duration(240).easing(Easing.in(Easing.cubic))}
        layout={GLIDE}
        style={[styles.panel, { paddingBottom: Math.max(insets.bottom, 16) }, liftStyle]}
        accessibilityViewIsModal
      >
        <View style={styles.handle} />

        <View style={styles.head}>
          <View style={styles.badge}>
            <VoiceMark size={16} tone="dark" active={listening} />
          </View>
          <View style={{ flex: 1 }}>
            <Text variant="bodyMedium" style={styles.title}>
              {t('voiceTitle', lang)}
            </Text>
            <View style={styles.statusRow}>
              <View style={[styles.dot, listening && styles.dotOn]} />
              <Small style={[styles.status, listening && styles.statusOn]}>{status}</Small>
            </View>
          </View>
          <Pressy
            onPress={close}
            style={styles.close}
            haptics="select"
            accessibilityRole="button"
            accessibilityLabel={t('voiceDone', lang)}
            hitSlop={8}
          >
            <X size={18} color={colors.ink2} strokeWidth={2.4} />
          </Pressy>
        </View>

        {heard ? (
          <Animated.View entering={FadeIn.duration(200)} layout={GLIDE} style={styles.heardCard}>
            <Text variant="h3" style={styles.heard} numberOfLines={3}>
              {heard}
            </Text>
          </Animated.View>
        ) : (
          <Animated.View entering={FadeIn.duration(200)} layout={GLIDE}>
            <Small style={styles.tryLabel}>{t('voiceTry', lang)}</Small>
            <View style={styles.chips}>
              {examples.map((x) => (
                <Pressy
                  key={x}
                  haptics="select"
                  onPress={() => {
                    setTyping(true);
                    setTyped(x);
                    requestAnimationFrame(() => inputRef.current?.focus());
                  }}
                  style={styles.chip}
                  accessibilityRole="button"
                  accessibilityLabel={x}
                >
                  <Small style={styles.chipText}>{x}</Small>
                </Pressy>
              ))}
            </View>
          </Animated.View>
        )}

        {recent.length ? (
          <ScrollView style={styles.list} contentContainerStyle={{ gap: 8 }}>
            {recent.map((e) => (
              <EffectRow key={e.at} e={e} lang={lang} onUndo={undo} />
            ))}
          </ScrollView>
        ) : null}

        {errorText ? <Small style={styles.error}>{errorText}</Small> : null}

        {typing ? (
          <Animated.View entering={FadeIn.duration(200)} layout={GLIDE} style={styles.typeRow}>
            <TextInput
              ref={inputRef}
              value={typed}
              onChangeText={(v) => {
                setTyped(v);
                onHeard(v, false);
              }}
              onSubmitEditing={(e) => {
                // The native event carries the field's text as it is now; `typed` can lag a fast
                // typist by a keystroke or two.
                onHeard(e.nativeEvent.text ?? typed, true);
                setTyped('');
              }}
              placeholder={t('voiceTypeInstead', lang)}
              placeholderTextColor={colors.ink3}
              style={styles.input}
              returnKeyType="done"
              autoCorrect={false}
              accessibilityLabel={t('voiceTypeInstead', lang)}
            />
          </Animated.View>
        ) : (
          <VoiceWave level={level} listening={listening} />
        )}

        <View style={styles.controls}>
          <Pressy
            onPress={() => {
              const next = !typing;
              setTyping(next);
              if (next) requestAnimationFrame(() => inputRef.current?.focus());
            }}
            haptics="select"
            style={[styles.side, typing && styles.sideOn]}
            accessibilityRole="button"
            accessibilityLabel={t('voiceTypeInstead', lang)}
          >
            <KeyboardIcon size={20} color={typing ? colors.ink : colors.ink2} strokeWidth={2.2} />
          </Pressy>
          <MicOrb
            listening={listening}
            level={level}
            onPress={() => (listening ? stop() : start())}
            label={listening ? t('voiceDone', lang) : t('voiceTapToTalk', lang)}
          />
          <Pressy
            onPress={close}
            haptics="tap"
            style={styles.side}
            accessibilityRole="button"
            accessibilityLabel={t('voiceDone', lang)}
          >
            <Check size={20} color={colors.ink2} strokeWidth={2.4} />
          </Pressy>
        </View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  scrim: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(11,21,16,0.28)',
  },
  panel: {
    position: 'absolute',
    left: 8,
    right: 8,
    bottom: 0,
    backgroundColor: colors.canvas,
    borderTopLeftRadius: 32,
    borderTopRightRadius: 32,
    paddingHorizontal: 20,
    paddingTop: 10,
    gap: 14,
    shadowColor: '#0B1510',
    shadowOpacity: 0.18,
    shadowRadius: 28,
    shadowOffset: { width: 0, height: -8 },
    elevation: 16,
    maxHeight: '72%',
  },
  handle: {
    alignSelf: 'center',
    width: 40,
    height: 5,
    borderRadius: 3,
    backgroundColor: 'rgba(14,27,20,0.14)',
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  badge: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: colors.night,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { color: colors.ink, fontSize: 17 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.ink3 },
  dotOn: { backgroundColor: colors.leaf },
  status: { color: colors.ink3 },
  statusOn: { color: colors.leaf },
  close: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(14,27,20,0.06)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  heardCard: {
    backgroundColor: colors.white,
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderLeftWidth: 3,
    borderLeftColor: colors.sproutDeep,
  },
  heard: { color: colors.ink, lineHeight: 28 },
  tryLabel: {
    color: colors.ink3,
    letterSpacing: 1.2,
    textTransform: 'uppercase',
    fontSize: 11,
    marginBottom: 8,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: 'rgba(14,27,20,0.07)',
  },
  chipText: { color: colors.ink },
  list: { maxHeight: 240 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.white,
    borderRadius: 18,
    paddingLeft: 10,
    paddingRight: 8,
    paddingVertical: 8,
  },
  rowIcon: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: colors.leafSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowIconQuiet: { backgroundColor: 'rgba(14,27,20,0.05)' },
  rowUndone: { opacity: 0.5 },
  rowText: { flex: 1, color: colors.ink, fontSize: 15 },
  struck: { textDecorationLine: 'line-through' },
  undo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: colors.leafSoft,
  },
  undoText: { color: colors.leafDeep },
  error: { color: colors.tomato },
  typeRow: { flexDirection: 'row' },
  input: {
    flex: 1,
    height: 50,
    borderRadius: 25,
    paddingHorizontal: 18,
    backgroundColor: colors.white,
    color: colors.ink,
    fontSize: 16,
    borderWidth: 1,
    borderColor: 'rgba(14,27,20,0.08)',
  },
  wave: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  waveBar: { width: 4, borderRadius: 2, backgroundColor: 'rgba(14,27,20,0.16)' },
  waveBarOn: { backgroundColor: colors.leaf },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
  },
  side: {
    width: 50,
    height: 50,
    borderRadius: 25,
    backgroundColor: colors.white,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(14,27,20,0.07)',
  },
  sideOn: { backgroundColor: colors.sprout, borderColor: colors.sprout },
  micWrap: { width: 112, height: 112, alignItems: 'center', justifyContent: 'center' },
  ring: {
    position: 'absolute',
    width: 76,
    height: 76,
    borderRadius: 38,
    backgroundColor: colors.sprout,
  },
  mic: {
    width: 76,
    height: 76,
    borderRadius: 38,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.leafDeep,
    shadowColor: colors.leafDeep,
    shadowOpacity: 0.35,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
    elevation: 6,
  },
  micOn: { backgroundColor: colors.sprout, shadowColor: colors.sproutDeep },
});
