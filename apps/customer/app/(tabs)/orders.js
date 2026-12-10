import React, { useMemo } from 'react';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { ChevronRight, PackageOpen } from 'lucide-react-native';
import {
  Ambient,
  Display,
  EmptyState,
  Glass,
  Label,
  Money,
  Mono,
  ProductImage,
  Pressy,
  Skeleton,
  Small,
  StatusPill,
  Text,
} from '../../src/ui';
import { CartBar } from '../../src/components/CartBar';
import { useGetOrdersQuery } from '../../src/api/api';
import { colors, motion, radius } from '../../src/theme';
import { arrivalWords, formatDateShort, windowLabel } from '../../src/lib/dates';
import { STEP_KEYS, isLiveStatus, liveStep, orderListRows } from '../../src/lib/liveOrder';
import { orderStatusLabel } from '../../src/lib/orderStatus';
import { selectLanguage } from '../../src/features/ui/uiSlice';
import { productLabel, t } from '../../src/lib/i18n';
import { useSelector } from 'react-redux';

export default function Orders() {
  const lang = useSelector(selectLanguage);
  const insets = useSafeAreaInsets();
  const router = useRouter();
  // Keep the list live so status changes from the ops board appear without a manual pull-to-refresh.
  const { data, isLoading, isFetching, isError, refetch } = useGetOrdersQuery(undefined, {
    pollingInterval: 15000,
    refetchOnFocus: true,
    refetchOnReconnect: true,
  });
  // Whatever is still moving goes first, under its own heading; the rest is history. Flat rows for
  // a FlatList, so only what is on screen is drawn — the history is unbounded (review #48).
  const rows = useMemo(() => orderListRows(data?.orders), [data?.orders]);

  return (
    <View style={styles.root}>
      <Ambient />
      <FlatList
        data={isLoading ? [] : rows}
        keyExtractor={(r) => r.key}
        renderItem={({ item: r, index }) =>
          r.kind === 'label' ? (
            <Label style={{ marginTop: index ? 14 : 0, marginBottom: 12 }}>
              {r.textKey ? t(r.textKey, lang) : r.text}
            </Label>
          ) : (
            <View style={{ marginBottom: 12 }}>
              <OrderCard order={r.order} index={r.index} lang={lang} />
            </View>
          )
        }
        contentContainerStyle={{
          paddingTop: insets.top + 12,
          paddingHorizontal: 20,
          paddingBottom: 200,
        }}
        showsVerticalScrollIndicator={false}
        initialNumToRender={8}
        windowSize={7}
        refreshControl={
          <RefreshControl
            refreshing={isFetching && !!data}
            onRefresh={refetch}
            tintColor={colors.leaf}
          />
        }
        ListHeaderComponent={
          <>
            <Display>{t('ordTitle', lang)}</Display>
            <Small muted style={{ marginTop: 4, marginBottom: 20 }}>
              {t('ordSub', lang)}
            </Small>
          </>
        }
        ListEmptyComponent={
          isLoading ? (
            <View style={{ gap: 12 }}>
              <Skeleton height={112} radius={radius.lg} />
              <Skeleton height={112} radius={radius.lg} />
            </View>
          ) : isError && !data ? (
            // The list could not be fetched. Saying "No orders yet" here told a customer with
            // orders on the way that they had none.
            <EmptyState
              icon={<PackageOpen size={30} color={colors.ink2} />}
              title="Couldn’t load your orders"
              message="Your orders are safe. Check your connection and try again."
              action={{ title: 'Try again', onPress: refetch }}
            />
          ) : (
            <EmptyState
              icon={<PackageOpen size={30} color={colors.ink2} />}
              title={t('ordEmptyTitle', lang)}
              message={t('ordEmptyBody', lang)}
              action={{ title: t('ordBrowse', lang), onPress: () => router.push('/(tabs)') }}
            />
          )
        }
      />
      <CartBar />
    </View>
  );
}

/**
 * One order. What is in it, as the photos of the first few things; when it comes; what it cost.
 * An order still moving also shows how far along it is, on the same four steps as the live card
 * on Home, and when it arrives in words.
 */
function OrderCard({ order: o, index, lang }) {
  const router = useRouter();
  const moving = isLiveStatus(o.status);
  const step = liveStep(o.status);
  const shown = o.items.slice(0, 4);
  const more = o.items.length - shown.length;
  const count = t(o.items.length === 1 ? 'ordItemOne' : 'ordItemMany', lang, { n: o.items.length });
  return (
    <Animated.View
      // Only the first screenful slides in. In a virtualised list the rest mount as they scroll
      // into view, and a delayed entrance there reads as lag.
      entering={
        index < 8
          ? FadeInDown.delay(Math.min(index, 6) * motion.stagger)
              .duration(360)
              .springify()
              .damping(18)
          : undefined
      }
    >
      <Pressy
        onPress={() => router.push({ pathname: '/order/[id]', params: { id: o.id } })}
        haptics="soft"
        scale={0.985}
        accessibilityLabel={t('ordA11y', lang, {
          number: o.orderNumber,
          items: t('ordItemMany', lang, { n: o.items.length }),
          status: STATUS_WORD[o.status]
            ? t(`ordWord_${o.status}`, lang)
            : orderStatusLabel(o.status).toLowerCase(),
        })}
      >
        <Glass radius={radius.lg} innerStyle={styles.card}>
          <View style={styles.top}>
            <StatusPill status={o.status} lang={lang} />
            <Mono muted style={{ fontSize: 12 }}>
              {o.orderNumber}
            </Mono>
          </View>
          <View style={styles.mid}>
            <View style={{ flex: 1 }}>
              <Text variant="h3">
                {formatDateShort(o.deliveryDate)} · {windowLabel(o.window, null, lang)}
              </Text>
              <Small muted numberOfLines={1} style={{ marginTop: 2 }}>
                {o.items.map((it) => productLabel(it, lang)).join(', ')}
              </Small>
            </View>
            <ChevronRight size={20} color={colors.ink3} />
          </View>

          {moving ? (
            <View style={styles.track}>
              <View style={styles.bars}>
                {STEP_KEYS.map((label, i) => (
                  <View key={label} style={[styles.bar, i < step && styles.barOn]} />
                ))}
              </View>
              <Small color={colors.leafDeep} style={{ marginTop: 6 }}>
                {t('ordArrives', lang, {
                  step: t(STEP_KEYS[step - 1], lang),
                  when: arrivalWords(o.deliveryDate, windowLabel(o.window, null, lang), lang),
                })}
              </Small>
            </View>
          ) : null}

          <View style={styles.bottom}>
            <View style={styles.stack}>
              {shown.map((it, i) => (
                <View
                  key={it.id || i}
                  style={[styles.thumb, { marginLeft: i ? -10 : 0, zIndex: 10 - i }]}
                >
                  <ProductImage
                    uri={it.image}
                    tint={it.tint}
                    name={productLabel(it, lang)}
                    size={30}
                    radius={15}
                    recyclingKey={it.productId}
                  />
                </View>
              ))}
              {more > 0 ? (
                <View style={[styles.thumb, styles.more, { marginLeft: -10 }]}>
                  <Small style={{ fontSize: 10.5 }} color={colors.ink2}>
                    +{more}
                  </Small>
                </View>
              ) : null}
              <Small muted numberOfLines={1} style={{ marginLeft: 10, flexShrink: 1 }}>
                {count}
                {o.couponCode ? ` · ${o.couponCode}` : ''}
              </Small>
            </View>
            <Money paise={o.totalPaise} variant="bodyMedium" style={{ flexShrink: 0 }} />
          </View>
        </Glass>
      </Pressy>
    </Animated.View>
  );
}

const STATUS_WORD = {
  CONFIRMED: 'confirmed',
  PACKING: 'being packed',
  OUT_FOR_DELIVERY: 'on its way',
  DELIVERED: 'delivered',
  CANCELLED: 'cancelled',
  PENDING_PAYMENT: 'awaiting payment',
  PAYMENT_FAILED: 'payment failed',
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  card: { padding: 16 },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  mid: { flexDirection: 'row', alignItems: 'center', marginTop: 12, gap: 10 },
  track: { marginTop: 14 },
  bars: { flexDirection: 'row', gap: 4 },
  bar: { flex: 1, height: 4, borderRadius: 2, backgroundColor: colors.hairline },
  barOn: { backgroundColor: colors.leaf },
  stack: { flexDirection: 'row', alignItems: 'center', flex: 1, marginRight: 10 },
  thumb: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 2,
    borderColor: colors.canvas,
    backgroundColor: colors.canvas,
    overflow: 'hidden',
  },
  more: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.canvasDeep },
  bottom: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.hairline,
  },
});
