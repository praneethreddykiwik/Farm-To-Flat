import React, { forwardRef, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, TextInput, View } from 'react-native';
import { useSelector } from 'react-redux';
import { Camera, Check, Images, Minus, Plus, Search, Utensils, X } from 'lucide-react-native';
import { Button, Pressy, Sheet, Small, Text } from '../ui';
import { useMealFoodsQuery } from '../api/api';
import { colors, fonts, radius } from '../theme';
import { selectLanguage } from '../features/ui/uiSlice';
import { t } from '../lib/i18n';

/**
 * "Log your food" — the one sheet behind every "+" on the tracker.
 *
 * Four ways in, fastest first: photograph the plate, say you had the planned meal, pick foods from
 * the list, or mark the meal skipped. The list is searched by the names people actually use at home
 * — pappu, perugu, annam — as well as the English ones, and portions are counted in rotis and
 * katoris, because nobody weighs their dal.
 *
 * `ref.current.open(slot)` presents it for a meal.
 *
 * @param {{
 *   labelFor: (slot: string) => string,
 *   plannedFor: (slot: string) => { name: string, kcal: number } | null,
 *   busy: boolean,
 *   onPhoto: (slot: string, source: 'camera'|'library') => void,
 *   onPlanned: (slot: string) => void,
 *   onPicks: (slot: string, picks: { foodId: string, servings: number }[]) => void,
 *   onSkip: (slot: string) => void,
 * }} props
 */
export const MealLogSheet = /** @type {any} */ (
  forwardRef(function MealLogSheet(
    /** @type {any} */ { labelFor, plannedFor, busy, onPhoto, onPlanned, onPicks, onSkip },
    ref,
  ) {
    const lang = useSelector(selectLanguage);
    const sheet = useRef(null);
    const [slot, setSlot] = useState(/** @type {string|null} */ (null));
    const [mode, setMode] = useState(/** @type {'menu'|'search'} */ ('menu'));
    const [q, setQ] = useState('');
    const [picks, setPicks] = useState(/** @type {Record<string, number>} */ ({}));

    useImperativeHandle(ref, () => ({
      open(s) {
        setSlot(s);
        setMode('menu');
        setQ('');
        setPicks({});
        sheet.current?.present();
      },
      close() {
        sheet.current?.dismiss();
      },
    }));

    const foods = useMealFoodsQuery(q.trim(), { skip: mode !== 'search' });
    const list = foods.data?.foods || [];
    const planned = slot ? plannedFor(slot) : null;
    const chosen = useMemo(() => Object.entries(picks).filter(([, n]) => n > 0), [picks]);
    const pickedKcal = chosen.reduce((sum, [id, n]) => {
      const f = list.find((x) => x.id === id);
      return sum + (f ? f.serving.kcal * n : 0);
    }, 0);

    const bump = (id, by) =>
      setPicks((p) => ({ ...p, [id]: Math.max(0, Math.min(10, (p[id] || 0) + by)) }));

    return (
      <Sheet
        ref={sheet}
        title={
          slot
            ? t('mealLogSlot', lang, { slot: labelFor(slot).toLowerCase() })
            : t('mealLogYourFood', lang)
        }
        subtitle={mode === 'menu' ? t('mealLogSub', lang) : undefined}
        snapPoints={[mode === 'search' ? '86%' : '62%']}
        scroll
        keyboard
      >
        {mode === 'menu' ? (
          <View style={{ gap: 10 }}>
            <Option
              icon={<Camera size={22} color={colors.inkOnDark} />}
              tone="dark"
              title={t('mealOptSnap', lang)}
              sub={t('mealOptSnapSub', lang)}
              disabled={busy}
              onPress={() => slot && onPhoto(slot, 'camera')}
            />
            <Option
              icon={<Images size={20} color={colors.leafDeep} />}
              title={t('mealOptChoose', lang)}
              sub={t('mealOptChooseSub', lang)}
              disabled={busy}
              onPress={() => slot && onPhoto(slot, 'library')}
            />
            {planned ? (
              <Option
                icon={<Check size={20} color={colors.leafDeep} />}
                title={t('mealOptPlanned', lang)}
                sub={
                  planned.kcal
                    ? t('mealOptPlannedKcal', lang, {
                        name: planned.name,
                        kcal: Math.round(planned.kcal),
                      })
                    : planned.name
                }
                disabled={busy}
                onPress={() => slot && onPlanned(slot)}
              />
            ) : null}
            <Option
              icon={<Search size={20} color={colors.leafDeep} />}
              title={t('mealOptSearch', lang)}
              sub={t('mealOptSearchSub', lang)}
              disabled={busy}
              onPress={() => setMode('search')}
            />
            <Option
              icon={<X size={20} color={colors.ink3} />}
              title={t('mealOptSkip', lang)}
              sub={t('mealOptSkipSub', lang)}
              disabled={busy}
              onPress={() => slot && onSkip(slot)}
            />
            {busy ? (
              <View style={styles.busy}>
                <ActivityIndicator color={colors.leaf} />
                <Small muted>{t('mealReadingPlate', lang)}</Small>
              </View>
            ) : null}
          </View>
        ) : (
          <View>
            <View style={styles.search}>
              <Search size={18} color={colors.ink3} />
              <TextInput
                value={q}
                onChangeText={setQ}
                placeholder={t('mealSearchPh', lang)}
                placeholderTextColor={colors.ink3}
                autoFocus
                autoCorrect={false}
                style={styles.input}
                accessibilityLabel={t('mealOptSearch', lang)}
              />
            </View>

            {foods.isLoading ? (
              <ActivityIndicator color={colors.leaf} style={{ marginTop: 24 }} />
            ) : list.length === 0 ? (
              <Small muted center style={{ marginTop: 24 }}>
                {t('mealSearchEmpty', lang)}
              </Small>
            ) : (
              <View style={{ marginTop: 10 }}>
                {list.map((f) => {
                  const n = picks[f.id] || 0;
                  return (
                    <View key={f.id} style={styles.food}>
                      <View style={styles.foodIcon}>
                        <Utensils size={16} color={colors.leafDeep} />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text variant="bodyMedium" numberOfLines={1}>
                          {f.name}
                        </Text>
                        <Small muted numberOfLines={1}>
                          1 {f.serving.unit} · {f.serving.grams} g · {f.serving.kcal} kcal
                        </Small>
                      </View>
                      {n > 0 ? (
                        <View style={styles.stepper}>
                          <Pressy
                            onPress={() => bump(f.id, -0.5)}
                            haptics="select"
                            accessibilityLabel={t('mealLessOf', lang, { name: f.name })}
                            style={styles.stepBtn}
                          >
                            <Minus size={16} color={colors.ink} />
                          </Pressy>
                          <Text variant="smallMedium" style={styles.count}>
                            {n}
                          </Text>
                          <Pressy
                            onPress={() => bump(f.id, 0.5)}
                            haptics="select"
                            accessibilityLabel={t('mealMoreOf', lang, { name: f.name })}
                            style={styles.stepBtn}
                          >
                            <Plus size={16} color={colors.ink} />
                          </Pressy>
                        </View>
                      ) : (
                        <Pressy
                          onPress={() => bump(f.id, 1)}
                          haptics="select"
                          accessibilityLabel={t('mealAddOf', lang, { name: f.name })}
                          style={styles.add}
                        >
                          <Plus size={18} color={colors.inkOnDark} />
                        </Pressy>
                      )}
                    </View>
                  );
                })}
              </View>
            )}

            <Button
              title={
                chosen.length
                  ? t('mealAddPicked', lang, { n: chosen.length, kcal: Math.round(pickedKcal) })
                  : t('mealPickWhat', lang)
              }
              disabled={!chosen.length || busy}
              loading={busy}
              style={{ marginTop: 16 }}
              onPress={() =>
                slot &&
                onPicks(
                  slot,
                  chosen.map(([foodId, servings]) => ({ foodId, servings })),
                )
              }
            />
            <Small muted center style={{ marginTop: 10, fontSize: 11.5 }}>
              {t('mealPortionNote', lang)}
            </Small>
          </View>
        )}
      </Sheet>
    );
  })
);

/** @param {{ icon: any, title: string, sub: string, onPress: () => void, disabled?: boolean, tone?: 'dark' }} props */
function Option({ icon, title, sub, onPress, disabled, tone }) {
  const dark = tone === 'dark';
  return (
    <Pressy
      onPress={onPress}
      disabled={disabled}
      haptics="soft"
      scale={0.985}
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${sub}`}
      style={[styles.option, dark && styles.optionDark, disabled && { opacity: 0.5 }]}
    >
      <View style={[styles.optIcon, dark && { backgroundColor: 'rgba(255,255,255,0.14)' }]}>
        {icon}
      </View>
      <View style={{ flex: 1 }}>
        <Text variant="bodyMedium" color={dark ? colors.inkOnDark : colors.ink}>
          {title}
        </Text>
        <Small color={dark ? 'rgba(243,245,239,0.72)' : colors.ink3} style={{ marginTop: 1 }}>
          {sub}
        </Small>
      </View>
    </Pressy>
  );
}

const styles = StyleSheet.create({
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    padding: 14,
    minHeight: 68,
    borderRadius: radius.lg,
    backgroundColor: 'rgba(255,255,255,0.7)',
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  optionDark: { backgroundColor: colors.night, borderColor: colors.night },
  optIcon: {
    width: 44,
    height: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.leafSoft,
  },
  busy: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingVertical: 10,
  },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    height: 50,
    paddingHorizontal: 16,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(255,255,255,0.8)',
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  input: { flex: 1, fontFamily: fonts.body, fontSize: 16, color: colors.ink, paddingVertical: 0 },
  food: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 60,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.hairline,
  },
  foodIcon: {
    width: 36,
    height: 36,
    borderRadius: 12,
    backgroundColor: colors.leafSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  add: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.leaf,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.canvasDeep,
    borderRadius: radius.pill,
  },
  stepBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  count: { minWidth: 26, textAlign: 'center', fontVariant: ['tabular-nums'] },
});
