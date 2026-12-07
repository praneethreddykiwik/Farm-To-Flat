import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Text } from './Text';
import { colors, radius } from '../theme';
import { t } from '../lib/i18n';
import { orderStatusLabel } from '../lib/orderStatus';

// The words live in lib/orderStatus.js (pure, unit-tested against the server's statuses); this
// table only adds the colours. The packing key was "PACKED" while the server says "PACKING", so an
// order being packed printed the raw code — and anything unknown now reads as words, not a code.
export const ORDER_STATUS = {
  PENDING_PAYMENT: { bg: colors.amberSoft, fg: '#8A5B00' },
  PAYMENT_FAILED: { bg: colors.tomatoSoft, fg: colors.tomato },
  CONFIRMED: { bg: colors.leafSoft, fg: colors.leafDeep },
  PACKING: { bg: colors.sky, fg: '#1E4E7A' },
  OUT_FOR_DELIVERY: { bg: colors.butter, fg: '#6B4E00' },
  DELIVERED: { bg: colors.night, fg: colors.sprout },
  CANCELLED: { bg: 'rgba(14,27,20,0.08)', fg: colors.ink3 },
};

/**
 * `lang` is optional: without it (or in English) the pill reads the words in lib/orderStatus.js.
 * @param {{ status: string, style?: any, lang?: string }} props
 */
export function StatusPill({ status, style, lang }) {
  const s = ORDER_STATUS[status] || { bg: colors.canvasDeep, fg: colors.ink2 };
  // A status with no translation keeps the English label rather than showing a key.
  const key = `ordPill_${status}`;
  const local = lang && lang !== 'en' ? t(key, lang) : key;
  const label = String(local === key ? orderStatusLabel(status) : local).toUpperCase();
  return (
    <View style={[styles.pill, { backgroundColor: s.bg }, style]}>
      <View style={[styles.dot, { backgroundColor: s.fg }]} />
      <Text variant="micro" color={s.fg} style={{ letterSpacing: 0.6 }}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    height: 26,
    borderRadius: radius.pill,
    alignSelf: 'flex-start',
  },
  dot: { width: 6, height: 6, borderRadius: 3 },
});
