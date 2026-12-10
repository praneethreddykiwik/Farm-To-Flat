import React from 'react';
import { StyleSheet, View } from 'react-native';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Gift,
  RotateCcw,
  SlidersHorizontal,
} from 'lucide-react-native';
import { Money, Small, Text } from '../ui';
import { colors } from '../theme';
import { ledgerRowText } from '../lib/ledger';
import { useSelector } from 'react-redux';
import { selectLanguage } from '../features/ui/uiSlice';
import { t } from '../lib/i18n';

// Icons and colours only — the words, and the guards for an entry with no date, reference or
// running balance, are in lib/ledger.js (pure, unit-tested). `label` is the same word as a
// translation key, used when the entry carries no note of its own.
const SOURCE = {
  TOPUP: { label: 'buyLedgerTopup', Icon: ArrowDownLeft, bg: colors.leafSoft, fg: colors.leafDeep },
  ORDER: { label: 'buyOrderLabel', Icon: ArrowUpRight, bg: colors.butter, fg: '#6B4E00' },
  REFUND: { label: 'buyLedgerRefund', Icon: RotateCcw, bg: colors.sky, fg: '#1E4E7A' },
  ADJUSTMENT: {
    label: 'buyLedgerAdjustment',
    Icon: SlidersHorizontal,
    bg: colors.lilac,
    fg: '#4A3A7A',
  },
  REFERRAL: { label: 'walInviteReward', Icon: Gift, bg: colors.leafSoft, fg: colors.leafDeep },
};

/** @param {{ entry: any }} props */
export function LedgerRow({ entry }) {
  const lang = useSelector(selectLanguage);
  const row = ledgerRowText(entry);
  const s = SOURCE[row.sourceKey];
  const credit = entry.direction === 'CREDIT';
  return (
    <View style={styles.row}>
      <View style={[styles.icon, { backgroundColor: s.bg }]}>
        <s.Icon size={18} color={s.fg} strokeWidth={2.2} />
      </View>
      <View style={{ flex: 1 }}>
        <Text variant="bodyMedium">{entry?.note || t(s.label, lang)}</Text>
        {row.meta ? <Small muted>{row.meta}</Small> : null}
      </View>
      <View style={{ alignItems: 'flex-end' }}>
        <Money
          paise={credit ? entry.amountPaise : -Number(entry.amountPaise)}
          sign
          variant="bodyMedium"
          color={credit ? colors.leafDeep : colors.ink}
        />
        {/* Same formatter as every other amount: ₹1,500, and paise kept (was "₹1500", rounded).
            Left out altogether when the entry carries no running balance — never "bal ₹0". */}
        {row.balance ? (
          <Small muted style={{ fontSize: 11 }}>
            {t('walBal', lang, { amount: row.balance })}
          </Small>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.hairline,
  },
  icon: { width: 40, height: 40, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
});
