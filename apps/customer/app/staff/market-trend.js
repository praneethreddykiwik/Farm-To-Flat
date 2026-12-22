import React, { useCallback, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSelector } from 'react-redux';
import { StaffHeader } from '../../src/components/StaffHeader';
import { colors, fonts } from '../../src/theme';
import { adminApi } from '../../src/lib/adminApi';
import { useStaffRefresh } from '../../src/hooks/useStaffRefresh';
import { selectLanguage } from '../../src/features/ui/uiSlice';
import { t } from '../../src/lib/i18n';

const inr = (paise) => `₹${Math.round((Number(paise) || 0) / 100).toLocaleString('en-IN')}`;
const UNIT = { KG: 'kg', BUNCH: 'bunch', PIECE: 'pc', DOZEN: 'dozen', PACK: 'pack' };

const todayISO = () => new Date().toISOString().slice(0, 10);
const addDays = (iso, n) => {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
};

const RANGES = [7, 14, 30];

// A tiny bar chart of daily units, so the admin reads the shape of demand at a glance.
function Spark({ series }) {
  const bars = (series || []).slice(-14);
  const max = Math.max(1, ...bars.map((s) => s.units));
  if (!bars.length) return <View style={styles.spark} />;
  return (
    <View style={styles.spark}>
      {bars.map((s, i) => (
        <View
          key={s.date || i}
          style={[styles.sparkBar, { height: 3 + Math.round((s.units / max) * 22) }]}
        />
      ))}
    </View>
  );
}

// A rise is red (dearer), a fall is green (cheaper), flat is grey — the admin's point of view.
function Delta({ pct, lang }) {
  const p = Number(pct) || 0;
  if (!p) return <Text style={[styles.delta, { color: colors.ink3 }]}>→ 0%</Text>;
  const up = p > 0;
  return (
    <Text style={[styles.delta, { color: up ? colors.tomato : colors.leaf }]}>
      {up ? '↑' : '↓'} {Math.abs(p)}%
    </Text>
  );
}

export default function StaffMarketTrend() {
  const lang = useSelector(selectLanguage);
  const [days, setDays] = useState(14);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  const load = useCallback(() => {
    setError(null);
    const to = todayISO();
    const from = addDays(to, -(days - 1));
    return adminApi
      .marketTrend(`?from=${from}&to=${to}`)
      .then(setData)
      .catch((e) => setError(e.message || t('staffTrendLoadFailed', lang)));
  }, [days, lang]);

  const { refreshing, onRefresh } = useStaffRefresh(load);

  const selling = data?.selling || [];
  const movers = data?.movers || [];
  const empty = data && selling.length === 0 && movers.length === 0;

  return (
    <View style={styles.root}>
      <StaffHeader title={t('staffMarketTrend', lang)} subtitle={t('staffTrendSub', lang)} />
      <ScrollView
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.leaf} />
        }
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.chips}>
          {RANGES.map((r) => (
            <Pressable
              key={r}
              onPress={() => setDays(r)}
              style={[styles.chip, days === r && styles.chipOn]}
            >
              <Text style={[styles.chipText, days === r && styles.chipTextOn]}>
                {t('staffTrendDays', lang, { n: r })}
              </Text>
            </Pressable>
          ))}
        </View>

        {error ? (
          <View style={styles.emptyBox}>
            <Text style={styles.emptyText}>{error}</Text>
            <Pressable onPress={load} style={styles.retry}>
              <Text style={styles.retryText}>{t('tryAgain', lang)}</Text>
            </Pressable>
          </View>
        ) : empty ? (
          <View style={styles.emptyBox}>
            <Text style={styles.emptyText}>{t('staffTrendNoData', lang)}</Text>
          </View>
        ) : (
          <>
            <Text style={styles.sectionLabel}>{t('staffTrendSelling', lang)}</Text>
            {selling.map((p) => (
              <View key={p.id} style={styles.card}>
                <View style={{ flex: 1, paddingRight: 10 }}>
                  <Text style={styles.name}>{p.name}</Text>
                  <Text style={styles.sub}>
                    {p.units} {UNIT[p.unit] || String(p.unit || '').toLowerCase()} ·{' '}
                    {t('staffTrendSold', lang)} · {inr(p.revenuePaise)}
                  </Text>
                </View>
                <Spark series={p.series} />
              </View>
            ))}

            {movers.length ? (
              <Text style={[styles.sectionLabel, { marginTop: 22 }]}>
                {t('staffTrendMovers', lang)}
              </Text>
            ) : null}
            {movers.map((p) => (
              <View key={p.id} style={styles.card}>
                <View style={{ flex: 1, paddingRight: 10 }}>
                  <Text style={styles.name}>{p.name}</Text>
                  <View style={styles.moverRow}>
                    <Text style={styles.sub}>
                      {t('staffTrendPrice', lang)} {inr(p.priceNowPaise)}
                    </Text>
                    <Delta pct={p.priceDeltaPct} lang={lang} />
                  </View>
                  {p.costNowPaise ? (
                    <View style={styles.moverRow}>
                      <Text style={styles.sub}>
                        {t('staffTrendCost', lang)} {inr(p.costNowPaise)}
                      </Text>
                      <Delta pct={p.costDeltaPct} lang={lang} />
                    </View>
                  ) : null}
                </View>
                <Spark series={p.series} />
              </View>
            ))}
          </>
        )}
        <View style={{ height: 40 }} />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  scroll: { paddingHorizontal: 16, paddingTop: 8 },
  chips: { flexDirection: 'row', gap: 8, marginBottom: 16 },
  chip: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.white,
  },
  chipOn: { backgroundColor: colors.ink, borderColor: colors.ink },
  chipText: { fontFamily: fonts.bodyMedium, fontSize: 13, color: colors.ink2 },
  chipTextOn: { color: colors.white },
  sectionLabel: {
    fontFamily: fonts.bodySemi,
    fontSize: 12,
    color: colors.ink3,
    letterSpacing: 0.4,
    textTransform: 'uppercase',
    marginBottom: 8,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.hairline,
    padding: 14,
    marginBottom: 10,
  },
  name: { fontFamily: fonts.bodySemi, fontSize: 15, color: colors.ink },
  sub: { fontFamily: fonts.body, fontSize: 12.5, color: colors.ink3, marginTop: 3 },
  moverRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
    maxWidth: 190,
  },
  delta: { fontFamily: fonts.bodySemi, fontSize: 12.5 },
  spark: { flexDirection: 'row', alignItems: 'flex-end', height: 26, gap: 2, width: 90 },
  sparkBar: { flex: 1, borderRadius: 2, backgroundColor: colors.leaf, minWidth: 2 },
  emptyBox: { alignItems: 'center', paddingVertical: 48, gap: 12 },
  emptyText: { fontFamily: fonts.body, fontSize: 14, color: colors.ink3, textAlign: 'center' },
  retry: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  retryText: { fontFamily: fonts.bodyMedium, color: colors.ink, fontSize: 13 },
});
