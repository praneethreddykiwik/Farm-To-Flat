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
import { ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, {
  FadeIn,
  FadeInDown,
  FadeOut,
  SlideInDown,
  SlideOutDown,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { Mic, Square, Undo2, X } from 'lucide-react-native';
import { useDispatch, useSelector } from 'react-redux';
import { useRouter } from 'expo-router';
import { Pressy, Small, Text } from '../ui';
import { colors, radius } from '../theme';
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
function Pulse({ on }) {
  const s = useSharedValue(1);
  useEffect(() => {
    s.value = on ? withRepeat(withTiming(1.35, { duration: 700 }), -1, true) : withTiming(1);
  }, [on, s]);
  const style = useAnimatedStyle(() => ({
    transform: [{ scale: s.value }],
    opacity: on ? 0.35 : 0,
  }));
  return <Animated.View pointerEvents="none" style={[styles.pulse, style]} />;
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

  const { listening, error, start, stop } = useListener({ lang, words: hints, onHeard });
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

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <Animated.View
        entering={FadeIn}
        exiting={FadeOut}
        style={styles.scrim}
        pointerEvents="none"
      />
      <Animated.View
        entering={SlideInDown.springify().damping(20)}
        exiting={SlideOutDown}
        style={[
          styles.panel,
          keyboard > 0
            ? { bottom: keyboard, paddingBottom: 16 }
            : { paddingBottom: Math.max(insets.bottom, 16) },
        ]}
        accessibilityViewIsModal
      >
        <View style={styles.head}>
          <Text variant="bodyMedium" style={{ flex: 1 }}>
            {t('voiceTitle', lang)}
          </Text>
          <Pressy
            onPress={close}
            accessibilityRole="button"
            accessibilityLabel={t('voiceDone', lang)}
            hitSlop={12}
          >
            <X size={22} color={colors.ink2} />
          </Pressy>
        </View>

        <Text variant="h3" style={styles.heard} numberOfLines={3}>
          {heard || (listening ? t('voiceListening', lang) : t('voiceTapToTalk', lang))}
        </Text>

        {recent.length ? (
          <ScrollView style={styles.list} contentContainerStyle={{ gap: 6 }}>
            {recent.map((e) => (
              <Animated.View
                key={e.at}
                entering={FadeInDown.duration(220)}
                style={[styles.row, e.undone && styles.rowUndone]}
              >
                <Small style={[styles.rowText, e.undone && styles.struck]} numberOfLines={2}>
                  {describeEffect(e, lang)}
                </Small>
                {e.undo && !e.undone ? (
                  <Pressy
                    onPress={() => undo(e)}
                    style={styles.undo}
                    accessibilityRole="button"
                    accessibilityLabel={t('voiceUndoTap', lang)}
                  >
                    <Undo2 size={14} color={colors.leafDeep} />
                    <Small style={{ color: colors.leafDeep }}>{t('voiceUndoTap', lang)}</Small>
                  </Pressy>
                ) : null}
              </Animated.View>
            ))}
          </ScrollView>
        ) : (
          <Small style={styles.hint}>{t('voiceHint', lang)}</Small>
        )}

        {errorText ? <Small style={styles.error}>{errorText}</Small> : null}

        <View style={styles.foot}>
          <TextInput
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
          <Pressy
            onPress={() => (listening ? stop() : start())}
            style={styles.micWrap}
            accessibilityRole="button"
            accessibilityLabel={listening ? t('voiceDone', lang) : t('voiceTapToTalk', lang)}
          >
            <Pulse on={listening} />
            <View style={[styles.mic, listening && styles.micOn]}>
              {listening ? (
                <Square size={20} color={colors.ink} fill={colors.ink} />
              ) : (
                <Mic size={24} color={colors.inkOnDark} />
              )}
            </View>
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
    backgroundColor: 'rgba(14,27,20,0.18)',
  },
  panel: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: colors.canvas,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: 20,
    paddingTop: 16,
    gap: 12,
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: -6 },
    elevation: 12,
    maxHeight: '62%',
  },
  head: { flexDirection: 'row', alignItems: 'center' },
  heard: { color: colors.ink, minHeight: 28 },
  hint: { color: colors.ink2, lineHeight: 20 },
  list: { maxHeight: 220 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.white,
    borderRadius: radius?.md ?? 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  rowUndone: { opacity: 0.55 },
  rowText: { flex: 1, color: colors.ink },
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
  error: { color: colors.tomato },
  foot: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  input: {
    flex: 1,
    height: 48,
    borderRadius: 24,
    paddingHorizontal: 16,
    backgroundColor: colors.white,
    color: colors.ink,
    fontSize: 15,
  },
  micWrap: { width: 64, height: 64, alignItems: 'center', justifyContent: 'center' },
  pulse: {
    position: 'absolute',
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: colors.sprout,
  },
  mic: {
    width: 60,
    height: 60,
    borderRadius: 30,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.leafDeep,
  },
  micOn: { backgroundColor: colors.sprout },
});
