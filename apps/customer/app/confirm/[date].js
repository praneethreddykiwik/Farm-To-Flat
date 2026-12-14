import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useDispatch, useSelector } from 'react-redux';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { ArrowLeft, CalendarCheck, MapPin, Sunrise } from 'lucide-react-native';
import { Ambient, Button, Display, Glass, Label, Money, Pressy, Small, Text } from '../../src/ui';
import { MealCard } from '../../src/components/MealCard';
import { PlanShoppingList } from '../../src/components/PlanShoppingList';
import { PaymentSimulator } from '../../src/components/PaymentSimulator';
import {
  useGetAddressesQuery,
  useGetCartQuery,
  useGetCatalogQuery,
  useGetWalletQuery,
  useGetWindowsQuery,
  usePlaceOrderMutation,
  useQuoteItemsQuery,
  useSetCartItemMutation,
  useVerifyPaymentMutation,
  useReleasePaymentMutation,
} from '../../src/api/api';
import { dayOrdered, daySkipped, selectScheduled } from '../../src/features/plan/planSlice';
import { selectCustomer } from '../../src/features/auth/authSlice';
import { selectLanguage, showToast } from '../../src/features/ui/uiSlice';
import { t } from '../../src/lib/i18n';
import { mayAct } from '../../src/lib/orderIsland';
import { askForIsland, claimIslandLink, orderIsland } from '../../src/lib/orderIslandNative';
import { orderForMeals, quoteLines } from '../../src/lib/planOrder';
import { selectAiVisible } from '../../src/features/role/roleSlice';
import { formatPaise } from '../../src/lib/money';
import {
  formatDateShort,
  relativeDayLabel,
  todayISO,
  windowHours,
  windowLabel,
} from '../../src/lib/dates';
import { idempotencyKey } from '../../src/lib/ids';
import { classifyGatewayError, openRazorpay, paymentPathFor } from '../../src/lib/razorpay';
import { outcomeAfterSheetError } from '../../src/lib/paymentRelease';
import { haptic } from '../../src/lib/haptics';
import { track } from '../../src/lib/tracking';
import { notifyLocal } from '../../src/lib/notifications';
import { apiMessage, orderNotPlacedCopy, verifyOutcome } from '../../src/lib/paymentOutcome';
import { colors, radius } from '../../src/theme';

/**
 * "Confirm tomorrow's order". Reached from the evening reminder or the in-app banner.
 * One tap fills the basket from the plan, picks the delivery window for that date and places the
 * order, so the customer never has to rebuild the basket by hand.
 */
export default function ConfirmDay() {
  const { date, do: doParam, k: linkToken } = useLocalSearchParams();
  const dateISO = String(date);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const dispatch = useDispatch();
  const customer = useSelector(selectCustomer);
  const lang = useSelector(selectLanguage);
  const canShowIsland = useSelector(selectAiVisible) && orderIsland.supported();
  const scheduled = useSelector(selectScheduled);
  const catalog = useGetCatalogQuery();
  const addresses = useGetAddressesQuery();
  const wallet = useGetWalletQuery();
  const cart = useGetCartQuery();
  const [setCartItem] = useSetCartItemMutation();
  const [placeOrder] = usePlaceOrderMutation();
  const [verifyPayment] = useVerifyPaymentMutation();
  const [releasePayment] = useReleasePaymentMutation();
  const [busy, setBusy] = useState(false);
  const [intent, setIntent] = useState(null);
  const idem = useRef(idempotencyKey());
  const simSheet = useRef(null);

  const productsById = useMemo(
    () => Object.fromEntries((catalog.data?.products || []).map((p) => [p.id, p])),
    [catalog.data],
  );
  const plan = scheduled.find((p) => p.days.some((d) => d.date === dateISO));
  const day = plan?.days.find((d) => d.date === dateISO);
  const meals = day?.meals;
  const alreadyOrdered = !!plan?.ordered?.includes(dateISO);
  const skipped = !!plan?.skipped?.includes(dateISO);

  const { shopping, lines } = useMemo(
    () => orderForMeals(meals, productsById, plan?.household),
    [meals, productsById, plan?.household],
  );
  const subtotal = lines.reduce((s, l) => s + l.paise, 0);

  // The real bill, fees and tax included. Until it answers (or if it cannot), the items alone are
  // shown as a figure — but there is nothing to pay yet (see `quoteFailed` below).
  const quoteArgs = useMemo(() => quoteLines(lines), [lines]);
  const quoteQuery = useQuoteItemsQuery(quoteArgs, { skip: quoteArgs.length === 0 });
  const quote = quoteQuery.currentData?.quote || null;
  const total = quote ? Number(quote.totalPaise) : subtotal;
  // No bill yet (still loading) or none at all (it failed). The items-only figure is not what the
  // order costs, and without the quote the server cannot be told which total the customer saw — so
  // there is nothing to pay until it is in. The button waits, or offers to try again.
  const quoteFailed = !quote && quoteQuery.isError;

  const address =
    (addresses.data?.addresses || []).find((a) => a.isDefault) ||
    (addresses.data?.addresses || [])[0];
  const windows = useGetWindowsQuery(
    { addressId: address?.id },
    { skip: !address, refetchOnMountOrArgChange: true, refetchOnFocus: true },
  );
  // Prefer a window on the planned day; if the community does not deliver that day (or it is full),
  // fall back to the nearest open window and say so rather than dead-ending the customer.
  const slot = useMemo(() => {
    const open = (windows.data?.windows || []).filter((w) => w.isOpen);
    return open.find((w) => w.date === dateISO) || open.find((w) => w.date >= dateISO) || open[0];
  }, [windows.data, dateISO]);
  const slotIsOnDay = slot?.date === dateISO;
  const balance = Number(wallet.data?.balancePaise || 0);
  const walletApplied = Math.min(balance, total);
  const gateway = Math.max(0, total - walletApplied);
  // Nothing to confirm: no plan covers this date, or the plan's day has no produce in it. Decided
  // only once the catalogue is in — before that every line is "unknown product" and the day would
  // flash as empty.
  // A reminder can be opened days late. A day that has gone cannot be harvested for; offering the
  // "nearest window" instead would quietly turn last week's plan into an order for this week.
  const past = dateISO < todayISO();
  const empty = past || (!!catalog.data && (!plan || lines.length === 0));
  const dayWord = relativeDayLabel(dateISO);
  const isNear = dayWord === 'Today' || dayWord === 'Tomorrow';
  // The server refuses an order under the minimum. Say so here, with the gap, rather than let the
  // customer press Confirm and learn it from an error.
  const minOrder = Number(cart.data?.cart?.minOrderValuePaise || 0);
  const belowMin = !empty && minOrder > 0 && subtotal > 0 && subtotal < minOrder;
  const rupees = (paise) => Math.round(paise / 100).toLocaleString('en-IN');

  /**
   * "Skip this day": order nothing for it, and stop asking. Skipping is exactly as easy as
   * confirming — one tap, from here or straight from the reminder's own button — because a plan the
   * customer cannot step out of for a day is a subscription trap, not a convenience.
   */
  const skip = () => {
    if (!plan) return;
    haptic.soft();
    dispatch(daySkipped({ id: plan.id, date: dateISO }));
    dispatch(
      showToast({
        title: t('buySkippedDay', lang, { date: formatDateShort(dateISO) }),
        message: t('buySkippedBody', lang),
        tone: 'neutral',
      }),
    );
    if (router.canGoBack()) router.back();
    else router.replace('/calendar');
  };

  // Arrived from the reminder's "Skip this day" button: do it, once. ("Confirm & pay" needs no
  // special handling — it lands here with the amount in view and one button to press. The order is
  // never placed from the notification itself.)
  const acted = useRef(false);
  useEffect(() => {
    if (acted.current || doParam !== 'skip' || !plan) return;
    acted.current = true;
    skip();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doParam, plan]);

  // Arrived from the Dynamic Island's "Pay ₹620" or "Cash on delivery". The customer has already
  // answered twice (Confirm order, then how to pay) with the amount in front of them, so the order
  // goes straight through, but only for a link from our own card, and only if the total is still
  // the one it showed. Otherwise this is the ordinary screen, with the reason in a message.
  const actedOn = useRef(null);
  const quoteSettled = !!quote || quoteQuery.isError;
  useEffect(() => {
    if (doParam !== 'pay' && doParam !== 'cod') return;
    if (!linkToken || actedOn.current === linkToken || busy) return;
    if (!plan || !lines.length || !address || !windows.data || !wallet.data || !quoteSettled)
      return;
    actedOn.current = linkToken;
    const card = claimIslandLink({ date: dateISO, token: String(linkToken) });
    if (!card) return;
    const verdict = mayAct({
      action: doParam,
      card,
      quote,
      slotOnDay: slotIsOnDay && !past,
      ordered: alreadyOrdered,
      lang,
    });
    if (verdict.go) confirm({ cash: doParam === 'cod' });
    else dispatch(showToast({ title: verdict.title, message: verdict.message, tone: 'neutral' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doParam, linkToken, plan, lines, address, windows.data, wallet.data, quoteSettled, busy]);

  const finish = (order) => {
    haptic.success();
    if (plan) dispatch(dayOrdered({ id: plan.id, date: dateISO, orderId: order.id }));
    notifyLocal(
      t('liveHead_CONFIRMED', lang),
      t('buyNotifArrives', lang, {
        number: order.orderNumber,
        date: formatDateShort(order.deliveryDate),
        window: windowLabel(order.window, null, lang).toLowerCase(),
      }),
    );
    router.replace({ pathname: '/order/success', params: { id: order.id } });
  };

  // The order comes in as an argument, as on the checkout screen. It used to be read from state
  // set a line earlier — still null in this closure — so when the server answered an
  // already-captured payment without an order, finish() threw on `order.id` after the money had
  // gone, or on a second attempt confirmed the PREVIOUS attempt's order.
  const settle = async (pi, result, order) => {
    try {
      const res = await verifyPayment({
        paymentId: pi.paymentId,
        razorpayPaymentId: result.paymentId,
        // Same proof the checkout screen sends — without it the server rejects a payment the
        // customer has already made.
        razorpayOrderId: result.razorpayOrderId,
        razorpaySignature: result.signature,
        success: result.success,
      }).unwrap();
      if (result.success) {
        // Paid is not the same as placed: money that lands after the order was cancelled is kept in
        // the wallet, and the server says so (lib/paymentOutcome.js).
        const outcome = verifyOutcome(res, order);
        if (outcome.placed && outcome.order) finish(outcome.order);
        else if (outcome.placed) {
          // Captured, but neither the answer nor this screen has the order to show. Say only what
          // is known and let the orders tab show the rest.
          haptic.success();
          dispatch(showToast({ title: t('buyPaymentReceived', lang), tone: 'success' }));
          router.replace('/(tabs)/orders');
        } else {
          haptic.warning();
          dispatch(showToast({ ...orderNotPlacedCopy(outcome), tone: 'error' }));
          idem.current = idempotencyKey();
          orderIsland.endAll();
          if (outcome.order?.id)
            router.replace({ pathname: '/order/[id]', params: { id: outcome.order.id } });
          else router.replace('/(tabs)/wallet');
        }
      } else {
        haptic.error();
        dispatch(
          showToast({
            title: result.declined ? t('buyPayDeclined', lang) : t('walNotCompleted', lang),
            message: result.declined ? t('buyPayDeclinedBody', lang) : t('walNothingCharged', lang),
            tone: 'error',
          }),
        );
        idem.current = idempotencyKey();
      }
    } catch (e) {
      // The server's own words, or ours — never a JavaScript error's.
      dispatch(
        showToast({ title: apiMessage(e, t('couldNotConfirmPayment', lang)), tone: 'error' }),
      );
    } finally {
      simSheet.current?.dismiss();
      setIntent(null);
      setBusy(false);
    }
  };

  /** Make the server basket exactly this day's produce — nothing left over from earlier shopping. */
  const fillBasket = async () => {
    const planIds = new Set(lines.map((l) => l.p.id));
    for (const l of lines)
      await setCartItem({ productId: l.p.id, quantity: String(l.qty) }).unwrap();
    // Reconcile the server cart to exactly the plan lines so pre-existing basket
    // items are not charged silently alongside this order.
    const current = await cart.refetch().unwrap();
    for (const it of current?.cart?.items || []) {
      if (!planIds.has(it.productId))
        await setCartItem({ productId: it.productId, quantity: '0' }).unwrap();
    }
  };

  /** Under the minimum: put the day's produce in the basket and let the customer add to it there. */
  const toBasket = async () => {
    setBusy(true);
    try {
      await fillBasket();
      router.push('/cart');
    } catch (e) {
      dispatch(showToast({ title: apiMessage(e, t('buyOpenBasketFail', lang)), tone: 'error' }));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async ({ cash = false } = {}) => {
    if (!plan || lines.length === 0) {
      dispatch(showToast({ title: t('buyNothingToOrder', lang), tone: 'neutral' }));
      return;
    }
    if (!address) {
      dispatch(showToast({ title: t('buyAddAddressFirst', lang), tone: 'neutral' }));
      router.push('/address/new');
      return;
    }
    if (!slot) {
      dispatch(
        showToast({
          title: t('buyNoWindowLeft', lang),
          message: t('buyPickAnotherWindow', lang),
          tone: 'error',
        }),
      );
      return;
    }
    if (!quote) {
      // Every way in — the button, the cash button, the island link — stops here without a bill.
      quoteQuery.refetch();
      dispatch(
        showToast({
          title: t('buyStillTotalling', lang),
          message: t('buyNothingOrderedRetry', lang),
          tone: 'neutral',
        }),
      );
      return;
    }
    setBusy(true);
    haptic.soft();
    // Rapture7 row 27: the planner's "Confirm tomorrow's order" was pressed (cash or not).
    track('plan_order_confirmed', { cash: !!cash });
    try {
      await fillBasket();
      const res = await placeOrder({
        idempotencyKey: idem.current,
        addressId: address.id,
        deliveryDate: slot.date,
        window: slot.window,
        useWallet: !cash,
        paymentMethod: cash ? 'COD' : 'PREPAID',
        // The total on this screen (or on the island card). A different one is refused, not charged.
        expectedTotalPaise: String(quote.totalPaise),
        // Row 27: the order counts as one the planner brought in.
        fromPlan: true,
      }).unwrap();
      if (!res.paymentIntent) {
        finish(res.order);
        setBusy(false);
        return;
      }
      // The order rides with the intent, so the simulated sheet settles the same order too.
      setIntent({ ...res.paymentIntent, order: res.order });
      // Review #46 (21 Nov 2026): this fell through to the simulated sheet in a production build
      // whenever the SDK was missing. Shared rule: lib/paymentPath.js.
      const path = paymentPathFor(res.paymentIntent);
      if (path === 'native') {
        try {
          const r = await openRazorpay({
            ...res.paymentIntent,
            contact: customer?.mobile,
            name: customer?.name,
          });
          await settle(
            res.paymentIntent,
            {
              success: true,
              paymentId: r.razorpay_payment_id,
              razorpayOrderId: r.razorpay_order_id,
              signature: r.razorpay_signature,
            },
            res.order,
          );
        } catch (gatewayError) {
          const kind = await outcomeAfterSheetError(
            classifyGatewayError(gatewayError),
            (paymentId) => releasePayment(paymentId).unwrap(),
            res.paymentIntent.paymentId,
          );
          if (kind === 'checking') {
            // Connection dropped mid-payment — the money may have gone; let the server settle it
            // instead of marking the order failed from here (review #3).
            haptic.warning();
            dispatch(
              showToast({
                title: t('buyCheckingPayment', lang),
                message: t('buyCheckingPaymentBody', lang),
                tone: 'neutral',
              }),
            );
            setIntent(null);
            setBusy(false);
            orderIsland.endAll(); // do not ask again while this payment is being checked
            if (res.order?.id)
              router.replace({ pathname: '/order/[id]', params: { id: res.order.id } });
            return;
          }
          await settle(
            res.paymentIntent,
            { success: false, declined: kind === 'declined' },
            res.order,
          );
        }
      } else if (path === 'simulated') {
        setTimeout(() => simSheet.current?.present(), 200);
      } else {
        haptic.error();
        setIntent(null);
        setBusy(false);
        dispatch(
          showToast({
            title: t('walStartFail', lang),
            message: t('walTryAgain', lang),
            tone: 'error',
          }),
        );
      }
    } catch (e) {
      haptic.error();
      idem.current = idempotencyKey();
      if (e?.code === 'PRICE_CHANGED') quoteQuery.refetch();
      dispatch(showToast({ title: apiMessage(e, t('buyPlaceOrderFail', lang)), tone: 'error' }));
      setBusy(false);
    }
  };

  return (
    <View style={styles.root}>
      <Ambient />
      <ScrollView
        contentContainerStyle={{
          paddingTop: insets.top + 8,
          paddingHorizontal: 20,
          paddingBottom: insets.bottom + 140,
        }}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          <Pressy
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/calendar'))}
            haptics="select"
            accessibilityLabel={t('back', lang)}
          >
            <Glass radius={radius.pill} innerStyle={styles.iconBtn}>
              <ArrowLeft size={20} color={colors.ink} />
            </Glass>
          </Pressy>
        </View>

        <Animated.View entering={FadeInDown.duration(360).springify().damping(18)}>
          <Label>
            {isNear
              ? t(dayWord === 'Today' ? 'buyPlanToday' : 'buyPlanTomorrow', lang)
              : t('buyPlanFor', lang)}
          </Label>
          <Display style={{ marginTop: 2 }}>{formatDateShort(dateISO)}</Display>
          {empty ? null : (
            <Small muted style={{ marginTop: 4 }}>
              {t((meals || []).length === 1 ? 'buyPlanLineOne' : 'buyPlanLineMany', lang, {
                title: plan?.title || t('buyYourPlan', lang),
                n: (meals || []).length,
              })}
            </Small>
          )}
        </Animated.View>

        {/* Reached from an old reminder, or for a day the plan no longer covers. It used to show
            "0 meals · 0 products" over a live "Confirm order ₹0" button. */}
        {empty ? (
          <Animated.View entering={FadeInDown.delay(60).duration(320)} style={{ marginTop: 20 }}>
            <Glass radius={radius.lg} innerStyle={{ padding: 20 }}>
              <Text variant="bodyMedium">
                {past ? t('buyDayPassed', lang) : t('buyNothingPlannedDay', lang)}
              </Text>
              <Small muted style={{ marginTop: 4 }}>
                {t('buyNoOrderToConfirm', lang)}
              </Small>
              <Button
                title={t('buyOpenPlanner', lang)}
                onPress={() => router.replace('/(tabs)/plan')}
                style={{ marginTop: 16 }}
              />
              <Button
                title={t('buyShopInstead', lang)}
                variant="ghost"
                onPress={() => router.replace('/(tabs)')}
                style={{ marginTop: 6 }}
              />
            </Glass>
          </Animated.View>
        ) : null}

        {alreadyOrdered ? (
          <Animated.View entering={FadeInDown.delay(60).duration(320)} style={{ marginTop: 16 }}>
            <Glass radius={radius.lg} innerStyle={styles.done}>
              <CalendarCheck size={20} color={colors.leafDeep} />
              <Text variant="bodyMedium" color={colors.leafDeep}>
                {t('buyAlreadyOrdered', lang)}
              </Text>
            </Glass>
          </Animated.View>
        ) : null}

        {empty ? null : (
          <>
            <Animated.View entering={FadeInDown.delay(80).duration(360)} style={{ marginTop: 16 }}>
              <Glass radius={radius.lg} innerStyle={styles.row}>
                <View style={styles.rowIcon}>
                  <MapPin size={18} color={colors.ink} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text variant="bodyMedium">
                    {address ? `${address.block} · ${address.flat}` : t('addDeliveryAddress', lang)}
                  </Text>
                  <Small muted>{address?.communityName}</Small>
                </View>
              </Glass>
              <View style={{ height: 10 }} />
              <Glass radius={radius.lg} innerStyle={styles.row}>
                <View style={styles.rowIcon}>
                  <Sunrise size={18} color={colors.ink} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text variant="bodyMedium">
                    {slot
                      ? `${slotIsOnDay ? '' : `${formatDateShort(slot.date)} · `}${windowLabel(slot.window, slot, lang)}`
                      : t('buyNoWindowAvailable', lang)}
                  </Text>
                  <Small muted={slotIsOnDay} color={slotIsOnDay ? undefined : colors.amber}>
                    {!slot
                      ? t('buyNoWindowOpen', lang)
                      : slotIsOnDay
                        ? windowHours(slot.window, slot, lang)
                        : t('buyNearestWindow', lang, { date: formatDateShort(dateISO) })}
                  </Small>
                </View>
              </Glass>
            </Animated.View>

            <Label style={{ marginTop: 24, marginBottom: 8 }}>{t('buyWhatYoullCook', lang)}</Label>
            <View style={{ gap: 10 }}>
              {(meals || []).map((m, i) => (
                <MealCard key={i} meal={m} productsById={productsById} index={i} compact />
              ))}
            </View>

            <Label style={{ marginTop: 24, marginBottom: 8 }}>
              {t('buyWhatWellHarvest', lang)}
            </Label>
            <PlanShoppingList
              shopping={shopping}
              productsById={productsById}
              household={plan?.household}
              compact
            />

            {/* Cash, when the shop takes it for an order this size. The same answer the card gives. */}
            {plan && !alreadyOrdered && !belowMin && slot && quote?.codAllowed ? (
              <Button
                title={`${t('cashOnDelivery', lang)} · ${formatPaise(total)}`}
                variant="ghost"
                disabled={busy}
                onPress={() => confirm({ cash: true })}
                style={{ marginTop: 18 }}
              />
            ) : null}
            {plan && !alreadyOrdered && !skipped && canShowIsland && dayWord === 'Tomorrow' ? (
              <Button
                title={t('buyShowIsland', lang)}
                variant="ghost"
                onPress={askForIsland}
                style={{ marginTop: 6 }}
              />
            ) : null}
            {plan && !alreadyOrdered ? (
              <Button
                title={t('buySkipDay', lang)}
                variant="ghost"
                onPress={skip}
                style={{ marginTop: 18 }}
              />
            ) : null}
            {belowMin ? (
              <Glass radius={radius.lg} innerStyle={{ padding: 14 }} style={{ marginTop: 14 }}>
                <Text variant="smallMedium">
                  {t('buyOrdersStartAt', lang, {
                    min: rupees(minOrder),
                    total: rupees(subtotal),
                  })}
                </Text>
                <Small muted style={{ marginTop: 2 }}>
                  {t('buyAddMoreInBasket', lang, { more: rupees(minOrder - subtotal) })}
                </Small>
              </Glass>
            ) : null}
            <Small muted center style={{ marginTop: 10, fontSize: 11.5 }}>
              {t('buyPayOnlyWhenPress', lang)}
            </Small>
          </>
        )}
      </ScrollView>

      {/* One bar, one button. The big number is what the order COSTS; the line above it says where
          the money comes from; the button says exactly what pressing it will charge. The old bar
          showed only the part left after the wallet, so an order the wallet covered read "₹0". */}
      {empty ? null : (
        <View
          pointerEvents="box-none"
          style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 14) }]}
        >
          <Glass tone="dark" radius={radius.xl} liquid innerStyle={styles.footerInner}>
            <View style={{ flex: 1 }}>
              <Small color="rgba(243,245,239,0.65)" numberOfLines={1}>
                {!quote
                  ? quoteFailed
                    ? t('ordTotalFail', lang)
                    : t('ordTotalWorking', lang)
                  : gateway === 0
                    ? t('buyPaidFromYourWallet', lang)
                    : walletApplied > 0
                      ? t('buyWalletPlusToPay', lang, {
                          wallet: rupees(walletApplied),
                          pay: rupees(gateway),
                        })
                      : t('buyUpiCardNetbanking', lang)}
              </Small>
              <Money paise={total} animated color={colors.inkOnDark} variant="h2" />
            </View>
            <Button
              title={
                belowMin
                  ? t('buyOpenBasket', lang)
                  : !quote
                    ? quoteFailed
                      ? t('tryAgain', lang)
                      : t('ordOneMoment', lang)
                    : gateway > 0
                      ? t('buyPayAmount', lang, { amount: rupees(gateway) })
                      : alreadyOrdered
                        ? t('buyOrderAgain', lang)
                        : t('buyConfirmOrder', lang)
              }
              variant="accent"
              size="md"
              full={false}
              loading={busy}
              // Nothing to pay until the bill is in; if it failed, the button fetches it again.
              disabled={!belowMin && !quote && !quoteFailed}
              onPress={belowMin ? toBasket : !quote ? () => quoteQuery.refetch() : () => confirm()}
            />
          </Glass>
        </View>
      )}

      <PaymentSimulator
        ref={simSheet}
        intent={intent}
        onResult={(r) => intent && settle(intent, r, intent.order)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  header: { flexDirection: 'row', alignItems: 'center', marginBottom: 12 },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
  rowIcon: {
    width: 40,
    height: 40,
    borderRadius: 14,
    backgroundColor: 'rgba(255,255,255,0.7)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  done: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14 },
  footer: { position: 'absolute', left: 16, right: 16, bottom: 0 },
  footerInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 18,
    paddingVertical: 14,
  },
});
