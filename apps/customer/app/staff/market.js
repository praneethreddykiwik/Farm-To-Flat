import React, { useCallback, useMemo, useState } from 'react';
import {
  RefreshControl,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useDispatch, useSelector } from 'react-redux';
import { StaffHeader } from '../../src/components/StaffHeader';
import { ProductImage } from '../../src/ui/ProductImage';
import { colors, fonts } from '../../src/theme';
import { adminApi } from '../../src/lib/adminApi';
import { useStaffRefresh } from '../../src/hooks/useStaffRefresh';
import { showToast, selectLanguage } from '../../src/features/ui/uiSlice';
import { selectEffectiveRole } from '../../src/features/role/roleSlice';
import { t } from '../../src/lib/i18n';

const UNIT = { KG: '/kg', BUNCH: '/bunch', PIECE: '/pc', DOZEN: '/dozen', PACK: '/pack' };

/** Selling = cost + margin% on top, then GST% on top of that. Rounded to the rupee. */
function sellingRupees(costR, marginPct, gstPct) {
  if (!(costR > 0)) return null;
  return Math.round(costR * (1 + (marginPct || 0) / 100) * (1 + (gstPct || 0) / 100));
}

/** The markup that reproduces the product's current price, so the field opens on today's reality. */
function markupFrom(priceR, costR) {
  if (!(costR > 0) || !(priceR > 0)) return '';
  return String(Math.round((priceR / costR - 1) * 1000) / 10);
}

export default function StaffMarket() {
  const role = useSelector(selectEffectiveRole);
  const lang = useSelector(selectLanguage);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  const load = useCallback(() => {
    setError(null);
    return adminApi
      .products()
      .then(setData)
      .catch((e) => setError(e.message || t('staffMktLoadFail', lang)));
  }, [lang]);
  const { refreshing, onRefresh } = useStaffRefresh(load);

  // Update one product in place after a save/toggle, so the stock counts stay right without a reload.
  const patchProduct = useCallback((id, patch) => {
    setData((d) =>
      d ? { ...d, products: d.products.map((p) => (p.id === id ? { ...p, ...patch } : p)) } : d,
    );
  }, []);

  const groups = useMemo(() => {
    if (!data) return [];
    const byCat = {};
    data.products.forEach((p) => {
      (byCat[p.categoryId] ||= []).push(p);
    });
    return (data.categories || [])
      .map((c) => ({ ...c, items: byCat[c.id] || [] }))
      .filter((g) => g.items.length);
  }, [data]);

  const available = data ? data.products.filter((p) => p.availability === 'AVAILABLE').length : 0;
  const soldOut = data ? data.products.filter((p) => p.availability === 'SOLD_OUT').length : 0;

  return (
    <View style={styles.root}>
      <StaffHeader
        title={t('staffMktTitle', lang)}
        subtitle={t('staffMktSub', lang)}
        roleLabel={role.label || 'Admin'}
      />
      <ScrollView
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.leaf} />
        }
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {error ? (
          <Empty text={error} onRetry={load} lang={lang} />
        ) : !data ? (
          <Text style={styles.muted}>{t('staffMktLoading', lang)}</Text>
        ) : (
          <>
            <View style={styles.kpis}>
              <Kpi value={String(available)} label={t('staffMktAvailable', lang)} />
              <Kpi value={String(soldOut)} label={t('staffMktSoldOut', lang)} />
              <Kpi value={String(data.products.length)} label={t('staffMktProducts', lang)} />
            </View>
            <Text style={styles.hint}>{t('staffMktHint', lang)}</Text>

            {groups.map((g) => (
              <View key={g.id} style={styles.group}>
                <View style={styles.groupHead}>
                  <Text style={styles.groupName} numberOfLines={1}>
                    {g.name}
                  </Text>
                  <Text style={styles.groupSub}>{g.items.length}</Text>
                </View>
                {g.items.map((p) => (
                  <MarketItem key={p.id} product={p} onPatched={patchProduct} lang={lang} />
                ))}
              </View>
            ))}
            <View style={{ height: 60 }} />
          </>
        )}
      </ScrollView>
    </View>
  );
}

function MarketItem({ product, onPatched, lang }) {
  const dispatch = useDispatch();
  const priceR = Number(product.pricePaise) / 100;
  const costR0 = Number(product.costPaise) / 100;
  const [cost, setCost] = useState(costR0 > 0 ? String(costR0) : '');
  const [margin, setMargin] = useState(markupFrom(priceR, costR0));
  const [gst, setGst] = useState('0');
  const [availability, setAvailability] = useState(product.availability || 'AVAILABLE');
  const [busy, setBusy] = useState(false);

  const costN = parseFloat(cost);
  const marginN = parseFloat(margin);
  const gstN = parseFloat(gst);
  const selling = sellingRupees(costN, marginN, gstN);
  const shown = selling != null ? selling : Math.round(priceR);
  const sold = availability !== 'AVAILABLE';

  // Save cost + the derived selling price. Only when a cost has been entered and the price changed —
  // so just opening the screen, or editing nothing, writes nothing.
  async function savePrice() {
    if (selling == null) return;
    const pricePaise = Math.round(selling * 100);
    const costPaise = Math.round(costN * 100);
    if (pricePaise === Math.round(priceR * 100) && costPaise === Math.round(costR0 * 100)) return;
    setBusy(true);
    try {
      await adminApi.updateProduct(product.id, { pricePaise, costPaise });
      onPatched(product.id, { pricePaise: String(pricePaise), costPaise: String(costPaise) });
      dispatch(showToast({ title: t('staffMktSavedLive', lang, { name: product.name, price: selling }) }));
    } catch (e) {
      dispatch(showToast({ title: e?.message || t('staffMktSaveFail', lang), tone: 'error' }));
    } finally {
      setBusy(false);
    }
  }

  // Flip stock. Optimistic — the segmented control moves at once, and reverts if the save fails.
  async function toggle(next) {
    if (next === availability || busy) return;
    const prev = availability;
    setAvailability(next);
    setBusy(true);
    try {
      await adminApi.updateProduct(product.id, { availability: next });
      onPatched(product.id, { availability: next });
      dispatch(
        showToast({
          title:
            next === 'SOLD_OUT'
              ? t('staffMktSoldToast', lang, { name: product.name })
              : t('staffMktBackToast', lang, { name: product.name }),
        }),
      );
    } catch (e) {
      setAvailability(prev);
      dispatch(showToast({ title: e?.message || t('staffMktStockFail', lang), tone: 'error' }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={styles.item}>
      <View style={styles.itemTop}>
        <ProductImage
          uri={product.image}
          tint={product.tint}
          name={product.name}
          size={52}
          radius={14}
        />
        <View style={{ flex: 1 }}>
          <Text style={styles.itemName} numberOfLines={1}>
            {product.name}
          </Text>
          <Text style={styles.itemSub} numberOfLines={1}>
            {product.farm ? `${product.farm} · ` : ''}per {UNIT[product.unit]?.slice(1) || 'unit'}
          </Text>
        </View>
        <View style={styles.seg}>
          <Pressable
            style={[styles.segBtn, !sold && styles.segOn]}
            onPress={() => toggle('AVAILABLE')}
          >
            <Text style={[styles.segText, !sold && styles.segTextOn]}>
              {t('staffMktAvailable', lang)}
            </Text>
          </Pressable>
          <Pressable
            style={[styles.segBtn, sold && styles.segOnSold]}
            onPress={() => toggle('SOLD_OUT')}
          >
            <Text style={[styles.segText, sold && styles.segTextOn]}>
              {t('staffMktSoldOut', lang)}
            </Text>
          </Pressable>
        </View>
      </View>

      <View style={styles.editRow}>
        <Field label={t('staffMktCost', lang)}>
          <Text style={styles.pfx}>₹</Text>
          <TextInput
            style={styles.input}
            value={cost}
            onChangeText={setCost}
            onEndEditing={savePrice}
            placeholder="0"
            placeholderTextColor={colors.ink3}
            keyboardType="decimal-pad"
            returnKeyType="done"
          />
        </Field>
        <Field label={t('staffMktMargin', lang)}>
          <TextInput
            style={styles.input}
            value={margin}
            onChangeText={setMargin}
            onEndEditing={savePrice}
            placeholder="0"
            placeholderTextColor={colors.ink3}
            keyboardType="decimal-pad"
            returnKeyType="done"
          />
          <Text style={styles.sfx}>%</Text>
        </Field>
        <Field label={t('staffMktGst', lang)}>
          <TextInput
            style={styles.input}
            value={gst}
            onChangeText={setGst}
            onEndEditing={savePrice}
            placeholder="0"
            placeholderTextColor={colors.ink3}
            keyboardType="decimal-pad"
            returnKeyType="done"
          />
          <Text style={styles.sfx}>%</Text>
        </Field>
        <View style={styles.sellCol}>
          <Text style={styles.sellLabel}>{t('staffMktSelling', lang)}</Text>
          <Text style={[styles.sell, sold && styles.sellMuted]}>
            ₹{shown}
            {busy ? ' …' : selling != null ? <Text style={styles.auto}> {t('staffMktAuto', lang)}</Text> : ''}
          </Text>
        </View>
      </View>
    </View>
  );
}

/** One labelled input box in the edit row. */
function Field({ label, children }) {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <View style={styles.box}>{children}</View>
    </View>
  );
}

/** @param {{ value: any, label: string, big?: boolean }} props */
function Kpi({ value, label, big }) {
  return (
    <View style={[styles.kpi, big && { flex: 1.3 }]}>
      <Text style={styles.kpiValue} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
        {value}
      </Text>
      <Text style={styles.kpiLabel}>{label}</Text>
    </View>
  );
}

function Empty({ text, onRetry, lang }) {
  return (
    <View style={styles.emptyBox}>
      <Text style={styles.muted}>{text}</Text>
      <Pressable onPress={onRetry} style={styles.retry}>
        <Text style={styles.retryText}>{t('tryAgain', lang)}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  scroll: { paddingHorizontal: 20, paddingTop: 8 },
  muted: { fontFamily: fonts.body, color: colors.ink3, fontSize: 14, paddingVertical: 20 },
  kpis: { flexDirection: 'row', gap: 10, marginBottom: 14 },
  kpi: {
    flex: 1,
    backgroundColor: colors.white,
    borderRadius: 18,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  kpiValue: {
    fontFamily: fonts.display,
    fontSize: 22,
    lineHeight: 26,
    color: colors.ink,
    letterSpacing: -0.5,
  },
  kpiLabel: { fontFamily: fonts.body, fontSize: 11.5, color: colors.ink3, marginTop: 4 },
  hint: {
    fontFamily: fonts.body,
    fontSize: 12.5,
    color: colors.ink2,
    lineHeight: 18,
    backgroundColor: 'rgba(14,27,20,0.04)',
    borderRadius: 14,
    padding: 14,
    marginBottom: 16,
  },
  group: {
    backgroundColor: colors.white,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.hairline,
    marginBottom: 14,
    overflow: 'hidden',
  },
  groupHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 8,
  },
  groupName: { flex: 1, fontFamily: fonts.bodySemi, fontSize: 14, color: colors.ink },
  groupSub: { marginLeft: 8, fontFamily: fonts.bodyMedium, fontSize: 12, color: colors.ink3 },
  item: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderTopWidth: 1,
    borderTopColor: colors.hairline,
  },
  itemTop: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  itemName: { fontFamily: fonts.bodySemi, fontSize: 15, color: colors.ink },
  itemSub: { fontFamily: fonts.body, fontSize: 11.5, color: colors.ink3, marginTop: 1 },
  seg: {
    flexDirection: 'row',
    gap: 3,
    padding: 3,
    borderRadius: 999,
    backgroundColor: 'rgba(14,27,20,0.05)',
  },
  segBtn: { paddingHorizontal: 11, paddingVertical: 6, borderRadius: 999 },
  segOn: { backgroundColor: colors.leaf },
  segOnSold: { backgroundColor: colors.amber },
  segText: { fontFamily: fonts.bodySemi, fontSize: 11.5, color: colors.ink3 },
  segTextOn: { color: colors.white },
  editRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, marginTop: 12 },
  field: { flex: 1 },
  fieldLabel: {
    fontFamily: fonts.bodySemi,
    fontSize: 9.5,
    letterSpacing: 0.4,
    textTransform: 'uppercase',
    color: colors.ink3,
    marginBottom: 4,
  },
  box: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.canvas,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.hairline,
    paddingHorizontal: 8,
  },
  pfx: { fontFamily: fonts.mono, fontSize: 13, color: colors.ink3 },
  sfx: { fontFamily: fonts.mono, fontSize: 12, color: colors.ink3 },
  input: {
    flex: 1,
    fontFamily: fonts.mono,
    fontSize: 14,
    color: colors.ink,
    paddingVertical: 8,
    paddingHorizontal: 2,
    textAlign: 'center',
  },
  sellCol: { flex: 1.1, alignItems: 'flex-end' },
  sellLabel: {
    fontFamily: fonts.bodySemi,
    fontSize: 9.5,
    letterSpacing: 0.4,
    textTransform: 'uppercase',
    color: colors.ink3,
    marginBottom: 4,
  },
  sell: {
    fontFamily: fonts.display,
    fontSize: 21,
    lineHeight: 26,
    color: colors.leafDeep,
    letterSpacing: -0.3,
  },
  sellMuted: { color: colors.ink3 },
  auto: {
    fontFamily: fonts.bodySemi,
    fontSize: 9,
    color: colors.leafDeep,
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
});
