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
import {
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import Svg, { Circle, Defs, Pattern, RadialGradient, Rect, Stop } from 'react-native-svg';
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
  Check,
  Keyboard as KeyboardIcon,
  Mic,
  Pencil,
  Search,
  ShoppingBag,
  User,
  Users,
  X,
} from 'lucide-react-native';
import { useDispatch, useSelector } from 'react-redux';
import { useRouter } from 'expo-router';
import { Pressy, ProductImage, Small, Stepper, Text } from '../ui';
import { colors } from '../theme';
import { api, useGetCartQuery, useGetCatalogQuery, useGetOrdersQuery } from '../api/api';
import { selectIsSignedIn } from '../features/auth/authSlice';
import { selectLanguage, setLanguage, showToast } from '../features/ui/uiSlice';
import { selectHousehold } from '../features/household/householdSlice';
import { pendingQty, requestQuantity } from '../lib/cartWrites';
import { haptic } from '../lib/haptics';
import { useKeyboardHeight } from '../hooks/useKeyboardHeight';
import { productLabel, t } from '../lib/i18n';
import { formatPaise } from '../lib/money';
import { kv } from '../lib/kv';
import { headcount } from '../lib/household';
import { useCartLine } from '../hooks/useCart';
import { track } from '../lib/tracking';
import { isLiveStatus, pickLiveOrder } from '../lib/liveOrder';
import { noteToShow } from '../lib/voice/note';
import { buildProductIndex } from '../lib/voice/products';
import { createVoiceSession } from '../lib/voice/session';
import { defaultQty, formatQty } from '../lib/voice/quantity';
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

/** Basket effects that put a product card on the panel. */
const CARD_KINDS = new Set(['added', 'changed', 'removed', 'unchanged', 'notInBasket', 'undid']);
/** Effects that are not about one product: shown as a single line under the caption. */
const NOTE_KINDS = new Set([
  'navigated',
  'openedProduct',
  'searched',
  'language',
  'command',
  'cleared',
  'nothingToUndo',
]);
const SINGLE = { adults: 1, children: 0 };
const SERVINGS_KEY = 'voice.servings';
/** The language the panel listens in: its own, apart from the app's. */
const VOICE_LANG_KEY = 'voice.lang';
const VOICE_LANGS = ['en', 'hi', 'te'];
const VOICE_LANG_SHORT = { en: 'EN', hi: 'हि', te: 'తె' };
const VOICE_LANG_NAMES = { en: 'English', hi: 'हिंदी', te: 'తెలుగు' };
/** What to say when the phone hears that language through Indian English (see listen.js). */
const FALLBACK_EXAMPLE = { te: 'rendu kilolu tomato', hi: 'do kilo tamatar' };
/** Caption lines shown at once; older lines scroll up out of view as more is said. */
const CAPTION_LINES = 3;
const CAPTION_LINE_H = 32;
const CAPTION_LINE_H_SMALL = 24;

/**
 * The mic. Night green with a lime mic at rest; lit lime while listening, with two rings around it
 * that grow and fade with how loud the voice is (`level`, 0–1), over a slow breath so it never
 * looks frozen between words.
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
    opacity: listening ? 0.45 + level.value * 0.3 : 0,
    transform: [{ scale: 1.1 + breath.value * 0.06 + level.value * 0.4 }],
  }));
  const outer = useAnimatedStyle(() => ({
    opacity: listening ? 0.2 + level.value * 0.22 : 0,
    transform: [{ scale: 1.22 + breath.value * 0.1 + level.value * 0.8 }],
  }));
  const core = useAnimatedStyle(() => ({ transform: [{ scale: 1 + level.value * 0.06 }] }));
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
        <Mic size={28} color={listening ? colors.night : colors.sprout} strokeWidth={2.2} />
      </Animated.View>
    </Pressy>
  );
}

/** Mint from the top left, butter from the right, and a faint field of dots: the home screen's light. */
function Glow() {
  return (
    <Svg style={StyleSheet.absoluteFill} pointerEvents="none">
      <Defs>
        <RadialGradient id="vMint" cx="18%" cy="10%" r="65%">
          <Stop offset="0%" stopColor={colors.mint} stopOpacity={0.95} />
          <Stop offset="100%" stopColor={colors.mint} stopOpacity={0} />
        </RadialGradient>
        <RadialGradient id="vButter" cx="92%" cy="32%" r="60%">
          <Stop offset="0%" stopColor={colors.butter} stopOpacity={1} />
          <Stop offset="100%" stopColor={colors.butter} stopOpacity={0} />
        </RadialGradient>
        <Pattern id="vDots" width={14} height={14} patternUnits="userSpaceOnUse">
          <Circle cx={7} cy={7} r={1.1} fill={colors.leafDeep} fillOpacity={0.1} />
        </Pattern>
      </Defs>
      <Rect width="100%" height="100%" fill={colors.canvas} />
      <Rect width="100%" height="100%" fill="url(#vMint)" />
      <Rect width="100%" height="100%" fill="url(#vButter)" />
      <Rect width="100%" height="42%" fill="url(#vDots)" />
    </Svg>
  );
}

/** Family or just me: how much "add tomato" brings when no amount is said. */
function ServingsSwitch({ value, onChange, lang }) {
  const opts = [
    { id: 'family', Icon: Users, label: t('voiceFamily', lang) },
    { id: 'single', Icon: User, label: t('voiceJustMe', lang) },
  ];
  return (
    <View style={styles.switch} accessibilityRole="radiogroup">
      {opts.map(({ id, Icon, label }) => {
        const on = value === id;
        return (
          <Pressy
            key={id}
            onPress={() => onChange(id)}
            haptics="none"
            style={[styles.switchOpt, on && styles.switchOn]}
            accessibilityRole="radio"
            accessibilityState={{ selected: on }}
            accessibilityLabel={label}
          >
            <Icon size={13} color={on ? colors.sprout : colors.ink2} strokeWidth={2.4} />
            <Small style={[styles.switchText, on && styles.switchTextOn]}>{label}</Small>
          </Pressy>
        );
      })}
    </View>
  );
}

/** One product voice touched: its photo, the line price, and the shop's own − amount + control. */
function ItemCard({ product, lang }) {
  const { quantity, setQuantity } = useCartLine(product);
  const label = productLabel(product, lang);
  const line = Math.round(Number(product.pricePaise || 0) * quantity);
  return (
    <Animated.View
      entering={FadeInDown.duration(260).easing(EASE_OUT)}
      layout={GLIDE}
      style={[styles.item, quantity <= 0 && styles.itemOff]}
    >
      <ProductImage
        uri={product.image}
        blurhash={product.blurhash}
        tint={product.tint}
        name={label}
        size={46}
        radius={14}
      />
      <View style={{ flex: 1 }}>
        <Text variant="bodyMedium" numberOfLines={1}>
          {label}
        </Text>
        <Small style={{ color: colors.ink2 }}>
          {quantity > 0 ? formatPaise(line) : t('voiceRemovedShort', lang)}
        </Small>
      </View>
      <Stepper
        value={quantity}
        increment={product.increment}
        unit={product.unit}
        max={product.dailyCap}
        onChange={(q) => setQuantity(q)}
        size="sm"
      />
    </Animated.View>
  );
}

/** A product we sell but did not harvest today. */
function SoldOutRow({ product, lang }) {
  const label = productLabel(product, lang);
  return (
    <Animated.View entering={FadeInDown.duration(260).easing(EASE_OUT)} style={styles.missRow}>
      <ProductImage
        uri={product.image}
        blurhash={product.blurhash}
        tint={product.tint}
        name={label}
        size={36}
        radius={11}
        style={{ opacity: 0.55 }}
      />
      <Text variant="bodyMedium" style={{ flex: 1, color: colors.ink2 }} numberOfLines={1}>
        {label}
      </Text>
      <View style={styles.missTag}>
        <Small style={styles.missTagText}>{t('voiceNotHarvested', lang)}</Small>
      </View>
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
  const { height: screenH } = useWindowDimensions();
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

  // Words that name a product, to show in green in the caption: what was understood.
  const productWords = useMemo(
    () => new Set(hints.flatMap((h) => String(h).toLowerCase().split(/\s+/)).filter(Boolean)),
    [hints],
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
  /** The words on screen when each note first showed, by the note's `at` (see `note` below). */
  const [noteWords] = useState(() => /** @type {Map<number, string>} */ (new Map()));
  const [typed, setTyped] = useState('');
  // The words on screen, being corrected by hand.
  const [editing, setEditing] = useState(false);
  const editingRef = useRef(false);
  const [draft, setDraft] = useState('');
  const captionRef = useRef(/** @type {any} */ (null));
  const [voiceLang, setVoiceLang] = useState(() => {
    try {
      const saved = kv.getString(VOICE_LANG_KEY);
      if (saved && VOICE_LANGS.includes(saved)) return saved;
    } catch {
      /* first time */
    }
    return VOICE_LANGS.includes(lang) ? lang : 'en';
  });
  const settle = useRef(/** @type {any} */ (null));
  const stopRef = useRef(() => {});

  // Close first, then stop the mic: the panel must go the moment ✕ is tapped, whatever the
  // recogniser is doing.
  const close = useCallback(() => {
    closeVoice();
    try {
      stopRef.current();
    } catch {
      /* the mic is already off */
    }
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
      setLanguage: (l) => {
        dispatch(setLanguage(l));
        if (VOICE_LANGS.includes(l)) setVoiceLang(l);
      },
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
  // Family or just me: what "add tomato" brings when no amount is said. Remembered on this phone.
  const [servings, setServings] = useState(() => {
    try {
      const saved = kv.getString(SERVINGS_KEY);
      if (saved === 'family' || saved === 'single') return saved;
    } catch {
      /* no saved choice */
    }
    return headcount(household) === 1 ? 'single' : 'family';
  });
  const servingsFor = useCallback(
    (which) => (which === 'single' ? SINGLE : headcount(household) > 1 ? household : null),
    [household],
  );
  const serveFor = useMemo(() => servingsFor(servings), [servingsFor, servings]);

  // One session for as long as the panel is open. It reads the catalogue, the screen's helpers and
  // family/just me as they are at the moment it acts: making a new session when one of them
  // changed (as this once did, on every family/just-me tap) made it do the sentence in hand again.
  const live = useRef({ index, exec, serveFor });
  useEffect(() => {
    live.current = { index, exec, serveFor };
  }, [index, exec, serveFor]);
  const sessionRef = useRef(/** @type {ReturnType<typeof createVoiceSession>|null} */ (null));
  useEffect(() => {
    // Here a word not in the shop is listed apart, not searched: searching would leave the panel.
    sessionRef.current = createVoiceSession({
      index: () => live.current.index,
      exec: () => live.current.exec,
      household: () => live.current.serveFor,
      searchUnknown: false,
    });
  }, []);
  /** The last thing heard in this run of the recogniser, to finish it when the run ends. */
  const lastHeard = useRef('');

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
      // While the words on screen are being corrected by hand, nothing heard replaces them.
      if (editingRef.current) return;
      setHeard(text);
      lastHeard.current = text;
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
  /**
   * One run of the recogniser ended (about a minute is its limit; the mic starts again by itself):
   * what it heard last is done. The next run's words are a new sentence even if they are the same.
   */
  const onEnd = useCallback(() => {
    clearTimeout(settle.current);
    const session = sessionRef.current;
    if (session && lastHeard.current) show(session.update(lastHeard.current, { final: true }));
    session?.commit({ fresh: true });
    lastHeard.current = '';
  }, [show]);
  const { listening, error, fallback, start, stop, cancel } = useListener({
    lang: voiceLang,
    words: hints,
    onHeard,
    onLevel,
    onEnd,
  });
  useEffect(() => {
    if (!listening) level.value = withTiming(0, { duration: 200 });
  }, [listening, level]);

  // A new voice language: finish what was heard, then listen again in the new one.
  const relisten = useRef(false);
  const changeVoiceLang = () => {
    haptic.select();
    const next = VOICE_LANGS[(VOICE_LANGS.indexOf(voiceLang) + 1) % VOICE_LANGS.length];
    if (listening) {
      onEnd();
      cancel();
      relisten.current = true;
    }
    setVoiceLang(next);
    try {
      kv.setString(VOICE_LANG_KEY, next);
    } catch {
      /* kept for this visit only */
    }
  };
  useEffect(() => {
    if (!relisten.current) return undefined;
    relisten.current = false;
    // `start` is this render's, so it listens in the new language.
    const id = setTimeout(() => start(), 300);
    return () => clearTimeout(id);
  }, [voiceLang, start]);

  /** Tap the words on screen to correct them by hand. The mic stops meanwhile. */
  const beginEdit = () => {
    if (!heard) return;
    haptic.select();
    clearTimeout(settle.current);
    cancel();
    lastHeard.current = '';
    editingRef.current = true;
    setDraft(heard);
    setEditing(true);
  };
  /** What the corrected words say replaces what the heard words did. */
  const applyEdit = () => {
    const text = draft.trim();
    editingRef.current = false;
    setEditing(false);
    clearTimeout(settle.current);
    const snap = sessionRef.current?.revise(text);
    if (snap) show(snap);
    setHeard(text);
    lastHeard.current = '';
    haptic.select();
  };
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
    stopRef.current = cancel;
  }, [cancel]);

  // Start listening as soon as the panel opens (on a phone), stop when it closes.
  useEffect(() => {
    if (canHear) start();
    return () => {
      clearTimeout(settle.current);
      cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const errorText =
    error === 'no-mic'
      ? t('voiceNoMic', lang)
      : error === 'not-allowed'
        ? t('voiceMicOff', lang)
        : error
          ? t('voiceCouldNot', lang)
          : null;
  // One card per product, in the order they were first spoken; sold-out and unknown apart.
  const cardProducts = [];
  const soldOut = [];
  const missing = [];
  const seen = new Set();
  for (const e of effects) {
    if (e.kind === 'soldOut' && e.product && !seen.has(`x${e.product.id}`)) {
      seen.add(`x${e.product.id}`);
      soldOut.push(byId.get(e.product.id) || e.product);
    } else if (CARD_KINDS.has(e.kind) && e.product && !seen.has(e.product.id)) {
      seen.add(e.product.id);
      cardProducts.push(byId.get(e.product.id) || e.product);
    } else if (e.kind === 'notUnderstood' && e.words?.length) {
      const w = e.words.join(' ');
      if (!seen.has(`w${w}`)) {
        seen.add(`w${w}`);
        missing.push(w);
      }
    }
  }
  // The note belongs to the sentence that did it (lib/voice/note.js).
  const lastNote = noteToShow(effects, heard, NOTE_KINDS, noteWords);
  const note = lastNote ? describeEffect(lastNote, lang) : '';
  const subtotal = Number(cartQ.data?.cart?.subtotalPaise || 0);
  const examples = examplesOf(t('voiceHint', lang));

  const changeServings = (next) => {
    if (next === servings) return;
    haptic.select();
    // What voice added at the old default follows the switch; an amount someone said stays.
    const from = servingsFor(servings);
    const to = servingsFor(next);
    for (const product of cardProducts) {
      const cur = exec.getQty(product.id);
      if (cur > 0 && Math.abs(cur - defaultQty(product, from)) < 1e-6)
        setQty(product, defaultQty(product, to));
    }
    setServings(next);
    try {
      kv.setString(SERVINGS_KEY, next);
    } catch {
      /* kept for this visit only */
    }
  };

  const searchFor = (w) => {
    close();
    router.push(/** @type {any} */ ({ pathname: '/search', params: { q: w } }));
  };

  const empty = !cardProducts.length && !soldOut.length && !missing.length;
  // The card never reaches past the status bar: room left above the keyboard (or the home bar),
  // less the close button and a margin. The list inside scrolls instead.
  const below = keyboard > 0 ? keyboard + 10 : Math.max(insets.bottom, 12);
  const cardMax = Math.max(320, screenH - insets.top - below - 70);

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <Animated.View
        entering={FadeIn.duration(260)}
        exiting={FadeOut.duration(200)}
        style={styles.scrim}
      >
        {/* Tapping outside the card closes it. A plain Pressable: no press-scale on the screen. */}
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
        style={[styles.wrap, { bottom: Math.max(insets.bottom, 12) }, liftStyle]}
        pointerEvents="box-none"
      >
        <Pressy
          onPress={close}
          haptics="select"
          style={styles.close}
          accessibilityRole="button"
          accessibilityLabel={t('voiceDone', lang)}
          hitSlop={8}
        >
          <X size={20} color={colors.inkOnDark} strokeWidth={2.4} />
        </Pressy>

        <Animated.View
          layout={GLIDE}
          style={[styles.card, { maxHeight: cardMax }]}
          accessibilityViewIsModal
        >
          <Glow />

          <View style={styles.top}>
            <VoiceMark size={18} tone="light" active={listening} />
            <Small style={[styles.status, listening && styles.statusOn]} numberOfLines={1}>
              {listening
                ? t('voiceListening', lang)
                : canHear
                  ? t('voiceTapToTalk', lang)
                  : t('voiceTypeInstead', lang)}
            </Small>
            <Pressy
              onPress={changeVoiceLang}
              haptics="select"
              style={styles.langChip}
              accessibilityRole="button"
              accessibilityLabel={`${t('voiceLangLabel', lang)}: ${VOICE_LANG_NAMES[voiceLang]}`}
              hitSlop={6}
            >
              <Small style={styles.langChipText}>{VOICE_LANG_SHORT[voiceLang]}</Small>
            </Pressy>
            <ServingsSwitch value={servings} onChange={changeServings} lang={lang} />
          </View>

          <Animated.View layout={GLIDE} style={styles.captionBox}>
            {editing ? (
              <View style={styles.editRow}>
                <TextInput
                  value={draft}
                  onChangeText={setDraft}
                  multiline
                  autoFocus
                  autoCorrect={false}
                  style={styles.editInput}
                  accessibilityLabel={t('voiceEdit', lang)}
                />
                <Pressy
                  onPress={applyEdit}
                  haptics="select"
                  style={styles.editDone}
                  accessibilityRole="button"
                  accessibilityLabel={t('voiceEditDone', lang)}
                  hitSlop={6}
                >
                  <Check size={20} color={colors.night} strokeWidth={2.6} />
                </Pressy>
              </View>
            ) : heard ? (
              <View>
                {/* The newest words stay in view; older lines move up and out as more is said. */}
                <ScrollView
                  ref={captionRef}
                  style={{
                    maxHeight:
                      (keyboard > 0 ? CAPTION_LINE_H_SMALL : CAPTION_LINE_H) *
                      (keyboard > 0 ? 2 : CAPTION_LINES),
                  }}
                  showsVerticalScrollIndicator={false}
                  onContentSizeChange={() => captionRef.current?.scrollToEnd({ animated: true })}
                >
                  <Text
                    variant="h2"
                    style={[styles.caption, keyboard > 0 && styles.captionSmall]}
                    onPress={beginEdit}
                    accessibilityRole="button"
                    accessibilityHint={t('voiceEdit', lang)}
                  >
                    “
                    {heard.split(/(\s+)/).map((w, i) => (
                      <Text
                        key={i}
                        variant="h2"
                        style={[
                          keyboard > 0 && styles.captionSmall,
                          productWords.has(w.toLowerCase()) && styles.captionHit,
                        ]}
                      >
                        {w}
                      </Text>
                    ))}
                    ”
                  </Text>
                </ScrollView>
                <Pressy
                  onPress={beginEdit}
                  haptics="select"
                  style={styles.editHint}
                  accessibilityRole="button"
                  accessibilityLabel={t('voiceEdit', lang)}
                  hitSlop={8}
                >
                  <Pencil size={12} color={colors.ink3} strokeWidth={2.4} />
                  <Small style={styles.editHintText}>{t('voiceEdit', lang)}</Small>
                </Pressy>
              </View>
            ) : (
              <>
                <Text variant="h2" style={styles.prompt}>
                  {cardProducts.length ? t('voiceKeepTalking', lang) : t('voiceTellMe', lang)}
                </Text>
                {keyboard === 0 ? (
                  <Small style={styles.langs}>English, हिंदी or తెలుగు</Small>
                ) : null}
              </>
            )}
            {note ? <Small style={styles.note}>{note}</Small> : null}
          </Animated.View>

          {/* Examples to tap; hidden while the keyboard is up (typing already). */}
          {empty && !heard && keyboard === 0 ? (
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
          ) : null}

          {!empty ? (
            <ScrollView
              style={styles.list}
              contentContainerStyle={{ gap: 8, paddingHorizontal: 14, paddingBottom: 4 }}
              keyboardShouldPersistTaps="handled"
            >
              {cardProducts.map((p) => (
                <ItemCard key={p.id} product={p} lang={lang} />
              ))}
              {soldOut.length || missing.length ? (
                <Animated.View layout={GLIDE} style={styles.missBox}>
                  <Small style={styles.missHead}>{t('voiceNotHere', lang)}</Small>
                  {soldOut.map((p) => (
                    <SoldOutRow key={p.id} product={p} lang={lang} />
                  ))}
                  {missing.map((w) => (
                    <View key={w} style={styles.missRow}>
                      <View style={styles.missIcon}>
                        <Search size={15} color={colors.ink3} strokeWidth={2.4} />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text variant="bodyMedium" style={{ color: colors.ink }} numberOfLines={1}>
                          “{w}”
                        </Text>
                        <Small style={{ color: colors.ink3 }}>{t('voiceNotInShop', lang)}</Small>
                      </View>
                      <Pressy
                        onPress={() => searchFor(w)}
                        haptics="select"
                        style={styles.missBtn}
                        accessibilityRole="button"
                        accessibilityLabel={t('voiceSearched', lang, { q: w })}
                      >
                        <Small style={styles.missBtnText}>{t('voiceSearch', lang)}</Small>
                      </Pressy>
                    </View>
                  ))}
                </Animated.View>
              ) : null}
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
                  // A typed line is a whole sentence: the next one starts afresh.
                  sessionRef.current?.commit();
                  lastHeard.current = '';
                  setTyped('');
                  // Cleared natively too: a fast typist's next keys can land before React's '' does.
                  inputRef.current?.clear();
                }}
                placeholder={t('voiceTypeInstead', lang)}
                placeholderTextColor={colors.ink3}
                style={styles.input}
                returnKeyType="send"
                // The keyboard stays after sending, ready for the next line.
                submitBehavior="submit"
                autoCorrect={false}
                accessibilityLabel={t('voiceTypeInstead', lang)}
              />
            </Animated.View>
          ) : null}

          <View style={styles.controls}>
            <View style={styles.control}>
              <Small style={styles.controlLabel}>{t('voiceType', lang)}</Small>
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
                <KeyboardIcon size={21} color={colors.ink} strokeWidth={2.2} />
              </Pressy>
            </View>
            <View style={styles.control}>
              <Small style={styles.controlLabel}>{t('voiceSpeak', lang)}</Small>
              <MicOrb
                listening={listening}
                level={level}
                onPress={() => (listening ? stop() : start())}
                label={listening ? t('voiceDone', lang) : t('voiceTapToTalk', lang)}
              />
            </View>
            <View style={styles.control}>
              <Small style={styles.controlLabel}>
                {subtotal > 0 ? formatPaise(subtotal) : t('voiceBasket', lang)}
              </Small>
              <Pressy
                onPress={() => {
                  close();
                  router.push('/cart');
                }}
                haptics="tap"
                style={[styles.side, styles.basket]}
                accessibilityRole="button"
                accessibilityLabel={t('voiceBasket', lang)}
              >
                <ShoppingBag size={21} color={colors.night} strokeWidth={2.2} />
              </Pressy>
            </View>
          </View>
          {keyboard === 0 ? (
            <Small style={styles.bestNote}>
              {fallback
                ? t('voiceListensInEnglish', lang, {
                    name: VOICE_LANG_NAMES[voiceLang],
                    example: FALLBACK_EXAMPLE[voiceLang] || '',
                  })
                : t('voiceBestEnglish', lang)}
            </Small>
          ) : null}
        </Animated.View>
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
    backgroundColor: 'rgba(11,21,16,0.42)',
  },
  wrap: { position: 'absolute', left: 10, right: 10, alignItems: 'stretch' },
  close: {
    alignSelf: 'center',
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(11,21,16,0.86)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  card: {
    borderRadius: 32,
    overflow: 'hidden',
    backgroundColor: colors.canvas,
    paddingTop: 16,
    gap: 12,
  },
  top: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 18 },
  status: { flex: 1, color: colors.ink3 },
  statusOn: { color: colors.leaf },
  switch: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.75)',
    borderWidth: 1,
    borderColor: 'rgba(14,27,20,0.06)',
  },
  switchOpt: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  switchOn: { backgroundColor: colors.night },
  switchText: { color: colors.ink2, fontSize: 12 },
  switchTextOn: { color: colors.inkOnDark },
  captionBox: { paddingHorizontal: 20, paddingTop: 4, gap: 4 },
  caption: { color: colors.ink, lineHeight: 32 },
  captionHit: { color: colors.leaf },
  editHint: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    alignSelf: 'flex-start',
    marginTop: 4,
    paddingVertical: 2,
  },
  editHintText: { color: colors.ink3, fontSize: 12 },
  editRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  editInput: {
    flex: 1,
    minHeight: 56,
    maxHeight: 120,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 10,
    backgroundColor: 'rgba(255,255,255,0.9)',
    borderWidth: 1,
    borderColor: 'rgba(14,27,20,0.10)',
    color: colors.ink,
    fontSize: 18,
    lineHeight: 24,
  },
  editDone: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.sprout,
    alignItems: 'center',
    justifyContent: 'center',
  },
  langChip: {
    minWidth: 34,
    height: 30,
    paddingHorizontal: 8,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.75)',
    borderWidth: 1,
    borderColor: 'rgba(14,27,20,0.08)',
  },
  langChipText: { color: colors.ink, fontSize: 12, fontWeight: '600' },
  bestNote: {
    color: colors.ink3,
    fontSize: 11,
    textAlign: 'center',
    paddingHorizontal: 18,
    marginTop: -10,
    marginBottom: 14,
  },
  captionSmall: { fontSize: 18, lineHeight: 24 },
  prompt: { color: colors.leafDeep, textAlign: 'center', marginTop: 6 },
  langs: { color: colors.ink2, textAlign: 'center' },
  note: { color: colors.leaf, marginTop: 2 },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.85)',
  },
  chipText: { color: colors.ink },
  list: { maxHeight: 300, flexGrow: 0, flexShrink: 1 },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: colors.white,
    borderRadius: 20,
    paddingLeft: 8,
    paddingRight: 8,
    paddingVertical: 8,
  },
  itemOff: { opacity: 0.6 },
  missBox: {
    marginTop: 4,
    borderRadius: 20,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
    backgroundColor: 'rgba(255,255,255,0.55)',
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: 'rgba(14,27,20,0.14)',
  },
  missHead: {
    color: colors.ink3,
    letterSpacing: 1.1,
    textTransform: 'uppercase',
    fontSize: 11,
  },
  missRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  missIcon: {
    width: 36,
    height: 36,
    borderRadius: 11,
    backgroundColor: 'rgba(14,27,20,0.05)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  missTag: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: colors.amberSoft,
  },
  missTagText: { color: colors.amber, fontSize: 11 },
  missBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: colors.leafSoft,
  },
  missBtnText: { color: colors.leafDeep },
  error: { color: colors.tomato, paddingHorizontal: 20 },
  typeRow: { flexDirection: 'row', paddingHorizontal: 14 },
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
  controls: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'center',
    gap: 22,
    paddingBottom: 18,
    paddingTop: 2,
  },
  control: { alignItems: 'center', gap: 6 },
  controlLabel: { color: colors.ink2 },
  side: {
    width: 54,
    height: 54,
    borderRadius: 27,
    backgroundColor: colors.white,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(14,27,20,0.07)',
    // Centred on the mic, which is taller, so the three labels sit on one line.
    marginVertical: 9,
  },
  sideOn: { backgroundColor: colors.mint, borderColor: colors.mint },
  basket: { backgroundColor: colors.sprout, borderColor: colors.sprout },
  micWrap: { width: 96, height: 72, alignItems: 'center', justifyContent: 'center' },
  ring: {
    position: 'absolute',
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: colors.sprout,
  },
  mic: {
    width: 68,
    height: 68,
    borderRadius: 34,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.night,
    shadowColor: colors.night,
    shadowOpacity: 0.3,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 6,
  },
  micOn: { backgroundColor: colors.sprout, shadowColor: colors.sproutDeep },
});
