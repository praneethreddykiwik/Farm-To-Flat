import React, { useCallback, useMemo, useState } from 'react';
import {
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSelector } from 'react-redux';
import { StaffHeader } from '../../src/components/StaffHeader';
import { colors, fonts } from '../../src/theme';
import { adminApi } from '../../src/lib/adminApi';
import { useStaffRefresh } from '../../src/hooks/useStaffRefresh';
import { selectEffectiveRole } from '../../src/features/role/roleSlice';
import { selectLanguage } from '../../src/features/ui/uiSlice';
import { t } from '../../src/lib/i18n';

// Paise always shown as two digits: "₹717.1" for ₹717.10 read as a different amount.
const inr = (paise) => {
  const n = Number(paise) / 100;
  return `₹${n.toLocaleString('en-IN', Number.isInteger(n) ? {} : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};
const cap = (s) =>
  String(s)
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());

// Short unit label for an order line, e.g. "2 kg", "1 bunch".
const UNIT = { KG: 'kg', BUNCH: 'bunch', PIECE: 'pc', DOZEN: 'dozen', PACK: 'pack' };
const qtyLabel = (it) => `${it.quantity} ${UNIT[it.unit] || String(it.unit || '').toLowerCase()}`.trim();

// Delivery date "2026-09-15" → "Mon 15 Sep" (dates come as plain ISO day strings).
const fmtDate = (iso) => {
  if (!iso) return null;
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
};

// Local day as a plain ISO string "2026-12-21" (delivery dates are stored the same way).
const todayISO = () => new Date().toLocaleDateString('en-CA');
const addDaysISO = (iso, n) => {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + n);
  return d.toLocaleDateString('en-CA');
};

// Day-wise filters over the DELIVERY date, built fresh each render so "today" is honest. Keys are
// string-table KEYs. "This week" runs from today to the coming Sunday.
function buildDayFilters(today) {
  const dow = new Date(`${today}T00:00:00`).getDay(); // 0 = Sun … 6 = Sat
  const weekEnd = addDaysISO(today, (7 - dow) % 7);
  const tomorrow = addDaysISO(today, 1);
  const on = (o) => o.deliveryDate || '';
  return [
    { key: 'allDays', label: 'staffDayAll', match: () => true },
    { key: 'today', label: 'staffDayToday', match: (o) => on(o) === today },
    { key: 'tomorrow', label: 'staffDayTomorrow', match: (o) => on(o) === tomorrow },
    { key: 'week', label: 'staffDayWeek', match: (o) => on(o) >= today && on(o) <= weekEnd },
    { key: 'earlier', label: 'staffDayEarlier', match: (o) => !!on(o) && on(o) < today },
  ];
}

// Badge look per order status — mirrors the web Orders panel. `label` is a KEY into the string
// table, read in the staff member's language at render time.
const STATUS = {
  CONFIRMED: { label: 'ordPill_CONFIRMED', tint: colors.leafSoft, fg: colors.leafDeep },
  PACKING: { label: 'ordPill_PACKING', tint: '#d9ecfb', fg: '#1c5a8a' },
  OUT_FOR_DELIVERY: { label: 'staffOutForDelivery', tint: '#ece4fb', fg: '#6a3fb0' },
  DELIVERED: { label: 'ordPill_DELIVERED', tint: 'rgba(14,27,20,0.06)', fg: colors.ink2 },
  CANCELLED: { label: 'ordPill_CANCELLED', tint: '#fbe4e4', fg: '#b0322f' },
  PENDING_PAYMENT: { label: 'staffOrdPendingPayment', tint: '#fdf1d6', fg: '#8a6a1c' },
  PAYMENT_FAILED: { label: 'ordPill_PAYMENT_FAILED', tint: '#fbe4e4', fg: '#b0322f' },
};

// The filter chips, in the same order as the web panel. `label` is a string-table KEY here too.
const FILTERS = [
  { key: 'all', label: 'staffAll', match: () => true },
  { key: 'CONFIRMED', label: 'ordPill_CONFIRMED', match: (o) => o.status === 'CONFIRMED' },
  { key: 'PACKING', label: 'ordPill_PACKING', match: (o) => o.status === 'PACKING' },
  {
    key: 'OUT_FOR_DELIVERY',
    label: 'staffOutForDelivery',
    match: (o) => o.status === 'OUT_FOR_DELIVERY',
  },
  {
    key: 'PENDING_PAYMENT',
    label: 'staffOrdPending',
    match: (o) => o.status === 'PENDING_PAYMENT',
  },
  { key: 'DELIVERED', label: 'ordPill_DELIVERED', match: (o) => o.status === 'DELIVERED' },
  { key: 'CANCELLED', label: 'ordPill_CANCELLED', match: (o) => o.status === 'CANCELLED' },
];

export default function StaffOrders() {
  const role = useSelector(selectEffectiveRole);
  const lang = useSelector(selectLanguage);
  const [orders, setOrders] = useState(null);
  const [error, setError] = useState(null);
  const [filter, setFilter] = useState('all');
  const [dayFilter, setDayFilter] = useState('allDays');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(null);

  const dayFilters = useMemo(() => buildDayFilters(todayISO()), []);

  const load = useCallback(() => {
    setError(null);
    return adminApi
      .orders()
      .then((d) => setOrders(d.orders || []))
      .catch((e) => setError(e.message || t('staffOrdLoadFailed', lang)));
  }, [lang]);
  const { refreshing, onRefresh } = useStaffRefresh(load);

  // The day filter narrows the pool first, so the status chips count what's on that day.
  const dayMatch = useMemo(
    () => (dayFilters.find((x) => x.key === dayFilter) || dayFilters[0]).match,
    [dayFilters, dayFilter],
  );
  const inDay = useMemo(() => (orders || []).filter(dayMatch), [orders, dayMatch]);

  const counts = useMemo(() => {
    const c = {};
    FILTERS.forEach((f) => (c[f.key] = 0));
    inDay.forEach((o) => {
      c.all += 1;
      FILTERS.forEach((f) => {
        if (f.key !== 'all' && f.match(o)) c[f.key] += 1;
      });
    });
    return c;
  }, [inDay]);

  const dayCounts = useMemo(() => {
    const c = {};
    dayFilters.forEach((f) => (c[f.key] = (orders || []).filter(f.match).length));
    return c;
  }, [orders, dayFilters]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const f = FILTERS.find((x) => x.key === filter) || FILTERS[0];
    return inDay.filter(f.match).filter((o) => {
      if (!q) return true;
      return [o.orderNumber, o.customerName, o.mobile, o.address?.flat, o.address?.communityName]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });
  }, [inDay, filter, query]);

  return (
    <View style={styles.root}>
      <StaffHeader
        title={t('staffOrders', lang)}
        subtitle={t('staffOrdSub', lang)}
        roleLabel={role.label || t('staffRoleAdmin', lang)}
      />

      <View style={styles.searchWrap}>
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder={t('staffOrdSearch', lang)}
          placeholderTextColor={colors.ink3}
          style={styles.search}
          autoCapitalize="none"
          autoCorrect={false}
        />
      </View>

      {orders ? (
        <View style={[styles.chips, styles.dayChips]}>
          {dayFilters.map((f) => (
            <Chip
              key={f.key}
              label={t(f.label, lang)}
              count={dayCounts[f.key] || 0}
              active={dayFilter === f.key}
              onPress={() => setDayFilter(f.key)}
            />
          ))}
        </View>
      ) : null}

      {orders ? (
        <View style={styles.chips}>
          {FILTERS.map((f) => (
            <Chip
              key={f.key}
              label={t(f.label, lang)}
              count={counts[f.key] || 0}
              active={filter === f.key}
              onPress={() => setFilter(f.key)}
            />
          ))}
        </View>
      ) : null}

      <ScrollView
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.leaf} />
        }
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
      >
        {error ? (
          <View style={styles.emptyBox}>
            <Text style={styles.muted}>{error}</Text>
            <Pressable onPress={load} style={styles.retry}>
              <Text style={styles.retryText}>{t('tryAgain', lang)}</Text>
            </Pressable>
          </View>
        ) : !orders ? (
          <Text style={styles.muted}>{t('staffLoading', lang)}</Text>
        ) : visible.length === 0 ? (
          <Text style={styles.muted}>{t('staffOrdNoMatch', lang)}</Text>
        ) : (
          visible.map((o) => {
            const st = STATUS[o.status] || STATUS.CONFIRMED;
            const where = [
              o.address?.communityName,
              o.address?.block && t('staffBlk', lang, { block: o.address.block }),
              o.address?.flat,
            ]
              .filter(Boolean)
              .join(' · ');
            return (
              <Pressable
                key={o.id}
                style={({ pressed }) => [styles.card, pressed && styles.cardPressed]}
                onPress={() => setSelected(o)}
              >
                <View style={styles.cardTop}>
                  <Text style={styles.orderNo}>{o.orderNumber}</Text>
                  <View style={[styles.badge, { backgroundColor: st.tint }]}>
                    <Text style={[styles.badgeText, { color: st.fg }]}>{t(st.label, lang)}</Text>
                  </View>
                </View>
                <Text style={styles.name}>{o.customerName}</Text>
                {where ? <Text style={styles.where}>{where}</Text> : null}
                <View style={styles.metaRow}>
                  <Text style={[styles.meta, { flex: 1 }]} numberOfLines={1}>
                    {fmtDate(o.deliveryDate) || '—'}
                    {o.window ? ` · ${cap(o.window)}` : ''}
                  </Text>
                  <Text style={styles.meta}>
                    {t(o.itemCount === 1 ? 'ordItemOne' : 'ordItemMany', lang, {
                      n: o.itemCount ?? '',
                    })}
                  </Text>
                  <Text style={styles.total}>{inr(o.totalPaise)}</Text>
                </View>
              </Pressable>
            );
          })
        )}
        <View style={{ height: 40 }} />
      </ScrollView>

      <OrderDetail order={selected} lang={lang} onClose={() => setSelected(null)} />
    </View>
  );
}

// Tap an order to see its full line items and the bill — read-only, matches the web order drawer.
function OrderDetail({ order, lang, onClose }) {
  const o = order;
  const st = (o && (STATUS[o.status] || STATUS.CONFIRMED)) || STATUS.CONFIRMED;
  const where =
    o &&
    [
      o.address?.communityName,
      o.address?.block && t('staffBlk', lang, { block: o.address.block }),
      o.address?.flat,
    ]
      .filter(Boolean)
      .join(' · ');
  const discount = Number(o?.couponDiscountPaise) || 0;
  const deliveryCharge = Number(o?.deliveryChargePaise) || 0;
  const codDue = Number(o?.codDuePaise) || 0;
  const payLabel =
    o?.paymentMethod === 'COD' || o?.paymentMethod === 'CASH'
      ? t('staffPayCod', lang)
      : t('staffPayPrepaid', lang);
  return (
    <Modal
      visible={!!o}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <View style={styles.sheetWrap}>
        <Pressable style={styles.scrim} onPress={onClose} />
        <View style={styles.sheet}>
          <View style={styles.sheetHandle} />
          {o ? (
            <ScrollView contentContainerStyle={styles.sheetScroll} showsVerticalScrollIndicator={false}>
              <View style={styles.sheetTop}>
                <Text style={styles.sheetOrderNo}>{o.orderNumber}</Text>
                <View style={[styles.badge, { backgroundColor: st.tint }]}>
                  <Text style={[styles.badgeText, { color: st.fg }]}>{t(st.label, lang)}</Text>
                </View>
              </View>
              <Text style={styles.sheetName}>{o.customerName}</Text>
              {o.mobile ? <Text style={styles.sheetMeta}>{o.mobile}</Text> : null}
              {where ? <Text style={styles.sheetMeta}>{where}</Text> : null}
              <Text style={styles.sheetMeta}>
                {fmtDate(o.deliveryDate) || '—'}
                {o.window ? ` · ${cap(o.window)}` : ''}
              </Text>

              <Text style={styles.sheetSection}>
                {t('items', lang)} ·{' '}
                {t(o.itemCount === 1 ? 'ordItemOne' : 'ordItemMany', lang, { n: o.itemCount ?? '' })}
              </Text>
              {(o.items || []).map((it) => (
                <View key={it.id || `${it.productId}-${it.name}`} style={styles.itemRow}>
                  <View style={{ flex: 1, paddingRight: 10 }}>
                    <Text style={styles.itemName}>{it.name}</Text>
                    <Text style={styles.itemQty}>
                      {qtyLabel(it)}
                      {it.free ? ` · ${t('staffOrdFree', lang)}` : ''}
                    </Text>
                    {it.note ? <Text style={styles.itemNote}>“{it.note}”</Text> : null}
                  </View>
                  <Text style={styles.itemTotal}>{inr(it.lineTotalPaise)}</Text>
                </View>
              ))}

              <View style={styles.billBox}>
                <BillRow label={t('subtotal', lang)} value={inr(o.subtotalPaise)} />
                {discount > 0 ? (
                  <BillRow label={t('staffOrdDiscount', lang)} value={`− ${inr(discount)}`} />
                ) : null}
                {deliveryCharge > 0 ? (
                  <BillRow label={t('delivery', lang)} value={inr(deliveryCharge)} />
                ) : null}
                <BillRow label={t('total', lang)} value={inr(o.totalPaise)} strong />
              </View>

              <View style={styles.payRow}>
                <Text style={styles.sheetMeta}>{t('staffOrdPayment', lang)}</Text>
                <Text style={styles.payValue}>{payLabel}</Text>
              </View>
              {codDue > 0 ? (
                <View style={styles.payRow}>
                  <Text style={styles.sheetMeta}>{t('staffOrdCollect', lang)}</Text>
                  <Text style={[styles.payValue, { color: colors.tomato }]}>{inr(codDue)}</Text>
                </View>
              ) : null}
              {o.deliveryNote ? (
                <View style={styles.noteBox}>
                  <Text style={styles.noteLabel}>{t('staffOrdNote', lang)}</Text>
                  <Text style={styles.noteText}>{o.deliveryNote}</Text>
                </View>
              ) : null}

              <Pressable style={styles.closeBtn} onPress={onClose}>
                <Text style={styles.closeBtnText}>{t('close', lang)}</Text>
              </Pressable>
            </ScrollView>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

function BillRow({ label, value, strong = false }) {
  return (
    <View style={styles.billRow}>
      <Text style={[styles.billLabel, strong && styles.billStrong]}>{label}</Text>
      <Text style={[styles.billValue, strong && styles.billStrong]}>{value}</Text>
    </View>
  );
}

function Chip({ label, count, active, onPress }) {
  return (
    <Pressable onPress={onPress} style={[styles.chip, active && styles.chipOn]}>
      <Text style={[styles.chipText, active && styles.chipTextOn]} numberOfLines={1}>
        {label}
      </Text>
      <View style={[styles.chipCount, active && styles.chipCountOn]}>
        <Text style={[styles.chipCountText, active && styles.chipCountTextOn]}>{count}</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  scroll: { paddingHorizontal: 20, paddingTop: 4 },
  muted: { fontFamily: fonts.body, color: colors.ink3, fontSize: 14, paddingVertical: 20 },

  searchWrap: { paddingHorizontal: 20, paddingTop: 6 },
  search: {
    backgroundColor: colors.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.hairline,
    paddingHorizontal: 16,
    paddingVertical: 12,
    fontFamily: fonts.body,
    fontSize: 14.5,
    color: colors.ink,
  },

  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 12,
    gap: 8,
  },
  dayChips: {
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.hairline,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingLeft: 14,
    paddingRight: 8,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  chipOn: { backgroundColor: colors.leafDeep, borderColor: colors.leafDeep },
  chipText: { fontFamily: fonts.bodySemi, fontSize: 13, color: colors.ink2, maxWidth: 160 },
  chipTextOn: { color: colors.white },
  chipCount: {
    minWidth: 20,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 999,
    backgroundColor: colors.canvas,
    alignItems: 'center',
  },
  chipCountOn: { backgroundColor: 'rgba(255,255,255,0.22)' },
  chipCountText: { fontFamily: fonts.bodySemi, fontSize: 11.5, color: colors.ink2 },
  chipCountTextOn: { color: colors.white },

  card: {
    backgroundColor: colors.white,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.hairline,
    padding: 14,
    marginBottom: 10,
  },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  orderNo: { fontFamily: fonts.mono, fontSize: 12, color: colors.ink3 },
  badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  badgeText: { fontFamily: fonts.bodySemi, fontSize: 11.5 },
  name: { fontFamily: fonts.bodySemi, fontSize: 15.5, color: colors.ink, marginTop: 6 },
  where: { fontFamily: fonts.body, fontSize: 12.5, color: colors.ink3, marginTop: 2 },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.hairline,
  },
  meta: { fontFamily: fonts.body, fontSize: 12.5, color: colors.ink2 },
  total: {
    fontFamily: fonts.bodySemi,
    fontSize: 14.5,
    color: colors.ink,
    marginLeft: 'auto',
    flexShrink: 0,
  },

  emptyBox: { alignItems: 'center', paddingVertical: 40, gap: 12 },
  retry: {
    backgroundColor: colors.white,
    borderRadius: 999,
    paddingHorizontal: 18,
    paddingVertical: 9,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  retryText: { fontFamily: fonts.bodyMedium, color: colors.ink, fontSize: 13 },
  cardPressed: { opacity: 0.7 },

  // ── Order detail sheet ──
  sheetWrap: { flex: 1, justifyContent: 'flex-end' },
  scrim: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(14,27,20,0.45)',
  },
  sheet: {
    backgroundColor: colors.canvas,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    maxHeight: '88%',
    paddingTop: 8,
  },
  sheetHandle: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 999,
    backgroundColor: colors.hairline,
    marginBottom: 6,
  },
  sheetScroll: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 28 },
  sheetTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  sheetOrderNo: { fontFamily: fonts.mono, fontSize: 13, color: colors.ink3 },
  sheetName: { fontFamily: fonts.bodySemi, fontSize: 19, color: colors.ink, marginTop: 8 },
  sheetMeta: { fontFamily: fonts.body, fontSize: 13, color: colors.ink3, marginTop: 2 },
  sheetSection: {
    fontFamily: fonts.bodySemi,
    fontSize: 12,
    color: colors.ink3,
    letterSpacing: 0.4,
    textTransform: 'uppercase',
    marginTop: 18,
    marginBottom: 6,
  },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.hairline,
  },
  itemName: { fontFamily: fonts.bodyMedium, fontSize: 14.5, color: colors.ink },
  itemQty: { fontFamily: fonts.body, fontSize: 12.5, color: colors.ink3, marginTop: 2 },
  itemNote: { fontFamily: fonts.body, fontSize: 12.5, color: colors.ink2, marginTop: 3, fontStyle: 'italic' },
  itemTotal: { fontFamily: fonts.bodySemi, fontSize: 14, color: colors.ink },
  billBox: {
    backgroundColor: colors.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.hairline,
    padding: 14,
    marginTop: 16,
    gap: 8,
  },
  billRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  billLabel: { fontFamily: fonts.body, fontSize: 14, color: colors.ink2 },
  billValue: { fontFamily: fonts.bodyMedium, fontSize: 14, color: colors.ink },
  billStrong: { fontFamily: fonts.bodySemi, fontSize: 16, color: colors.ink },
  payRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 14,
  },
  payValue: { fontFamily: fonts.bodySemi, fontSize: 14, color: colors.ink },
  noteBox: {
    backgroundColor: colors.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.hairline,
    padding: 14,
    marginTop: 16,
  },
  noteLabel: { fontFamily: fonts.bodySemi, fontSize: 12.5, color: colors.ink3, marginBottom: 4 },
  noteText: { fontFamily: fonts.body, fontSize: 14, color: colors.ink2, lineHeight: 20 },
  closeBtn: {
    marginTop: 22,
    backgroundColor: colors.ink,
    borderRadius: 999,
    paddingVertical: 14,
    alignItems: 'center',
  },
  closeBtnText: { fontFamily: fonts.bodySemi, fontSize: 15, color: colors.white },
});
