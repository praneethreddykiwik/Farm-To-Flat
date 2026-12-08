import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useDispatch, useSelector } from 'react-redux';
import Animated, {
  FadeInDown,
  FadeOut,
  LinearTransition,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import {
  NotebookPen,
  Plus,
  ShoppingBasket,
  Ticket,
  Trash2,
  UsersRound,
  X,
} from 'lucide-react-native';
import {
  Ambient,
  Button,
  Display,
  EmptyState,
  Glass,
  Money,
  PopupSheet,
  Pressy,
  ProductImage,
  Skeleton,
  Small,
  Stepper,
  Text,
  VariableWeightNote,
} from '../src/ui';
import { BottomSheetModalProvider } from '@gorhom/bottom-sheet';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useCart, useCartLine } from '../src/hooks/useCart';
import { taxRowLabel } from '../src/lib/bill';
import {
  useGetCatalogQuery,
  useGetCouponsQuery,
  useRemoveCartItemMutation,
  useRemoveCouponMutation,
  useSetCartItemMutation,
} from '../src/api/api';
import { showToast, selectLanguage } from '../src/features/ui/uiSlice';
import { productLabel, t } from '../src/lib/i18n';
import { colors, fonts, motion, radius } from '../src/theme';
import { haptic } from '../src/lib/haptics';
import { unitSuffix } from '../src/lib/units';
import { couponState } from '../src/lib/coupon';
import { CookingGuide } from '../src/components/CookingGuide';
import { FamilyHint } from '../src/components/FamilyHint';
import { HouseholdSheet } from '../src/components/HouseholdSheet';
import { TomorrowBasketPrompt } from '../src/components/TomorrowBasket';
import { selectHousehold } from '../src/features/household/householdSlice';

/**
 * One basket row. Memoised on what it draws: the server sends a fresh object for every line with
 * every change, so without this a tap on one stepper redrew all fifty rows.
 */
const Line = React.memo(LineImpl, (a, b) => {
  if (a.catalogProduct !== b.catalogProduct) return false;
  const x = a.item;
  const y = b.item;
  return (
    x.id === y.id &&
    x.productId === y.productId &&
    x.name === y.name &&
    x.image === y.image &&
    x.unit === y.unit &&
    x.note === y.note &&
    x.variableWeight === y.variableWeight &&
    x.tint === y.tint &&
    x.blurhash === y.blurhash &&
    String(x.increment) === String(y.increment) &&
    String(x.unitPricePaise) === String(y.unitPricePaise) &&
    String(x.lineTotalPaise) === String(y.lineTotalPaise) &&
    String(x.quantity) === String(y.quantity)
  );
});

function LineImpl({ item, catalogProduct }) {
  const { quantity, setQuantity } = useCartLine({ id: item.productId, name: item.name });
  const lang = useSelector(selectLanguage);
  // The server's cart line carries only the English name — the three-language `names` map lives on
  // the catalog product. Look it up so the basket reads in the same language as the shelf the item
  // was picked from; falls back to what the line already says when the catalog has not loaded.
  const name = productLabel(catalogProduct || item, lang) || item.name;
  const [remove] = useRemoveCartItemMutation();
  const [setCartItem] = useSetCartItemMutation();
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState(item.note || '');
  const saveNote = () => {
    const v = note.trim();
    setCartItem({ productId: item.productId, quantity: String(quantity), note: v || null });
    setNoteOpen(false);
  };
  return (
    <Animated.View
      layout={LinearTransition.springify().damping(18)}
      exiting={FadeOut.duration(180)}
      style={styles.line}
    >
      <ProductImage
        uri={item.image}
        blurhash={item.blurhash}
        tint={item.tint}
        name={name}
        size={64}
        radius={radius.md}
        recyclingKey={item.productId}
      />
      <View style={{ flex: 1 }}>
        <Text variant="bodyMedium" numberOfLines={1}>
          {name}
        </Text>
        <Small muted>
          ₹{Math.round(Number(item.unitPricePaise) / 100)} {unitSuffix(item.unit)}
        </Small>
        {item.variableWeight ? <VariableWeightNote /> : null}
        {/* The stepper and the note button share a row: a basket of nine things used to need nine
            extra lines just to say "Add a note" under each. */}
        <View style={styles.controls}>
          <Stepper
            value={quantity}
            increment={item.increment}
            unit={item.unit}
            onChange={setQuantity}
            size="sm"
          />
          {!noteOpen && !item.note ? (
            <Pressy
              onPress={() => setNoteOpen(true)}
              haptics="soft"
              style={styles.noteIcon}
              accessibilityLabel={t('addNote', lang)}
            >
              <NotebookPen size={15} color={colors.leafDeep} />
            </Pressy>
          ) : null}
        </View>
        <FamilyHint
          product={catalogProduct}
          quantity={quantity}
          onTopUp={(q) => {
            haptic.success();
            setQuantity(q);
          }}
        />
        {noteOpen ? (
          <TextInput
            value={note}
            onChangeText={setNote}
            onBlur={saveNote}
            onSubmitEditing={saveNote}
            autoFocus
            placeholder={t('notePlaceholder', lang)}
            placeholderTextColor={colors.ink3}
            returnKeyType="done"
            style={styles.noteInput}
          />
        ) : item.note ? (
          <Pressy
            onPress={() => setNoteOpen(true)}
            haptics="soft"
            style={styles.noteBtn}
            accessibilityLabel={t('editNote', lang)}
          >
            <NotebookPen size={13} color={colors.leafDeep} />
            <Small color={colors.ink2} numberOfLines={1}>
              “{item.note}”
            </Small>
          </Pressy>
        ) : null}
      </View>
      <View
        style={{ alignItems: 'flex-end', justifyContent: 'space-between', alignSelf: 'stretch' }}
      >
        <Money paise={item.lineTotalPaise} variant="bodyMedium" />
        <Pressy
          onPress={() => remove(item.id)}
          haptics="select"
          accessibilityLabel={`${t('remove', lang)} ${name}`}
          style={styles.trash}
        >
          <Trash2 size={16} color={colors.ink3} />
        </Pressy>
      </View>
    </Animated.View>
  );
}

/** "2 adults, 1 child", in the shopper's language. English reads as lib/household's label does. */
function householdWords(h, lang) {
  const a = t(h.adults === 1 ? 'buyAdultOne' : 'buyAdultMany', lang, { n: h.adults });
  if (!h.children) return a;
  return `${a}, ${t(h.children === 1 ? 'buyChildOne' : 'buyChildMany', lang, { n: h.children })}`;
}

/**
 * Progress toward the ₹500 minimum first, then — once that's met — toward the next coupon the basket
 * doesn't yet qualify for (e.g. "Add ₹150 more to qualify for 15% off"). Tracks live as the total
 * grows, and at the top tier says plainly whether an offer is applied or merely available.
 */
function MinimumBar({ subtotal, minimum, nextCoupon, availableCoupon, appliedCoupon }) {
  const lang = useSelector(selectLanguage);
  const sub = Number(subtotal);
  const min = Number(minimum);
  const belowMin = sub < min;
  // The current goal: the ₹500 minimum, else the next locked coupon's threshold.
  const target = belowMin ? min : nextCoupon ? Number(nextCoupon.minOrderPaise) : min;
  const pct = target > 0 ? Math.min(1, sub / target) : 1;
  // Animate a numeric pixel width, not a percentage string: reanimated cannot animate a `%` width on
  // Android (the fill renders at 0 and the coloured bar is invisible), so we measure the track once
  // with onLayout and drive px instead. Mirrors NutritionBars.
  const [trackW, setTrackW] = useState(0);
  const w = useSharedValue(0);
  useEffect(() => {
    if (!trackW) return;
    w.value = withSpring(pct * trackW, motion.springSoft);
  }, [pct, trackW, w]);
  const style = useAnimatedStyle(() => ({ width: w.value }));

  // Progressive, tier-by-tier nudge:
  //  • below ₹500   → how much more to reach the minimum, and the first offer it qualifies for
  //  • past ₹500    → how much more to reach the NEXT offer (10% → 15% → 20% …)
  //  • top tier     → whether an offer is APPLIED, or merely available
  //
  // That last distinction is the point. Coupons are opt-in — qualifying for one changes nothing
  // until it is applied — so this line used to read "You've unlocked every offer 🎉" over a total
  // that still charged full price. Now it either names the applied coupon or says one is waiting.
  // NOTE: these nudges stay English on purpose. They interpolate the coupon's `discountText`,
  // which the server sends in English only, and a sentence that is half Telugu and half English
  // reads worse than one that commits. Translate these once coupons carry localised text.
  const rupeesTo = (n) => Math.ceil((n - sub) / 100);
  const built = Math.floor(sub / 100);
  let message;
  if (belowMin) {
    // A coupon whose threshold is at/below the ₹500 minimum is the first reward you get at ₹500.
    const firstReward = nextCoupon && Number(nextCoupon.minOrderPaise) <= min ? nextCoupon : null;
    message = firstReward
      ? t('firstRewardHint', lang, {
          built,
          more: rupeesTo(min),
          discount: firstReward.discountText,
          min: Math.round(min / 100),
        })
      : t('reachMinimum', lang, { built, more: rupeesTo(min), min: Math.round(min / 100) });
  } else if (nextCoupon) {
    message = t('addMoreForOffer', lang, {
      more: rupeesTo(Number(nextCoupon.minOrderPaise)),
      discount: nextCoupon.discountText,
    });
  } else if (appliedCoupon) {
    message = t('couponAppliedBanner', lang, { label: appliedCoupon.label || t('coupon', lang) });
  } else if (availableCoupon) {
    message = t('qualifyForOffer', lang, { discount: availableCoupon.discountText });
  } else {
    message = t('overMinimum', lang);
  }
  const fillColor = belowMin ? colors.amber : colors.leaf;

  return (
    <View style={{ marginTop: 14 }}>
      <View style={styles.track} onLayout={(e) => setTrackW(e.nativeEvent.layout.width)}>
        <Animated.View style={[styles.fill, { backgroundColor: fillColor }, style]} />
      </View>
      <Small muted style={{ marginTop: 6 }}>
        {message}
      </Small>
    </View>
  );
}

export default function Cart() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const dispatch = useDispatch();
  const { cart, isLoading } = useCart();
  const [removeCoupon] = useRemoveCouponMutation();
  // What the code on the basket is really doing: taking money off, giving a free item, or refused
  // with a reason (lib/coupon.js). A code being on the basket is not the same as it being applied.
  const couponNow = useMemo(() => couponState(cart), [cart]);
  // Waited for, and a failure said out loud: the tap used to fire and forget, so a removal that did
  // not go through left the code sitting there with nothing to explain why.
  const takeOffCoupon = async () => {
    try {
      await removeCoupon().unwrap();
    } catch (e) {
      haptic.error();
      dispatch(
        showToast({ title: t('couponRemoveFailed', lang), message: e?.message, tone: 'error' }),
      );
    }
  };
  // The next coupon the basket hasn't unlocked yet — drives the progressive "spend ₹X more" nudge.
  const { data: couponData } = useGetCouponsQuery(Number(cart?.subtotalPaise || 0), {
    skip: !cart,
  });
  const nextCoupon = useMemo(() => {
    const locked = (couponData?.coupons || []).filter((c) => !c.meetsMinimum);
    return locked.sort((a, b) => Number(a.minOrderPaise) - Number(b.minOrderPaise))[0] || null;
  }, [couponData]);
  // The best offer the basket already qualifies for. Qualifying is not applying — see MinimumBar.
  const availableCoupon = useMemo(() => {
    const eligible = (couponData?.coupons || []).filter((c) => c.meetsMinimum);
    return eligible.sort((a, b) => Number(b.minOrderPaise) - Number(a.minOrderPaise))[0] || null;
  }, [couponData]);
  const items = cart?.items || [];
  // iPhone presents this route as a native form sheet. Android has it drawn — see PopupSheet.
  const drawnSheet = Platform.OS === 'android';
  const lang = useSelector(selectLanguage);
  // productId → catalog product, so each basket line can be named in the shopper's language. The
  // catalog is already cached from the shelf they picked from, so this costs nothing.
  const { data: catalog } = useGetCatalogQuery();
  const byId = useMemo(() => new Map((catalog?.products || []).map((p) => [p.id, p])), [catalog]);

  const navigating = useRef(false);
  const scroller = useRef(/** @type {any} */ (null));
  const guideY = useRef(0);
  const householdSheet = useRef(/** @type {any} */ (null));
  const household = useSelector(selectHousehold);
  // On Android the sheet is drawn by PopupSheet, which takes itself off screen before the route
  // goes; closing asks it to, rather than cutting straight to the dismissal.
  const sheet = useRef(/** @type {{ close: () => void } | null} */ (null));
  // The basket is a native form sheet pushed from the tab bar; dismiss() is the reliable way out.
  const close = () => {
    if (router.canDismiss()) router.dismiss();
    else if (router.canGoBack()) router.back();
    else router.replace('/(tabs)');
  };
  const browse = () => {
    // On Android the drawn sheet slides away first and then closes the route itself.
    if (Platform.OS === 'android' && sheet.current) sheet.current.close();
    else close();
    setTimeout(() => router.navigate('/(tabs)'), Platform.OS === 'android' ? 220 : 50);
  };
  const checkout = () => {
    if (navigating.current) return;
    if (!cart?.meetsMinimum) {
      haptic.warning();
      const minR = Math.round(Number(cart?.minOrderValuePaise || 0) / 100);
      dispatch(
        showToast({
          title: minR
            ? t('buyMinBasketIs', lang, { amount: minR })
            : t('buyMinBasketNotReached', lang),
          message: t('buyAddLittleMore', lang),
          tone: 'neutral',
        }),
      );
      return;
    }
    // Replace the sheet with the checkout screen so the native form sheet dismisses cleanly.
    navigating.current = true;
    router.replace('/checkout');
  };

  const header = (
    <View style={[styles.header, { paddingTop: drawnSheet ? 12 : 18 }]}>
      <View style={{ flex: 1 }}>
        <Display>{t('yourBasket', lang)}</Display>
        <Small muted style={{ marginTop: 2 }}>
          {items.length
            ? `${items.length} ${items.length === 1 ? t('item', lang) : t('items', lang)} · ${t('pricesLock', lang)}`
            : t('nothingYet', lang)}
        </Small>
      </View>
      <Pressy
        onPress={drawnSheet ? () => sheet.current?.close() : close}
        haptics="select"
        accessibilityLabel={t('close', lang)}
      >
        <Glass radius={radius.pill} innerStyle={styles.close}>
          <X size={20} color={colors.ink} />
        </Glass>
      </Pressy>
    </View>
  );

  const body = (
    <>
      {isLoading && !cart ? (
        <View style={{ paddingHorizontal: 20, gap: 12 }}>
          <Skeleton height={88} />
          <Skeleton height={88} />
        </View>
      ) : items.length === 0 ? (
        <EmptyState
          icon={<ShoppingBasket size={30} color={colors.ink2} />}
          title={t('emptyBasket', lang)}
          message={t('emptyBasketSub', lang)}
          action={{ title: t('browse', lang), onPress: browse }}
        />
      ) : (
        <>
          <ScrollView
            ref={scroller}
            contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 220 }}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
          >
            <Animated.View entering={FadeInDown.duration(360).springify().damping(18)}>
              {/* A long basket is a tall surface: a live blur behind fifty rows is what made it
                  stutter, so beyond a screenful it is a plain frosted fill. */}
              <Glass
                radius={radius.lg}
                blur={items.length <= 8}
                innerStyle={{ paddingHorizontal: 14 }}
              >
                {items.map((it) => (
                  <Line key={it.id} item={it} catalogProduct={byId.get(it.productId)} />
                ))}
              </Glass>
            </Animated.View>

            {/* Getting back to the catalog meant closing the basket by hand and finding your
                    place again. Same destination as the empty state's Browse, one tap from here. */}
            <Animated.View
              entering={FadeInDown.delay(60).duration(360).springify().damping(18)}
              style={{ marginTop: 12 }}
            >
              <Pressy
                onPress={browse}
                haptics="soft"
                scale={0.985}
                accessibilityLabel={t('addMoreItems', lang)}
              >
                <Glass radius={radius.lg} innerStyle={styles.addMore}>
                  <Plus size={17} color={colors.leafDeep} />
                  <Text variant="bodyMedium" color={colors.leafDeep}>
                    {t('addMoreItems', lang)}
                  </Text>
                </Glass>
              </Pressy>
            </Animated.View>

            {/* Who the basket is for. Tapping it changes the numbers; with none entered it asks. */}
            <Pressy
              onPress={() => householdSheet.current?.present()}
              haptics="select"
              scale={0.985}
              style={styles.family}
              accessibilityLabel={t('buyWhoEatsA11y', lang)}
            >
              <UsersRound size={15} color={colors.leafDeep} strokeWidth={2.2} />
              <Small color={colors.leafDeep} style={{ flex: 1 }} numberOfLines={1}>
                {household
                  ? t('buyShoppingFor', lang, { who: householdWords(household, lang) })
                  : t('buyTellWhoEats', lang)}
              </Small>
              <Small color={colors.leafDeep} style={{ textDecorationLine: 'underline' }}>
                {household ? t('change', lang) : t('buyAdd', lang)}
              </Small>
            </Pressy>

            <View
              style={{ marginTop: 14 }}
              onLayout={(e) => {
                guideY.current = e.nativeEvent.layout.y;
              }}
            >
              <CookingGuide
                products={catalog?.products || []}
                basket={items}
                onReveal={() =>
                  scroller.current?.scrollTo({ y: Math.max(0, guideY.current - 8), animated: true })
                }
              />
            </View>

            <Animated.View
              entering={FadeInDown.delay(80).duration(360).springify().damping(18)}
              style={{ marginTop: 14 }}
            >
              <Pressy
                onPress={() => (cart.coupon ? takeOffCoupon() : router.push('/coupon'))}
                haptics="soft"
                scale={0.985}
              >
                <Glass radius={radius.lg} innerStyle={styles.coupon}>
                  <View
                    style={[
                      styles.couponIcon,
                      { backgroundColor: couponNow.applied ? colors.leafSoft : colors.butter },
                    ]}
                  >
                    <Ticket size={18} color={couponNow.applied ? colors.leafDeep : '#7A5A00'} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text variant="bodyMedium">
                      {cart.coupon ? cart.coupon.code : t('addCoupon', lang)}
                    </Text>
                    {/* A code checkout would refuse stays on the basket so it can be taken off,
                        but takes nothing off the bill. Say why, in the server's own words — it
                        used to sit here beside "₹0" with no reason at all. */}
                    {couponNow.error != null ? (
                      <Small color={colors.tomato}>
                        {couponNow.error || t('couponNotApplied', lang)}
                      </Small>
                    ) : null}
                    {/* A free-item code takes no money off either: its gift is the whole point. */}
                    {couponNow.freeItem ? (
                      <Small color={colors.leafDeep}>
                        {t('freeItemLine', lang, {
                          name: productLabel(
                            byId.get(couponNow.freeItem.productId) || couponNow.freeItem,
                            lang,
                          ),
                        })}
                      </Small>
                    ) : null}
                    <Small muted>
                      {cart.coupon
                        ? [cart.coupon.label, t('tapToRemove', lang)].filter(Boolean).join(' · ')
                        : t('couponSource', lang)}
                    </Small>
                  </View>
                  {couponNow.applied && couponNow.discountPaise > 0 ? (
                    <Money
                      paise={-couponNow.discountPaise}
                      variant="bodyMedium"
                      color={colors.leafDeep}
                    />
                  ) : null}
                </Glass>
              </Pressy>
            </Animated.View>

            <Animated.View
              entering={FadeInDown.delay(140).duration(360).springify().damping(18)}
              style={{ marginTop: 14 }}
            >
              <Glass radius={radius.lg} innerStyle={{ padding: 16 }}>
                <Row label={t('subtotal', lang)} paise={cart.subtotalPaise} />
                {Number(cart.couponDiscountPaise) > 0 ? (
                  <Row
                    label={!cart.coupon && cart.offer ? t('launchOffer', lang) : t('coupon', lang)}
                    paise={-Number(cart.couponDiscountPaise)}
                    color={colors.leafDeep}
                  />
                ) : null}
                {/* Delivery keeps its own row so ₹0 can still read as FREE — the charge
                        lines from the API omit anything that costs nothing. */}
                <Row label={t('delivery', lang)} paise={cart.deliveryChargePaise} free />
                {(cart.chargeLines || [])
                  .filter((l) => l.id !== 'delivery')
                  .map((l) => (
                    <Row key={l.id} label={l.label} paise={l.amountPaise} />
                  ))}
                {Number(cart.taxPaise) > 0 ? (
                  <Row label={taxRowLabel(cart.taxLabel, cart.taxRates)} paise={cart.taxPaise} />
                ) : null}
                <MinimumBar
                  subtotal={cart.subtotalPaise}
                  minimum={cart.minOrderValuePaise}
                  nextCoupon={nextCoupon}
                  availableCoupon={availableCoupon}
                  appliedCoupon={couponNow.applied ? cart.coupon : null}
                />
              </Glass>
            </Animated.View>
          </ScrollView>

          <View
            pointerEvents="box-none"
            style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 14) }]}
          >
            <Glass tone="dark" radius={radius.xl} liquid innerStyle={styles.footerInner}>
              <View style={{ flex: 1 }}>
                <Small color="rgba(243,245,239,0.65)">{t('total', lang)}</Small>
                <Money paise={cart.totalPaise} animated color={colors.inkOnDark} variant="h2" />
                {/* Said here, beside the button, so a tap on Checkout is never a surprise. */}
                {!cart.meetsMinimum ? (
                  <Small color={colors.sprout} style={{ marginTop: 2 }} numberOfLines={1}>
                    {t('moreToCheckOut', lang, {
                      more: Math.ceil(
                        (Number(cart.minOrderValuePaise) - Number(cart.subtotalPaise)) / 100,
                      ),
                    })}
                  </Small>
                ) : null}
              </View>
              <Button
                title={t('checkout', lang)}
                variant="accent"
                size="md"
                full={false}
                onPress={checkout}
              />
            </Glass>
          </View>
        </>
      )}
    </>
  );

  // A native form sheet is its own UIViewController: it needs its own gesture root AND portal host,
  // otherwise sheets presented from inside it (the coupon sheet) never appear.
  return (
    <GestureHandlerRootView style={drawnSheet ? styles.clear : styles.root}>
      <BottomSheetModalProvider>
        {drawnSheet ? (
          <PopupSheet
            ref={sheet}
            onClose={close}
            background={<Ambient intensity={0.7} />}
            header={header}
          >
            {body}
          </PopupSheet>
        ) : (
          <View style={[styles.root, styles.sheetRoot]}>
            <Ambient intensity={0.7} />
            {header}
            {body}
          </View>
        )}
        <HouseholdSheet ref={householdSheet} />
        {/* Row 9: "same as last Monday / your last order / choose my own" on an empty basket. */}
        <TomorrowBasketPrompt />
      </BottomSheetModalProvider>
    </GestureHandlerRootView>
  );
}

/** @param {any} props */
function Row({ label, paise, color = undefined, free = false }) {
  const lang = useSelector(selectLanguage);
  return (
    <View style={styles.row}>
      <Small muted>{label}</Small>
      {free && Number(paise) === 0 ? (
        <Text variant="smallMedium" color={colors.leafDeep}>
          {t('free', lang)}
        </Text>
      ) : (
        <Money paise={paise} variant="bodyMedium" color={color} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  clear: { flex: 1, backgroundColor: 'transparent' },
  sheetRoot: { borderTopLeftRadius: 32, borderTopRightRadius: 32, overflow: 'hidden' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingBottom: 16,
    gap: 12,
  },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  line: {
    flexDirection: 'row',
    gap: 12,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.hairline,
  },
  trash: { padding: 6, marginRight: -6, marginBottom: -4 },
  controls: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 8 },
  noteIcon: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(191,233,208,0.55)',
  },
  noteBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 8, maxWidth: 180 },
  noteInput: {
    marginTop: 8,
    fontFamily: fonts.body,
    fontSize: 13,
    color: colors.ink,
    backgroundColor: 'rgba(255,255,255,0.7)',
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.hairline,
    paddingHorizontal: 10,
    paddingVertical: 7,
    minWidth: 200,
  },
  addMore: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 14,
  },
  family: {
    marginTop: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(191,233,208,0.45)',
  },
  coupon: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
  couponIcon: {
    width: 40,
    height: 40,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 5,
  },
  track: { height: 6, borderRadius: 3, backgroundColor: 'rgba(14,27,20,0.08)', overflow: 'hidden' },
  fill: { height: '100%', borderRadius: 3 },
  footer: { position: 'absolute', left: 16, right: 16, bottom: 0 },
  footerInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 18,
    paddingVertical: 14,
  },
});
