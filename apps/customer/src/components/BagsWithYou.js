/**
 * "Our bags with you: 2 — please hand them back at your next delivery" (Rapture7 App Build List
 * row 4). Orders go out in a reusable bag; the driver counts what was handed over and what came
 * back at the door, and this is the household's own count (GET /me/bags — only theirs).
 *
 * Shown on Home and on a delivered order, only when the count is above zero and the business has
 * bags switched on. The ✕ hides it until the count changes (another delivery, or bags given back),
 * so it never nags about the same number twice.
 */
import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSelector } from 'react-redux';
import { ShoppingBag, X } from 'lucide-react-native';
import { Glass, Small, Text } from '../ui';
import { useGetMyBagsQuery } from '../api/api';
import { selectLanguage } from '../features/ui/uiSlice';
import { t } from '../lib/i18n';
import { KV_KEYS, kv } from '../lib/kv';
import { shouldShowBags } from '../lib/bags';
import { colors, radius } from '../theme';

export function BagsWithYou({ style }) {
  const lang = useSelector(selectLanguage);
  const { data } = useGetMyBagsQuery();
  const [dismissedAt, setDismissedAt] = useState(() => kv.getJSON(KV_KEYS.bagsDismissed)?.n);
  if (!shouldShowBags(data, dismissedAt)) return null;
  const n = Number(data.withYou);
  const close = () => {
    kv.setJSON(KV_KEYS.bagsDismissed, { n });
    setDismissedAt(n);
  };
  return (
    <View style={style}>
      <Glass radius={radius.lg} innerStyle={styles.row}>
        <ShoppingBag size={18} color={colors.leafDeep} />
        <View style={{ flex: 1 }}>
          <Text variant="smallMedium">{t('bagsWithYouTitle', lang, { n })}</Text>
          <Small muted>{t('bagsWithYouBody', lang)}</Small>
        </View>
        <Pressable
          onPress={close}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel={t('bagsWithYouClose', lang)}
        >
          <X size={16} color={colors.ink3} />
        </Pressable>
      </Glass>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
});
