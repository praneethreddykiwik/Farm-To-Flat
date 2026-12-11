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
import { useDispatch } from 'react-redux';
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
} from '../../src/api/api';
import { showToast } from '../../src/features/ui/uiSlice';
import { downloadAndShare } from '../../src/lib/downloadFile';
import { selectAccessToken, selectCustomer } from '../../src/features/auth/authSlice';
import { API_BASE } from '../../src/lib/env';
import { colors, radius } from '../../src/theme';
import { formatDateShort, windowHours, windowLabel } from '../../src/lib/dates';
import { formatQty } from '../../src/ui/Stepper';
import { notifyLocal } from '../../src/lib/notifications';
import { selectLanguage } from '../../src/features/ui/uiSlice';
import { productLabel } from '../../src/lib/i18n';
import { classifyGatewayError, openRazorpay, paymentPathFor } from '../../src/lib/razorpay';
import { haptic } from '../../src/lib/haptics';
import { orderBillRows, orderPaymentRow, reorderLines } from '../../src/lib/bill';
import { issueStatusLabel } from '../../src/lib/orderStatus';
import { itemsAddedCopy, itemsNotAddedCopy, verifyOutcome } from '../../src/lib/paymentOutcome';
import { useSelector } from 'react-redux';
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
        dialogTitle: 'Your Fooducia invoice',
      });
      if (!shared && reason) dispatch(showToast({ title: reason, tone: 'neutral' }));
    } catch (e) {
      dispatch(showToast({ title: e?.message || 'Could not download the invoice', tone: 'error' }));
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
      const [title, body] = STATUS_ALERT[s];
      notifyLocal(title, body, { orderId: order.id, status: s });
    }
    prevStatus.current = s;
  }, [order?.status, order?.id]);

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
      dispatch(showToast({ title: 'Added to your basket', tone: 'success' }));
      // Leave this old order behind: Back from the basket used to land on it again (tracker row
      // 144). Home underneath, the basket on top.
      if (router.canDismiss()) router.dismissAll();
      router.replace('/(tabs)');
      router.push('/cart');
    } catch (e) {
      dispatch(showToast({ title: e?.message || 'Could not add all items', tone: 'error' }));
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
        dispatch(showToast({ title: 'Items added to your order', tone: 'success' }));
      } else if (result.success) {
        haptic.warning();
        dispatch(showToast({ ...itemsNotAddedCopy(outcome), tone: 'error' }));
      } else {
        haptic.error();
        dispatch(showToast({ title: 'Payment cancelled — nothing was added', tone: 'neutral' }));
      }
    } catch (e) {
      dispatch(showToast({ title: e?.message || 'Could not confirm the payment', tone: 'error' }));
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
        dispatch(showToast({ ...itemsAddedCopy(res), tone: 'success' }));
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
          if (classifyGatewayError(gatewayError) === 'unknown') {
            haptic.warning();
            setIntent(null);
            dispatch(
              showToast({
                title: 'Checking your payment',
                message:
                  'If money left your account, the items are added to this order in a few minutes.',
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
            title: 'Couldn’t start the payment. Please try again shortly.',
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
          ? 'This order’s window just closed, so items can’t be added anymore.'
          : e?.code === 'NOT_EDITABLE'
            ? 'This order is already being prepared and can’t be edited.'
            : e?.message || 'Could not add those items';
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
      `Remove ${productLabel(it, lang)}?`,
      'It comes off this order and the total goes down.',
      [
        { text: 'Keep it', style: 'cancel' },
        {
          text: 'Remove',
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
                  title: 'Item removed',
                  message:
                    back > 0
                      ? `₹${Math.round(back / 100)} is back in your Fooducia wallet.`
                      : undefined,
                  tone: 'success',
                }),
              );
              refetch();
            } catch (e) {
              dispatch(showToast({ title: e?.message || 'Could not remove it', tone: 'error' }));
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
          title: 'Your basket is back',
          message: 'Pay again or choose cash on delivery.',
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
      isRequest ? 'Ask us to cancel this order?' : 'Cancel this order?',
      isRequest
        ? order?.status === 'CONFIRMED'
          ? 'Orders are fixed at the cut-off and the list has gone to the farms, so our team has to approve this. Nothing is charged or refunded until they do — we’ll message you either way.'
          : 'Your order is already being packed, so our team has to approve this. Nothing is charged or refunded until they do — we’ll message you either way.'
        : 'Anything paid from your wallet is returned instantly. Gateway payments are refunded to the original method.',
      [
        { text: 'Keep order', style: 'cancel' },
        {
          text: isRequest ? 'Request cancellation' : 'Cancel order',
          style: 'destructive',
          onPress: async () => {
            try {
              const res = await cancel(id).unwrap();
              if (res?.requested || res?.cancelRequested) {
                dispatch(
                  showToast({
                    title: 'Cancellation requested',
                    message: 'Our team is reviewing it — you’ll get a message once it’s confirmed.',
                    tone: 'success',
                  }),
                );
              } else {
                dispatch(showToast({ title: 'Order cancelled', tone: 'success' }));
              }
              refetch();
            } catch (e) {
              dispatch(showToast({ title: e?.message || 'Could not cancel', tone: 'error' }));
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
            accessibilityLabel="Back"
          >
            <Glass radius={radius.pill} innerStyle={styles.iconBtn}>
              <ArrowLeft size={20} color={colors.ink} />
            </Glass>
          </Pressy>
          {order ? (
            <View style={styles.headerRight}>
              <Mono muted>{order.orderNumber}</Mono>
              {hasInvoice ? (
                <Pressy onPress={shareInvoice} haptics="select" accessibilityLabel="Share invoice">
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
            <Title>We couldn’t open this order</Title>
            <Small muted center>
              It may belong to another account, or the connection dropped.
            </Small>
            <Button title="Try again" variant="glass" onPress={refetch} full={false} />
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
              <StatusPill status={order.status} />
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
                  <Label style={{ color: colors.leafDeep }}>Payment not finished</Label>
                  <Small muted>
                    If money left your account, this order confirms by itself in a few minutes. If
                    you didn’t pay, go back to your basket to pay again or choose cash on delivery.
                  </Small>
                  <Button
                    title="Back to basket"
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
              <Label style={{ marginBottom: 8 }}>Status</Label>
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
              <Label style={{ marginBottom: 8 }}>Items</Label>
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
                        {formatQty(it.quantity, it.unit)}
                        {it.variableWeight ? ' · billed on packed weight' : ''}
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
                          accessibilityLabel={`Remove ${productLabel(it, lang)}`}
                        >
                          <Small color={colors.tomato} style={{ marginTop: 4 }}>
                            Remove
                          </Small>
                        </Pressable>
                      ) : null}
                    </View>
                  </View>
                ))}
                <View style={{ paddingVertical: 12, gap: 6 }}>
                  <Row label="Subtotal" paise={order.subtotalPaise} />
                  {Number(order.couponDiscountPaise) > 0 ? (
                    <Row
                      label={order.couponCode ? `Coupon ${order.couponCode}` : 'Launch offer'}
                      paise={-Number(order.couponDiscountPaise)}
                      color={colors.leafDeep}
                    />
                  ) : null}
                  {/* Every fee the shop has set and the tax, by the names it gave them — the same
                      rows the basket showed before this order was placed. */}
                  {orderBillRows(order).map((r) => (
                    <Row key={r.key} label={r.label} paise={r.paise} />
                  ))}
                  {Number(order.walletAppliedPaise) > 0 ? (
                    <Row
                      label="Paid from wallet"
                      paise={-Number(order.walletAppliedPaise)}
                      color={colors.leafDeep}
                    />
                  ) : null}
                  {/* A cash order settles at the door, so the gateway line is always ₹0 — printing
                      "Paid via Razorpay ₹0" under a ₹520 total read as though nothing was owed. */}
                  {/* And a card order says "paid" only when something was: "To pay" while it waits
                      for its payment, and no row at all when the wallet covered it (lib/bill.js). */}
                  {payRow ? <Row label={payRow.label} paise={payRow.paise} /> : null}
                  <View style={[styles.row, { marginTop: 4 }]}>
                    <Text variant="bodyMedium">Total</Text>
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
                  title="Download invoice"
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
                  title="Add items to this order"
                  variant="glass"
                  onPress={() => addSheet.current?.present()}
                  icon={<Plus size={18} color={colors.ink} />}
                />
                <Small muted center style={{ marginTop: 8 }}>
                  {untilClock
                    ? `You can add or remove items until ${untilClock} tonight.`
                    : 'You can keep adding until this delivery window closes.'}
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
                  title={order.canCancel ? 'Cancel order' : 'Request cancellation'}
                  variant="danger"
                  onPress={confirmCancel}
                  loading={cancelling}
                />
                <Small muted center style={{ marginTop: 8 }}>
                  {order.canCancel
                    ? untilClock
                      ? `Free to cancel until ${untilClock}.`
                      : 'Free to cancel until the cut-off.'
                    : order.status === 'CONFIRMED'
                      ? 'Past the cut-off — our team will review your request.'
                      : 'Already being packed — our team will review your request.'}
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
                  <Label style={{ color: colors.leafDeep }}>Cancellation under review</Label>
                  <Small muted style={{ marginTop: 6 }}>
                    Our team is reviewing your cancellation request. You’ll get a message the moment
                    it’s confirmed — no charge until then.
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
                <Label style={{ color: colors.leafDeep }}>Left at your door</Label>
                <Image
                  source={{ uri: order.doorPhoto }}
                  style={{ width: '100%', height: 220, borderRadius: 12, marginTop: 10 }}
                  resizeMode="cover"
                  accessibilityLabel="Photo of your bag at the door"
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
                      title: 'Sent to the team',
                      message: 'We review every photo and come back to you.',
                      tone: 'success',
                    }),
                  );
                  refetch();
                }}
              />
            ) : null}

            {(order.issues || []).length ? (
              <Animated.View entering={FadeInDown.duration(320)} style={{ marginTop: 20 }}>
                <Label style={{ marginBottom: 8 }}>What you reported</Label>
                {order.issues.map((iss) => (
                  <Glass key={iss.id} radius={radius.lg} innerStyle={styles.issueCard}>
                    <Small muted>
                      {new Date(iss.createdAt).toLocaleDateString('en-IN', {
                        day: 'numeric',
                        month: 'short',
                      })}
                      {' · '}
                      {issueStatusLabel(iss.status)}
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
                  title="Reorder these items"
                  variant="accent"
                  onPress={reorder}
                  loading={reordering}
                  icon={<RotateCcw size={18} color={colors.ink} />}
                />
                <Small muted center style={{ marginTop: 8 }}>
                  Adds the same items to your basket at today&apos;s prices.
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
