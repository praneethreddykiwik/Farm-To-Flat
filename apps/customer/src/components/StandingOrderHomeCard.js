import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useDispatch, useSelector } from 'react-redux';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { Repeat } from 'lucide-react-native';
import { Button, Glass, Pressy, Small, Text } from '../ui';
import { useGetCartQuery, useGetStandingOrderQuery, useSetCartItemMutation } from '../api/api';
import { selectLanguage, showToast } from '../features/ui/uiSlice';
import { t } from '../lib/i18n';
import { haptic } from '../lib/haptics';
import { colors, radius } from '../theme';

/**
 * "Your weekly basket" on Home — shown only when a standing order is due tomorrow. One tap fills the
 * basket from the recurring list (reconciling it to exactly those items, like the planner's confirm
 * card) and drops the customer in the basket to confirm. Nothing is ordered automatically.
 */
export function StandingOrderHomeCard({ style }) {
  const lang = useSelector(selectLanguage);
  const router = useRouter();
  const dispatch = useDispatch();
  const { data } = useGetStandingOrderQuery();
  const cart = useGetCartQuery();
  const [setCartItem] = useSetCartItemMutation();
  const [busy, setBusy] = useState(false);

  const so = data?.standingOrder;
  const items = data?.preview?.items || [];
  // Only when it is genuinely due tomorrow and still has orderable items — otherwise it is noise.
  if (!so || !data?.appliesTomorrow || items.length === 0) return null;

  const fill = async () => {
    setBusy(true);
    try {
      const keep = new Set(items.map((i) => i.productId));
      for (const i of items)
        await setCartItem({ productId: i.productId, quantity: String(i.quantity) }).unwrap();
      // Reconcile: anything already in the basket that is not part of the standing order goes, so
      // the customer sees exactly their weekly basket and nothing is slipped into the bill.
      const current = await cart.refetch().unwrap();
      for (const it of current?.cart?.items || [])
        if (!keep.has(it.productId))
          await setCartItem({ productId: it.productId, quantity: '0' }).unwrap();
      haptic.success();
      dispatch(showToast({ title: t('soFilled', lang), tone: 'success' }));
      router.push('/cart');
    } catch (e) {
      haptic.error();
      dispatch(showToast({ title: e?.data?.message || t('soFillFailed', lang), tone: 'error' }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Animated.View entering={FadeInDown.duration(320)} style={style}>
      <Glass radius={radius.lg} innerStyle={styles.card}>
        <View style={styles.head}>
          <View style={styles.icon}>
            <Repeat size={18} color={colors.leafDeep} />
          </View>
          <View style={{ flex: 1 }}>
            <Text variant="smallMedium">{t('soCardTitle', lang)}</Text>
            <Small muted numberOfLines={2}>
              {t('soCardDueTomorrow', lang)}
            </Small>
          </View>
          <Pressy
            onPress={() => router.push('/standing-order')}
            haptics="select"
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={t('soManage', lang)}
          >
            <Small color={colors.leafDeep}>{t('soManage', lang)}</Small>
          </Pressy>
        </View>
        <Button
          title={busy ? t('soFilling', lang) : t('soFillBasket', lang)}
          variant="accent"
          size="sm"
          loading={busy}
          onPress={fill}
          style={{ marginTop: 12 }}
        />
      </Glass>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  card: { padding: 14 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  icon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.sprout,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
