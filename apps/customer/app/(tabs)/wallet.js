import React, { useRef, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { useDispatch, useSelector } from 'react-redux';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { Plus, Wallet as WalletIcon } from 'lucide-react-native';
import {
  Ambient,
  Button,
  Display,
  EmptyState,
  Glass,
  Label,
  Money,
  Pressy,
  Sheet,
  Skeleton,
  Small,
  Text,
} from '../../src/ui';
import { LedgerRow } from '../../src/components/LedgerRow';
import { PaymentSimulator } from '../../src/components/PaymentSimulator';
import { CartBar } from '../../src/components/CartBar';
import {
  useCreateTopupMutation,
  useGetWalletQuery,
  useVerifyPaymentMutation,
  useReleasePaymentMutation,
} from '../../src/api/api';
import { selectLanguage, showToast } from '../../src/features/ui/uiSlice';
import { t } from '../../src/lib/i18n';
import { colors, fonts, radius } from '../../src/theme';
import { formatPaise } from '../../src/lib/money';
import { classifyGatewayError, openRazorpay, paymentPathFor } from '../../src/lib/razorpay';
import { outcomeAfterSheetError } from '../../src/lib/paymentRelease';
import { statementHeading } from '../../src/lib/ledger';
import { haptic } from '../../src/lib/haptics';
import { notifyLocal } from '../../src/lib/notifications';

export default function Wallet() {
  const lang = useSelector(selectLanguage);
  const insets = useSafeAreaInsets();
  const dispatch = useDispatch();
  const { data, isLoading, isFetching, isError, refetch } = useGetWalletQuery();
  // The wallet could not be fetched and there is nothing older to show. This used to fall through
  // to a ₹0 balance over "No movements yet" — the worst thing to tell someone about their money.
  const failed = isError && !data;
  const [createTopup, { isLoading: creating }] = useCreateTopupMutation();
  const [verifyPayment] = useVerifyPaymentMutation();
  const [releasePayment] = useReleasePaymentMutation();
  const [amount, setAmount] = useState(null);
  const [intent, setIntent] = useState(null);
  const topupSheet = useRef(null);
  const simSheet = useRef(null);
  // Only the amounts the server offers: it refuses any other, so a made-up list shown before the
  // wallet had loaded offered amounts that could then be turned down.
  const denominations = data?.denominationsPaise || [];

  const settle = async (paymentId, result) => {
    try {
      const res = await verifyPayment({
        paymentId,
        razorpayPaymentId: result.paymentId,
        // The signature and gateway order id are what PROVE this payment. Sending only the payment
        // id makes the server verify a signature it was never given, which fails every real
        // top-up — the money leaves the customer's account and the wallet is never credited.
        razorpayOrderId: result.razorpayOrderId,
        razorpaySignature: result.signature,
        success: result.success,
      }).unwrap();
      if (result.success) {
        haptic.success();
        // Say the balance only when the server sent one. When the payment gateway's own message
        // reaches the server first, an older server answers without it, and "no balance" was
        // printed as "₹0" straight after a ₹500 top-up (tracker 4 Dec 2026, #6).
        const known = res?.walletBalancePaise != null;
        const balance = known ? formatPaise(res.walletBalancePaise) : '';
        dispatch(
          showToast({
            title: t('walToppedUp', lang),
            message: known
              ? t('walBalanceIs', lang, { amount: balance })
              : t('walMoneyAdded', lang),
            tone: 'success',
          }),
        );
        notifyLocal(
          t('walCredited', lang),
          known ? t('walCreditedBody', lang, { amount: balance }) : t('walTopupAdded', lang),
        );
      } else {
        dispatch(
          showToast({
            title: t('walNotCompleted', lang),
            message: t('walNothingCharged', lang),
            tone: 'error',
          }),
        );
      }
    } catch (e) {
      dispatch(showToast({ title: e?.message || t('walConfirmFail', lang), tone: 'error' }));
    } finally {
      setIntent(null);
      simSheet.current?.dismiss();
      refetch();
    }
  };

  const startTopup = async () => {
    if (!amount) return;
    try {
      const res = await createTopup(amount).unwrap();
      topupSheet.current?.dismiss();
      const pi = res.paymentIntent;
      setIntent(pi);
      // Review #46 (21 Nov 2026): this fell through to the simulated sheet whenever the SDK was
      // missing — in a production build too — and opened the SDK without a gateway order. The
      // shared rule (lib/paymentPath.js) allows the simulator in development/mocks only.
      const path = paymentPathFor(pi);
      if (path === 'native') {
        try {
          const r = await openRazorpay(pi);
          await settle(pi.paymentId, {
            success: true,
            paymentId: r.razorpay_payment_id,
            razorpayOrderId: r.razorpay_order_id,
            signature: r.razorpay_signature,
          });
        } catch (gatewayError) {
          // Same rule as checkout (review #3): only a payment the customer backed out of, or the
          // bank declined, is reported as not made. A connection that dropped mid-payment may have
          // taken the money — telling the server "failed" and the customer "nothing was charged"
          // was wrong on both counts. The server settles it from the gateway's own record.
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
                message: t('walCheckingBody', lang),
                tone: 'neutral',
              }),
            );
            refetch();
            return;
          }
          await settle(pi.paymentId, { success: false });
        }
      } else if (path === 'simulated') {
        setTimeout(() => simSheet.current?.present(), 250);
      } else {
        haptic.error();
        setIntent(null);
        dispatch(
          showToast({
            title: t('walStartFail', lang),
            message: t('walTryAgain', lang),
            tone: 'error',
          }),
        );
      }
    } catch (e) {
      dispatch(showToast({ title: e?.message || t('walTopupFail', lang), tone: 'error' }));
    }
  };

  return (
    <View style={styles.root}>
      <Ambient />
      <ScrollView
        contentContainerStyle={{
          paddingTop: insets.top + 12,
          paddingHorizontal: 20,
          paddingBottom: 200,
        }}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={isFetching && !!data}
            onRefresh={refetch}
            tintColor={colors.leaf}
          />
        }
      >
        <Display>{t('wallet', lang)}</Display>
        <Small muted style={{ marginTop: 4, marginBottom: 20 }}>
          {t('walSub', lang)}
        </Small>

        <Animated.View entering={FadeInDown.duration(420).springify().damping(18)}>
          <View style={styles.card}>
            <LinearGradient
              colors={['#0B1510', '#14382A', '#1E7A4C']}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={StyleSheet.absoluteFill}
            />
            <View style={styles.orb} />
            <View style={{ padding: 22 }}>
              <View style={styles.cardTop}>
                <Label style={{ color: 'rgba(243,245,239,0.6)' }}>{t('walBalance', lang)}</Label>
                <WalletIcon size={20} color={colors.sprout} />
              </View>
              {isLoading ? (
                <Skeleton
                  width={160}
                  height={40}
                  style={{ marginTop: 10, backgroundColor: 'rgba(255,255,255,0.15)' }}
                />
              ) : failed ? (
                <Text variant="h3" color={colors.inkOnDark} style={{ marginTop: 10 }}>
                  {t('walBalanceFailed', lang)}
                </Text>
              ) : (
                <Money
                  paise={data?.balancePaise || 0}
                  animated
                  variant="hero"
                  color={colors.inkOnDark}
                  style={{ marginTop: 8 }}
                />
              )}
              <Small color="rgba(243,245,239,0.65)" style={{ marginTop: 8 }}>
                {t('walAuto', lang)}
              </Small>
              <View style={{ marginTop: 18 }}>
                <Button
                  title={t('walAddMoney', lang)}
                  variant="accent"
                  // Not until the wallet has loaded: the amounts on offer come with it.
                  disabled={!data}
                  onPress={() => topupSheet.current?.present()}
                  icon={<Plus size={18} color={colors.ink} strokeWidth={2.5} />}
                  full={false}
                  size="md"
                />
              </View>
            </View>
          </View>
        </Animated.View>

        {/* The count says this is the whole history, not just the latest movement — a single
            top-up row under the balance was read as "it only shows the last amount". */}
        <Label style={{ marginTop: 28, marginBottom: 6 }}>
          {lang === 'en'
            ? statementHeading(data?.ledger?.length)
            : `${t('walStatement', lang)}${data?.ledger?.length ? ` · ${data.ledger.length}` : ''}`}
        </Label>
        {isLoading ? (
          <View style={{ gap: 10 }}>
            <Skeleton height={64} />
            <Skeleton height={64} />
          </View>
        ) : failed ? (
          <EmptyState
            title={t('walLoadFailed', lang)}
            message={t('walLoadFailedBody', lang)}
            action={{ title: t('tryAgain', lang), onPress: refetch }}
          />
        ) : (data?.ledger || []).length === 0 ? (
          <EmptyState title={t('walEmptyTitle', lang)} message={t('walEmptyBody', lang)} />
        ) : (
          <Glass radius={radius.lg} innerStyle={{ paddingHorizontal: 16 }}>
            {data.ledger.map((e) => (
              <LedgerRow key={e.id} entry={e} />
            ))}
          </Glass>
        )}
      </ScrollView>

      <Sheet ref={topupSheet} title={t('walAddMoney', lang)} subtitle={t('walSheetSub', lang)}>
        <View style={styles.denoms}>
          {denominations.map((d) => {
            const active = amount === d;
            return (
              <Pressy
                key={d}
                onPress={() => setAmount(d)}
                haptics="select"
                style={{ width: '48%' }}
              >
                <Glass
                  radius={radius.lg}
                  elevated={active}
                  innerStyle={[styles.denom, active && styles.denomActive]}
                >
                  <Text
                    style={{
                      fontFamily: fonts.display,
                      fontSize: 24,
                      lineHeight: 28,
                      color: active ? colors.sprout : colors.ink,
                    }}
                  >
                    {formatPaise(d)}
                  </Text>
                  <Small color={active ? 'rgba(243,245,239,0.7)' : colors.ink3}>
                    {Number(d) >= 500000
                      ? t('walTwoMonths', lang)
                      : Number(d) >= 200000
                        ? t('walMonth', lang)
                        : Number(d) >= 100000
                          ? t('walTwoWeeks', lang)
                          : t('walOneBasket', lang)}
                  </Small>
                </Glass>
              </Pressy>
            );
          })}
        </View>
        <Button
          title={amount ? t('walAdd', lang, { amount: formatPaise(amount) }) : t('walChoose', lang)}
          onPress={startTopup}
          disabled={!amount}
          loading={creating}
          style={{ marginTop: 18 }}
        />
        <Small muted center style={{ marginTop: 10 }}>
          {t('buyWalletCreditNote', lang)}
        </Small>
      </Sheet>

      <PaymentSimulator
        ref={simSheet}
        intent={intent}
        onResult={(r) => intent && settle(intent.paymentId, r)}
      />
      <CartBar />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  card: { borderRadius: radius.xl, overflow: 'hidden' },
  orb: {
    position: 'absolute',
    right: -50,
    top: -50,
    width: 200,
    height: 200,
    borderRadius: 100,
    backgroundColor: 'rgba(205,245,106,0.12)',
  },
  cardTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  denoms: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between' },
  denom: { padding: 16 },
  denomActive: { backgroundColor: colors.night },
});
