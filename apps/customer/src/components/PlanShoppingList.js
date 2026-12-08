import React, { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useDispatch, useSelector } from 'react-redux';
import { useRouter } from 'expo-router';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { CalendarPlus, Check, Plus, ShoppingBag } from 'lucide-react-native';
import { Button, Glass, Money, Pressy, ProductImage, Small, Text } from '../ui';
import { formatQty } from '../ui/Stepper';
import { colors, motion, radius } from '../theme';
import { familyLabel, missingItems, planShoppingLines, portionFactor } from '../lib/familyPlan';
import { productLabel, t } from '../lib/i18n';
import { useGetCartQuery, useSetCartItemMutation } from '../api/api';
import { pulseBag, selectLanguage, showToast } from '../features/ui/uiSlice';
import { haptic } from '../lib/haptics';

/**
 * The aggregated product list under a plan: grams → orderable quantity in the product's unit,
 * price, what is already in the basket, and what is missing (one tap each, or all at once), plus
 * "put the plan on the calendar".
 *
 * `household` (Rapture7 row 8): a family plan's grams are one adult portion; the list multiplies
 * them by the portion factor (adults + children × child share) before rounding up to sale units.
 * Adding never lowers a quantity already in the basket: a line is only ever topped up.
 * @param {{ shopping: {productId:string, grams:number}[], productsById: Record<string, any>, onSchedule?: () => void, compact?: boolean, household?: any }} props
 */
export function PlanShoppingList({ shopping, productsById, onSchedule, compact, household }) {
  const dispatch = useDispatch();
  const router = useRouter();
  const lang = useSelector(selectLanguage);
  const cart = useGetCartQuery();
  const [setCartItem] = useSetCartItemMutation();
  const [adding, setAdding] = useState(false);
  const [addingId, setAddingId] = useState(/** @type {string|null} */ (null));

  const factor = portionFactor(household);
  const family = factor !== 1 || household?.mode === 'family';
  const cartItems = cart.data?.cart?.items;
  const lines = useMemo(
    () => planShoppingLines(shopping, productsById, { portionFactor: factor, cartItems }),
    [shopping, productsById, factor, cartItems],
  );
  const missing = missingItems(lines);
  const total = lines.reduce((s, l) => s + l.paise, 0);
  const label = familyLabel(household, lang);

  const addOne = async (l) => {
    if (addingId || adding) return;
    setAddingId(l.p.id);
    try {
      await setCartItem({ productId: l.p.id, quantity: String(l.addTo) }).unwrap();
      haptic.success();
      dispatch(pulseBag());
      dispatch(
        showToast({
          title: t('fpAddedOne', lang, { name: productLabel(l.p, lang) }),
          tone: 'success',
        }),
      );
    } catch {
      haptic.error();
      dispatch(showToast({ title: t('fpAddFailed', lang), tone: 'error' }));
    } finally {
      setAddingId(null);
    }
  };

  const addAll = async () => {
    if (adding || !missing.length) return;
    setAdding(true);
    try {
      // In parallel (a month plan has ~36 lines — one by one took many seconds and looked frozen),
      // and one bad line does not stop the rest.
      const results = await Promise.allSettled(
        missing.map((l) => setCartItem({ productId: l.p.id, quantity: String(l.addTo) }).unwrap()),
      );
      const added = results.filter((r) => r.status === 'fulfilled').length;
      dispatch(pulseBag());
      if (added === 0) {
        haptic.error();
        dispatch(showToast({ title: t('fpAddFailed', lang), tone: 'error' }));
        return;
      }
      haptic.success();
      dispatch(
        showToast({
          title:
            added === missing.length
              ? t('fpAddedN', lang, { n: added })
              : t('fpAddedSome', lang, { added, total: missing.length }),
          tone: 'success',
        }),
      );
      router.push('/cart');
    } catch (e) {
      dispatch(showToast({ title: e?.message || t('mealShopAddError', lang), tone: 'error' }));
    } finally {
      setAdding(false);
    }
  };

  return (
    <View>
      <Glass
        radius={radius.lg}
        blur={false}
        innerStyle={{ paddingHorizontal: 14, paddingVertical: 4 }}
      >
        {lines.map((l, i) => (
          <Animated.View
            key={l.p.id}
            entering={FadeInDown.delay(i * (motion.stagger / 2)).duration(260)}
          >
            <View style={[styles.line, i < lines.length - 1 && styles.divider]}>
              <Pressy
                onPress={() => router.push({ pathname: '/product/[id]', params: { id: l.p.id } })}
                haptics="select"
                scale={0.995}
                style={styles.lineMain}
              >
                <ProductImage
                  uri={l.p.image}
                  tint={l.p.tint}
                  name={l.p.name}
                  size={40}
                  radius={12}
                />
                <View style={{ flex: 1 }}>
                  <Text variant="bodyMedium" numberOfLines={1}>
                    {productLabel(l.p, lang)}
                  </Text>
                  <Small muted numberOfLines={2}>
                    {family
                      ? t('fpLineFamily', lang, {
                          grams: l.familyGrams,
                          portions: factor,
                          qty: formatQty(l.qty, l.p.unit, lang),
                        })
                      : t('fpLineMe', lang, {
                          grams: l.grams,
                          qty: formatQty(l.qty, l.p.unit, lang),
                        })}
                  </Small>
                  {l.capped ? (
                    <Small color={colors.amber} numberOfLines={1}>
                      {t('fpCapped', lang)}
                    </Small>
                  ) : null}
                  {l.have > 0 ? (
                    <Small
                      color={l.missingQty > 0 ? colors.ink2 : colors.leafDeep}
                      numberOfLines={1}
                    >
                      {l.missingQty > 0
                        ? `${t('fpInBasket', lang, { qty: formatQty(l.have, l.p.unit) })} · ${t('fpMissing', lang, { qty: formatQty(l.missingQty, l.p.unit) })}`
                        : t('fpAllIn', lang)}
                    </Small>
                  ) : null}
                </View>
              </Pressy>
              <View style={styles.lineEnd}>
                <Money paise={l.paise} variant="bodyMedium" />
                {!compact && l.missingQty > 0 ? (
                  <Pressy
                    onPress={() => addOne(l)}
                    haptics="select"
                    disabled={!!addingId || adding}
                    style={styles.addPill}
                    accessibilityLabel={`${t('fpAdd', lang)} ${productLabel(l.p, lang)}`}
                  >
                    <Plus size={14} color={colors.inkOnDark} strokeWidth={2.6} />
                    <Small color={colors.inkOnDark}>
                      {addingId === l.p.id ? '…' : formatQty(l.missingQty, l.p.unit)}
                    </Small>
                  </Pressy>
                ) : !compact && l.have > 0 ? (
                  <Check size={16} color={colors.leafDeep} />
                ) : null}
              </View>
            </View>
          </Animated.View>
        ))}
        <View style={styles.totalRow}>
          <View style={{ flex: 1, marginRight: 12 }}>
            <Small muted numberOfLines={2}>
              {t('fpTotal', lang, { n: lines.length })}
            </Small>
            {family && label ? (
              <Small muted numberOfLines={1}>
                {t('fpSizedFor', lang, { label })}
              </Small>
            ) : null}
          </View>
          <Money paise={total} variant="h3" style={{ flexShrink: 0 }} />
        </View>
      </Glass>
      {!compact ? (
        <View style={styles.actions}>
          {lines.length ? (
            <Small muted center style={{ marginBottom: 8 }}>
              {missing.length
                ? t('fpMissingCount', lang, { n: missing.length })
                : t('fpEverythingIn', lang)}
            </Small>
          ) : null}
          {missing.length ? (
            <Button
              title={t('fpAddAllMissing', lang, { n: missing.length })}
              onPress={addAll}
              loading={adding}
              icon={<ShoppingBag size={18} color={colors.inkOnDark} />}
            />
          ) : null}
          {onSchedule ? (
            <Button
              title={t('fpAddToCalendar', lang)}
              variant="glass"
              onPress={onSchedule}
              icon={<CalendarPlus size={18} color={colors.ink} />}
              style={{ marginTop: missing.length ? 10 : 0 }}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10 },
  lineMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12 },
  lineEnd: { alignItems: 'flex-end', gap: 6 },
  addPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    height: 30,
    borderRadius: radius.pill,
    backgroundColor: colors.night,
  },
  divider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.hairline },
  totalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.hairline,
  },
  actions: { marginTop: 14 },
});
