import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Image,
  Pressable,
  RefreshControl,
  ScrollView,
  Share,
  StyleSheet,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useDispatch, useSelector } from 'react-redux';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { ArrowLeft, Download, MapPin, Plus, RotateCcw, Share2 } from 'lucide-react-native';
import {
  Ambient,
  Button,
  Glass,
  Label,
  Money,
  Mono,
  Pressy,
  ProductImage,
  Skeleton,
  Small,
  StatusPill,
  Text,
  Title,
} from '../../src/ui';
import { OrderStatusTimeline } from '../../src/components/OrderStatusTimeline';
import { DeliveryCode } from '../../src/components/DeliveryCode';
import { ReportIssue } from '../../src/components/ReportIssue';
import { YourDays } from '../../src/components/YourDays';
import { RateOrder } from '../../src/components/RateOrder';
import { AddItemsSheet } from '../../src/components/AddItemsSheet';
import { PaymentSimulator } from '../../src/components/PaymentSimulator';
import {
  useCancelOrderMutation,
  useAddItemsToOrderMutation,
  useRemoveItemsFromOrderMutation,
  useReportOrderIssueMutation,
  useGetOrderQuery,
  useGetCatalogQuery,
  useSetCartItemMutation,
  useVerifyPaymentMutation,
  useReleasePaymentMutation,
} from '../../src/api/api';
import { showToast, selectLanguage } from '../../src/features/ui/uiSlice';
import { downloadAndShare } from '../../src/lib/downloadFile';
import { selectAccessToken, selectCustomer } from '../../src/features/auth/authSlice';
import { API_BASE } from '../../src/lib/env';
import { colors, radius } from '../../src/theme';
import { formatDateShort, windowHours, windowLabel } from '../../src/lib/dates';
import { formatQty } from '../../src/ui/Stepper';
import { notifyLocal } from '../../src/lib/notifications';
import { productLabel, t, tMsg } from '../../src/lib/i18n';
import { classifyGatewayError, openRazorpay, paymentPathFor } from '../../src/lib/razorpay';
import { outcomeAfterSheetError } from '../../src/lib/paymentRelease';
import { haptic } from '../../src/lib/haptics';
import { orderBillRows, orderPaymentRow, reorderLines } from '../../src/lib/bill';
import { issueStatusLabel } from '../../src/lib/orderStatus';
import { itemsAddedCopy, itemsNotAddedCopy, verifyOutcome } from '../../src/lib/paymentOutcome';
import { track } from '../../src/lib/tracking';

// In-app banner shown when the ops board advances THIS order while the screen is open. Works with no
// Firebase (the phone schedules it locally); background push (app closed) is the FCM part, later.
const STATUS_ALERT = {
  CONFIRMED: ['Order confirmed 🌱', "We'll harvest it fresh."],
  PACKING: ['Packing your order 📦', 'Weighed and bagged this morning.'],
  OUT_FOR_DELIVERY: ['On its way 🛵', 'Heading to your block now.'],
  DELIVERED: ['Delivered ✅', 'Left at your door — enjoy!'],
  CANCELLED: ['Order cancelled', 'This order was cancelled.'],
};

export default function OrderDetail() {
  const lang = useSelector(selectLanguage);
  const { id } = useLocalSearchParams();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const dispatch = useDispatch();
  // Poll while this screen is open so an admin status change (Confirmed → Packing → …) shows up
  // within a few seconds and the timeline animates forward on its own.
  const { data, isLoading, isError, refetch, fulfilledTimeStamp } = useGetOrderQuery(id, {
    pollingInterval: 10000,
    refetchOnFocus: true,
    refetchOnReconnect: true,
  });
  const [cancel, { isLoading: cancelling }] = useCancelOrderMutation();
  const [reportIssue, { isLoading: reporting }] = useReportOrderIssueMutation();
  const [setCartItem] = useSetCartItemMutation();
  const [addItems, { isLoading: addingItems }] = useAddItemsToOrderMutation();
  const [removeItems, { isLoading: removing }] = useRemoveItemsFromOrderMutation();
  const [verifyPayment] = useVerifyPaymentMutation();
  const [releasePayment] = useReleasePaymentMutation();
  const catalog = useGetCatalogQuery();
  const customer = useSelector(selectCustomer);
  const [reordering, setReordering] = useState(false);
  const [invoiceBusy, setInvoiceBusy] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [intent, setIntent] = useState(null);
  const addSheet = useRef(null);
  const simSheet = useRef(null);
  const accessToken = useSelector(selectAccessToken);

  // Fetch the order's invoice PDF (built server-side from the stored bill) and hand it to the share
  // sheet so the customer can save it to Files / Drive or send it on. Available once confirmed.
  const downloadInvoice = async () => {
    if (!order) return;
    setInvoiceBusy(true);
    try {
      const { shared, reason } = await downloadAndShare({
        url: `${API_BASE}/orders/${id}/invoice`,
        filename: `Fooducia-invoice-${order.orderNumber}.pdf`,
        token: accessToken,
        mime: 'application/pdf',
        uti: 'com.adobe.pdf',
        dialogTitle: t('buyInvoiceDialog', lang),
      });
      if (!shared && reason) dispatch(showToast({ title: reason, tone: 'neutral' }));
    } catch (e) {
      dispatch(showToast({ title: e?.message || t('ordInvoiceFail', lang), tone: 'error' }));
    } finally {
      setInvoiceBusy(false);
    }
  };
  const order = data?.order;
  // The server sends the window's hours as the community runs it now. An older server sends no
  // windowInfo at all, and then the built-in table is all we have; a window removed since comes back
  // as null, and showing no hours beats showing the wrong ones.
  const orderHours = !order
    ? ''
    : 'windowInfo' in order
      ? order.windowInfo
        ? windowHours(order.window, order.windowInfo, lang)
        : ''
      : windowHours(order.window, null, lang);
  const payRow = orderPaymentRow(order);

  // Fire a local banner when the status actually changes (not on first load).
  const prevStatus = useRef(null);
  useEffect(() => {
    const s = order?.status;
    if (!s) return;
    if (prevStatus.current && prevStatus.current !== s && STATUS_ALERT[s]) {
      // In the customer's language; English reads exactly as the table above.
      notifyLocal(t(`ordAlert_${s}`, lang), t(`ordAlertBody_${s}`, lang), {
        orderId: order.id,
        status: s,
      });
    }
    prevStatus.current = s;
  }, [order?.status, order?.id, lang]);

  // Finished orders (cancelled, delivered, or failed) can be re-ordered: refill the basket with the
  // same items at today's prices, then drop the customer into the basket to review and check out.
  const canReorder = !!order && ['CANCELLED', 'DELIVERED', 'PAYMENT_FAILED'].includes(order.status);
  const hasInvoice =
    !!order && !['PENDING_PAYMENT', 'PAYMENT_FAILED', 'CANCELLED'].includes(order.status);

  const rupees = (p) => `₹${(Number(p) / 100).toFixed(2)}`;
  const shareInvoice = async () => {
    if (!order) return;
    const lines = order.items
      .map(
        (it) =>
          `• ${productLabel(it, lang)} — ${formatQty(it.quantity, it.unit)}   ${rupees(it.lineTotalPaise)}`,
      )
      .join('\n');
    const msg = [
      `Fooducia — invoice`,
      `${order.orderNumber} · ${formatDateShort(order.deliveryDate)} · ${windowLabel(order.window, null, lang)}`,
      addressLine(order.address),
      '',
      lines,
      '',
      `Subtotal   ${rupees(order.subtotalPaise)}`,
      Number(order.couponDiscountPaise) > 0
        ? `${order.couponCode ? `Coupon ${order.couponCode}` : 'Launch offer'}   −${rupees(order.couponDiscountPaise)}`
        : null,
      ...orderBillRows(order).map((r) => `${r.label}   ${rupees(r.paise)}`),
      Number(order.walletAppliedPaise) > 0
        ? `Paid from wallet   −${rupees(order.walletAppliedPaise)}`
        : null,
      `Total   ${rupees(order.totalPaise)}`,
    ]
      .filter(Boolean)
      .join('\n');
    try {
      await Share.share({ message: msg });
    } catch {
      /* user dismissed the share sheet */
    }
  };

  const reorder = async () => {
    if (!order) return;
    setReordering(true);
    try {
      // Not the coupon's free gift: re-adding that line would charge for what was a present.
      const lines = reorderLines(order.items);
      for (const it of lines) {
        await setCartItem({ productId: it.productId, quantity: String(it.quantity) }).unwrap();
      }
      track('repeat_basket_used', {
        from: 'order',
        order_id: order.id,
        items_count: lines.length,
      });
      dispatch(showToast({ title: t('ordAddedBasket', lang), tone: 'success' }));
      // Leave this old order behind: Back from the basket used to land on it again (tracker row
      // 144). Home underneath, the basket on top.
      if (router.canDismiss()) router.dismissAll();
      router.replace('/(tabs)');
      router.push('/cart');
    } catch (e) {
      dispatch(showToast({ title: e?.message || t('ordReorderFail', lang), tone: 'error' }));
    } finally {
      setReordering(false);
    }
  };

  // Settle the delta payment for a PREPAID addition, through the same /payments/verify leg a new
  // order uses. On success the lines attach server-side (capture.js) — we just refetch to show them.
  const settleAdd = async (pi, result) => {
    try {
      const res = await verifyPayment({
        paymentId: pi.paymentId,
        razorpayPaymentId: result.paymentId,
        razorpayOrderId: result.razorpayOrderId,
        razorpaySignature: result.signature,
        success: result.success,
      }).unwrap();
      // Paid is not the same as added: if the order closed for changes while the payment sheet was
      // open, the server keeps the money in the wallet and says so (`orphaned`). This used to say
      // "Items added" for any answer at all.
      const outcome = verifyOutcome(res);
      if (result.success && outcome.placed) {
        haptic.success();
        dispatch(showToast({ title: t('ordItemsAdded', lang), tone: 'success' }));
      } else if (result.success) {
        haptic.warning();
        dispatch(showToast({ ...itemsNotAddedCopy(outcome, lang), tone: 'error' }));
      } else {
        haptic.error();
        dispatch(showToast({ title: t('ordPayCancelled', lang), tone: 'neutral' }));
      }
    } catch (e) {
      dispatch(showToast({ title: e?.message || t('ordPayConfirmFail', lang), tone: 'error' }));
    } finally {
      simSheet.current?.dismiss();
      setIntent(null);
      refetch();
    }
  };

  // Customer picked extra items in the sheet. COD grows the door amount straight away; PREPAID hands
  // back a payment intent for the DELTA only, which we settle like a checkout.
  const onConfirmAdd = async (items) => {
    try {
      const res = await addItems({ id, items }).unwrap();
      addSheet.current?.dismiss();
      const pi = res.paymentIntent;
      if (!pi) {
        // COD — nothing to collect online. Say what the door amount grew by, when the server did.
        haptic.success();
        dispatch(showToast({ ...itemsAddedCopy(res, lang), tone: 'success' }));
        refetch();
        return;
      }
      setIntent(pi);
      // One rule for every pay screen: lib/paymentPath.js (review #46, 21 Nov 2026).
      const path = paymentPathFor(pi);
      if (path === 'native') {
        try {
          const r = await openRazorpay({ ...pi, contact: customer?.mobile, name: customer?.name });
          await settleAdd(pi, {
            success: true,
            paymentId: r.razorpay_payment_id,
            razorpayOrderId: r.razorpay_order_id,
            signature: r.razorpay_signature,
          });
        } catch (gatewayError) {
          // Same rule as checkout (review #3): a connection that dropped mid-payment may have taken
          // the money, so it is neither reported to the server as failed nor to the customer as
          // "nothing was added". The server settles it from the gateway's own record.
          const kind = await outcomeAfterSheetError(
            classifyGatewayError(gatewayError),
            (paymentId) => releasePayment(paymentId).unwrap(),
            pi.paymentId,
          );
          if (kind === 'checking') {
            haptic.warning();
            setIntent(null);
            dispatch(
              showToast({
                title: t('buyCheckingPayment', lang),
                message: t('ordCheckingAddBody', lang),
                tone: 'neutral',
              }),
            );
            refetch();
            return;
          }
          await settleAdd(pi, { success: false });
        }
      } else if (path === 'simulated') {
        setTimeout(() => simSheet.current?.present(), 200);
      } else {
        // Production build with no gateway module — never fake a success.
        haptic.error();
        setIntent(null);
        dispatch(
          showToast({
            title: t('ordPayStartFail', lang),
            tone: 'error',
          }),
        );
      }
    } catch (e) {
      haptic.error();
      addSheet.current?.dismiss();
      // The window may have closed, or an item sold out, while the sheet was open — say which.
      const msg =
        e?.code === 'ORDER_CUTOFF_PASSED'
          ? t('ordWindowClosed', lang)
          : e?.code === 'NOT_EDITABLE'
            ? t('ordBeingPrepared', lang)
            : e?.message || t('ordAddItemsFail', lang);
      dispatch(showToast({ title: msg, tone: 'error' }));
      refetch();
    }
  };

  // WP-2: "change until 9 PM" — the order's own cut-off, as the clock reads it.
  const untilClock = order?.editableUntil
    ? new Date(order.editableUntil)
        .toLocaleTimeString('en-IN', {
          hour: 'numeric',
          minute: '2-digit',
          timeZone: 'Asia/Kolkata',
        })
        .replace(':00', '')
        .toUpperCase()
    : null;

  const confirmRemove = (it) => {
    Alert.alert(
      t('ordRemoveAsk', lang, { name: productLabel(it, lang) }),
      t('ordRemoveBody', lang),
      [
        { text: t('ordKeepIt', lang), style: 'cancel' },
        {
          text: t('ordRemove', lang),
          style: 'destructive',
          onPress: async () => {
            try {
              const res = await removeItems({
                id,
                items: [{ productId: it.productId, quantity: 0 }],
              }).unwrap();
              const back = Number(res?.refundedPaise || 0);
              dispatch(
                showToast({
                  title: t('ordItemRemoved', lang),
                  message:
                    back > 0
                      ? t('ordRemovedBack', lang, { amount: Math.round(back / 100) })
                      : undefined,
                  tone: 'success',
                }),
              );
              refetch();
            } catch (e) {
              dispatch(
                showToast({ title: e?.message || t('ordRemoveFailed', lang), tone: 'error' }),
              );
            }
          },
        },
      ],
    );
  };

  // Row 138: give up on an unpaid checkout. The cancel route hands the basket back for an order that
  // was never paid (lib/order-lifecycle.js cancelOrder), and refunds anything the gateway did take.
  const abandonPayment = async () => {
    try {
      await cancel(id).unwrap();
      dispatch(
        showToast({
          title: t('ordBasketBack', lang),
          message: t('ordPayAgainOrCod', lang),
          tone: 'success',
        }),
      );
      if (router.canDismiss()) router.dismissAll();
      router.replace('/(tabs)');
      router.push('/cart');
    } catch (e) {
      dispatch(
        showToast({ title: e?.message || 'Could not go back to the basket', tone: 'error' }),
      );
      refetch();
    }
  };

  const confirmCancel = () => {
    // Two different things, split at the packing bench. Before it, cancelling is immediate. After
    // it the goods are already bagged, so this becomes a REQUEST someone answers — and the wording
    // has to say so, or a customer walks away believing the order is already cancelled.
    const isRequest = !!order?.canRequestCancel;
    Alert.alert(
      isRequest ? t('ordAskCancelQ', lang) : t('ordCancelQ', lang),
      isRequest
        ? order?.status === 'CONFIRMED'
          ? t('ordAskCancelBodyCutoff', lang)
          : t('ordAskCancelBody', lang)
        : t('ordCancelBody', lang),
      [
        { text: t('ordKeep', lang), style: 'cancel' },
        {
          text: isRequest ? t('ordRequestCancel', lang) : t('ordCancelOrder', lang),
          style: 'destructive',
          onPress: async () => {
            try {
              const res = await cancel(id).unwrap();
              if (res?.requested || res?.cancelRequested) {
                dispatch(
                  showToast({
                    title: t('ordCancelRequested', lang),
                    message: t('ordCancelRequestedBody', lang),
                    tone: 'success',
                  }),
                );
              } else {
                dispatch(showToast({ title: t('ordCancelled', lang), tone: 'success' }));
              }
              refetch();
            } catch (e) {
              dispatch(showToast({ title: e?.message || t('ordCancelFail', lang), tone: 'error' }));
            }
          },
        },
      ],
    );
  };

  return (
    <View style={styles.root}>
      <Ambient />
      <ScrollView
        contentContainerStyle={{
          paddingTop: insets.top + 8,
          paddingHorizontal: 20,
          paddingBottom: insets.bottom + 40,
        }}
        showsVerticalScrollIndicator={false}
        // Tracker row 156: pull down to refresh, as on Home, Orders and Wallet.
        refreshControl={
          <RefreshControl
            refreshing={pulling}
            onRefresh={async () => {
              setPulling(true);
              try {
                await refetch();
              } finally {
                setPulling(false);
              }
            }}
            tintColor={colors.leaf}
          />
        }
      >
        <View style={styles.header}>
          <Pressy
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)/orders'))}
            haptics="select"
            accessibilityLabel={t('back', lang)}
          >
            <Glass radius={radius.pill} innerStyle={styles.iconBtn}>
              <ArrowLeft size={20} color={colors.ink} />
            </Glass>
          </Pressy>
          {order ? (
            <View style={styles.headerRight}>
              <Mono muted>{order.orderNumber}</Mono>
              {hasInvoice ? (
                <Pressy
                  onPress={shareInvoice}
                  haptics="select"
                  accessibilityLabel={t('ordShareInvoice', lang)}
                >
                  <Glass radius={radius.pill} innerStyle={styles.iconBtn}>
                    <Share2 size={18} color={colors.ink} />
                  </Glass>
                </Pressy>
              ) : null}
            </View>
          ) : null}
        </View>

        {isError && !order ? (
          // The order could not be loaded (not this account's order, or no connection). Say so,
          // rather than leaving the loading placeholders up for ever.
          <View style={{ marginTop: 48, alignItems: 'center', gap: 12 }}>
            <Title>{t('ordCouldNotOpen', lang)}</Title>
            <Small muted center>
              {t('ordCouldNotOpenBody', lang)}
            </Small>
            <Button title={t('tryAgain', lang)} variant="glass" onPress={refetch} full={false} />
          </View>
        ) : isLoading || !order ? (
          <View style={{ gap: 12, marginTop: 12 }}>
            <Skeleton height={120} radius={radius.lg} />
            <Skeleton height={200} radius={radius.lg} />
          </View>
        ) : (
          <>
            <Animated.View
              entering={FadeInDown.duration(360).springify().damping(18)}
              style={{ marginTop: 8 }}
            >
              <StatusPill status={order.status} lang={lang} />
              <Title style={{ marginTop: 10 }}>
                {formatDateShort(order.deliveryDate)} · {windowLabel(order.window, null, lang)}
              </Title>
              {orderHours ? <Small muted>{orderHours}</Small> : null}
              <View style={styles.addr}>
                <MapPin size={14} color={colors.leaf} />
                <Small color={colors.ink2}>{addressLine(order.address)}</Small>
              </View>
            </Animated.View>

            {/* Tracker row 138: the customer closed the payment sheet and came back to an order
                "waiting for payment" with nothing to do. If the money went, the order confirms by
                itself (the server checks with the gateway); if not, cancelling it puts the basket
                back, where they can pay again or pick cash on delivery. */}
            {order.status === 'PENDING_PAYMENT' && order.canCancel ? (
              <Animated.View
                entering={FadeInDown.delay(40).duration(360)}
                style={{ marginTop: 16 }}
              >
                <Glass radius={radius.lg} innerStyle={{ padding: 16, gap: 10 }}>
                  <Label style={{ color: colors.leafDeep }}>{t('ordPayNotFinished', lang)}</Label>
                  <Small muted>{t('ordPayNotFinishedBody', lang)}</Small>
                  {/* Tracker 15 Dec, row 167: the wallet money looked "deducted" with no word on
                      where it was. It is set aside for this order and comes back with the basket. */}
                  {Number(order.walletAppliedPaise) > 0 ? (
                    <Small muted>
                      {t('ordWalletHeld', lang, {
                        amount: Math.round(Number(order.walletAppliedPaise) / 100),
                      })}
                    </Small>
                  ) : null}
                  <Button
                    title={t('ordBackToBasket', lang)}
                    variant="glass"
                    onPress={abandonPayment}
                    loading={cancelling}
                  />
                </Glass>
              </Animated.View>
            ) : null}

            {/* The code the delivery person will ask for. Shown only while the order is actually
                on the way, so there is never a stale code on screen. */}
            {order.deliveryOtp ? (
              <Animated.View entering={FadeInDown.delay(40).duration(360).springify().damping(18)}>
                <DeliveryCode code={order.deliveryOtp} cashDuePaise={order.codDuePaise} />
              </Animated.View>
            ) : null}

            <Animated.View
              entering={FadeInDown.delay(60).duration(360).springify().damping(18)}
              style={{ marginTop: 20 }}
            >
              <Label style={{ marginBottom: 8 }}>{t('ordStatus', lang)}</Label>
              <Glass radius={radius.lg} innerStyle={{ padding: 18, paddingBottom: 4 }}>
                <OrderStatusTimeline
                  status={order.status}
                  timeline={order.timeline}
                  tracker={order.tracker}
                  hours={orderHours}
                  cutoff={untilClock}
                />
              </Glass>
            </Animated.View>

            <Animated.View
              entering={FadeInDown.delay(120).duration(360).springify().damping(18)}
              style={{ marginTop: 20 }}
            >
              <Label style={{ marginBottom: 8 }}>{t('ordItems', lang)}</Label>
              <Glass radius={radius.lg} innerStyle={{ paddingHorizontal: 14 }}>
                {order.items.map((it) => (
                  <View key={it.id} style={styles.item}>
                    <ProductImage
                      uri={it.image}
                      blurhash={it.blurhash}
                      tint={it.tint}
                      name={productLabel(it, lang)}
                      size={44}
                      radius={12}
                    />
                    <View style={{ flex: 1 }}>
                      <Text variant="bodyMedium">{productLabel(it, lang)}</Text>
                      <Small muted>
                        {formatQty(it.quantity, it.unit, lang)}
                        {it.variableWeight ? ` · ${t('buyBilledPackedWeight', lang)}` : ''}
                      </Small>
                      {/* The note the shopper typed for this line. The operator has always seen it
                          on the ops board; the customer could not see their own instruction back,
                          so there was no way to check it had been recorded. */}
                      {it.note ? (
                        <Small color={colors.leafDeep} style={{ marginTop: 3 }}>
                          “{it.note}”
                        </Small>
                      ) : null}
                    </View>
                    <View style={{ alignItems: 'flex-end' }}>
                      <Money paise={it.lineTotalPaise} variant="bodyMedium" />
                      {order.canRemoveItems && order.items.length > 1 && !it.free ? (
                        <Pressable
                          onPress={() => confirmRemove(it)}
                          disabled={removing}
                          hitSlop={10}
                          accessibilityRole="button"
                          accessibilityLabel={t('ordRemoveA11y', lang, {
                            name: productLabel(it, lang),
                          })}
                        >
                          <Small color={colors.tomato} style={{ marginTop: 4 }}>
                            {t('ordRemove', lang)}
                          </Small>
                        </Pressable>
                      ) : null}
                    </View>
                  </View>
                ))}
                <View style={{ paddingVertical: 12, gap: 6 }}>
                  <Row label={t('subtotal', lang)} paise={order.subtotalPaise} />
                  {Number(order.couponDiscountPaise) > 0 ? (
                    <Row
                      label={
                        order.couponCode
                          ? t('ordCoupon', lang, { code: order.couponCode })
                          : t('ordLaunchOffer', lang)
                      }
                      paise={-Number(order.couponDiscountPaise)}
                      color={colors.leafDeep}
                    />
                  ) : null}
                  {/* Every fee the shop has set and the tax, by the names it gave them — the same
                      rows the basket showed before this order was placed. */}
                  {orderBillRows(order).map((r) => (
                    <Row key={r.key} label={tMsg(r.label, lang)} paise={r.paise} />
                  ))}
                  {Number(order.walletAppliedPaise) > 0 ? (
                    <Row
                      label={t('ordPaidWallet', lang)}
                      paise={-Number(order.walletAppliedPaise)}
                      color={colors.leafDeep}
                    />
                  ) : null}
                  {/* A cash order settles at the door, so the gateway line is always ₹0 — printing
                      "Paid via Razorpay ₹0" under a ₹520 total read as though nothing was owed. */}
                  {/* And a card order says "paid" only when something was: "To pay" while it waits
                      for its payment, and no row at all when the wallet covered it (lib/bill.js). */}
                  {payRow ? <Row label={tMsg(payRow.label, lang)} paise={payRow.paise} /> : null}
                  <View style={[styles.row, { marginTop: 4 }]}>
                    <Text variant="bodyMedium">{t('total', lang)}</Text>
                    <Money paise={order.totalPaise} variant="h3" />
                  </View>
                </View>
              </Glass>
            </Animated.View>

            {/* No invoice for an order that was never billed: unpaid, failed or cancelled (tracker
                row 149 — "Download invoice" showed on a cancelled order). */}
            {hasInvoice ? (
              <Animated.View
                entering={FadeInDown.delay(150).duration(360)}
                style={{ marginTop: 16 }}
              >
                <Button
                  title={t('ordDownloadInvoice', lang)}
                  variant="glass"
                  onPress={downloadInvoice}
                  loading={invoiceBusy}
                  icon={<Download size={18} color={colors.ink} />}
                />
              </Animated.View>
            ) : null}

            {/* Still inside the edit window — let the customer top up the order. The window's
                cut-off is re-checked on the server when they confirm, so a button shown a moment
                too late fails cleanly with a message rather than silently doing nothing. */}
            {order.canAddItems ? (
              <Animated.View
                entering={FadeInDown.delay(165).duration(360)}
                style={{ marginTop: 16 }}
              >
                <Button
                  title={t('ordAddItems', lang)}
                  variant="glass"
                  onPress={() => addSheet.current?.present()}
                  icon={<Plus size={18} color={colors.ink} />}
                />
                <Small muted center style={{ marginTop: 8 }}>
                  {untilClock
                    ? t('ordAddItemsUntil', lang, { time: untilClock })
                    : t('ordAddItemsHint', lang)}
                </Small>
              </Animated.View>
            ) : null}

            {/* An unpaid order has its own "Back to basket" card above, not a second cancel button. */}
            {(order.canCancel && order.status !== 'PENDING_PAYMENT') || order.canRequestCancel ? (
              <Animated.View
                entering={FadeInDown.delay(180).duration(360)}
                style={{ marginTop: 24 }}
              >
                <Button
                  title={order.canCancel ? t('ordCancelOrder', lang) : t('ordRequestCancel', lang)}
                  variant="danger"
                  onPress={confirmCancel}
                  loading={cancelling}
                />
                <Small muted center style={{ marginTop: 8 }}>
                  {order.canCancel
                    ? untilClock
                      ? t('ordFreeCancelUntil', lang, { time: untilClock })
                      : t('ordFreeCancel', lang)
                    : order.status === 'CONFIRMED'
                      ? t('ordPastCutoffReview', lang)
                      : t('ordPackedReview', lang)}
                </Small>
              </Animated.View>
            ) : order.cancelRequested && !['CANCELLED', 'DELIVERED'].includes(order.status) ? (
              <Animated.View
                entering={FadeInDown.delay(180).duration(360)}
                style={{ marginTop: 24 }}
              >
                {/* Padding belongs on innerStyle: Glass's `style` is the OUTER wrapper, so putting
                    it there left the text hard against the card edge and clipped the heading. */}
                <Glass radius={radius.lg} innerStyle={styles.reviewBanner}>
                  <Label style={{ color: colors.leafDeep }}>{t('ordUnderReview', lang)}</Label>
                  <Small muted style={{ marginTop: 6 }}>
                    {t('ordUnderReviewBody', lang)}
                  </Small>
                </Glass>
              </Animated.View>
            ) : null}

            {/* Once it is delivered the customer can finally see what arrived — so this is the
                first honest moment to ask. Reports already answered are shown below it, so nobody
                has to wonder whether theirs went anywhere. */}
            {order.status === 'DELIVERED' ? (
              <RateOrder orderId={order.id} stamp={fulfilledTimeStamp} />
            ) : null}

            {/* WP-8: "Which mornings?" — asked once, after a delivery. */}
            {order.status === 'DELIVERED' ? (
              <YourDays mode="ask" style={{ marginTop: 20 }} />
            ) : null}

            {/* WP-3: the photo the driver took when the bag was left at the door. */}
            {order.leftAtDoor && order.doorPhoto ? (
              <Glass radius={radius.lg} innerStyle={{ padding: 14 }} style={{ marginTop: 20 }}>
                <Label style={{ color: colors.leafDeep }}>{t('ordLeftAtDoor', lang)}</Label>
                <Image
                  source={{ uri: order.doorPhoto }}
                  style={{ width: '100%', height: 220, borderRadius: 12, marginTop: 10 }}
                  resizeMode="cover"
                  accessibilityLabel={t('ordDoorPhotoA11y', lang)}
                />
              </Glass>
            ) : null}

            {order.status === 'DELIVERED' && order.canReport !== false ? (
              <ReportIssue
                photoRequired={!!order.photoRequired}
                windowHours={order.complaintWindowHours || 0}
                busy={reporting}
                onSubmit={async (body) => {
                  await reportIssue({ id, ...body }).unwrap();
                  dispatch(
                    showToast({
                      title: t('ordIssueSent', lang),
                      message: t('ordIssueSentBody', lang),
                      tone: 'success',
                    }),
                  );
                  refetch();
                }}
              />
            ) : null}

            {(order.issues || []).length ? (
              <Animated.View entering={FadeInDown.duration(320)} style={{ marginTop: 20 }}>
                <Label style={{ marginBottom: 8 }}>{t('ordReported', lang)}</Label>
                {order.issues.map((iss) => (
                  <Glass key={iss.id} radius={radius.lg} innerStyle={styles.issueCard}>
                    <Small muted>
                      {new Date(iss.createdAt).toLocaleDateString('en-IN', {
                        day: 'numeric',
                        month: 'short',
                      })}
                      {' · '}
                      {tMsg(issueStatusLabel(iss.status), lang)}
                    </Small>
                    {iss.note ? <Text style={{ marginTop: 4 }}>{iss.note}</Text> : null}
                    {iss.photos?.length ? (
                      <View style={styles.issuePhotos}>
                        {iss.photos.map((u) => (
                          <Image key={u} source={{ uri: u }} style={styles.issueThumb} />
                        ))}
                      </View>
                    ) : null}
                    {iss.resolution ? (
                      <Small style={{ marginTop: 6, color: colors.leafDeep }}>
                        {iss.resolution}
                      </Small>
                    ) : null}
                  </Glass>
                ))}
              </Animated.View>
            ) : null}

            {canReorder ? (
              <Animated.View
                entering={FadeInDown.delay(180).duration(360)}
                style={{ marginTop: 24 }}
              >
                <Button
                  title={t('ordReorder', lang)}
                  variant="accent"
                  onPress={reorder}
                  loading={reordering}
                  icon={<RotateCcw size={18} color={colors.ink} />}
                />
                <Small muted center style={{ marginTop: 8 }}>
                  {t('ordReorderHint', lang)}
                </Small>
              </Animated.View>
            ) : null}
          </>
        )}
      </ScrollView>

      <AddItemsSheet
        ref={addSheet}
        products={catalog.data?.products || []}
        lang={lang}
        busy={addingItems}
        onConfirm={onConfirmAdd}
      />
      <PaymentSimulator
        ref={simSheet}
        intent={intent}
        onResult={(r) => intent && settleAdd(intent, r)}
      />
    </View>
  );
}

/** "B · 204, Green Meadows" — without printing "undefined" for a part the address has lost. */
const addressLine = (a) =>
  [[a?.block, a?.flat].filter(Boolean).join(' · '), a?.communityName].filter(Boolean).join(', ');

/** @param {any} props */
function Row({ label, paise, color = undefined }) {
  return (
    <View style={styles.row}>
      <Small muted style={{ flex: 1, marginRight: 8 }} numberOfLines={1}>
        {label}
      </Small>
      <Money paise={paise} variant="small" color={color} style={{ flexShrink: 0 }} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  addr: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 8 },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.hairline,
  },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  reviewBanner: { padding: 16 },
  issueCard: { padding: 14, marginBottom: 10 },
  issuePhotos: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  issueThumb: { width: 62, height: 62, borderRadius: 10, backgroundColor: 'rgba(14,27,20,0.06)' },
});
