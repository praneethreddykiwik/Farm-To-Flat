import React, { memo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSelector } from 'react-redux';
import Animated, { FadeInDown, LinearTransition } from 'react-native-reanimated';
import { ChevronDown, Clock, Coffee, Moon, Sun, Utensils } from 'lucide-react-native';
import { Glass, Mono, Pressy, ProductImage, Small, Text } from '../ui';
import { colors, motion, radius } from '../theme';
import { selectLanguage } from '../features/ui/uiSlice';
import { t } from '../lib/i18n';

// Labels are KEYS into the translation table (src/lib/i18n-meal.js), read at render time.
const SLOT = {
  breakfast: { labelKey: 'mealSlot_breakfast', Icon: Coffee, tint: colors.butter },
  lunch: { labelKey: 'mealSlot_lunch', Icon: Sun, tint: colors.mint },
  snack: { labelKey: 'mealSlot_snack', Icon: Utensils, tint: colors.lilac },
  dinner: { labelKey: 'mealSlot_dinner', Icon: Moon, tint: colors.sky },
};

/**
 * One meal: header with slot + computed kcal/protein, product chips (tap → product page), expandable steps.
 * @param {{ meal: any, productsById: Record<string, any>, index?: number, compact?: boolean }} props
 */
function MealCardBase({ meal, productsById, index = 0, compact = false }) {
  const router = useRouter();
  const lang = useSelector(selectLanguage);
  const [open, setOpen] = useState(!compact);
  const s = SLOT[meal.slot] || SLOT.lunch;
  // On a week/month plan there are dozens of these cards. Running an `entering` spring on each and a
  // `layout` spring on ALL of them every time one card expands floods the UI thread on real Android
  // phones — taps get dropped and the card/calendar buttons feel unresponsive. So for large (compact)
  // plans we drop those animations; the expand still works, it just snaps instead of springing.
  return (
    <Animated.View
      entering={
        compact
          ? undefined
          : FadeInDown.delay(index * motion.stagger)
              .duration(360)
              .springify()
              .damping(18)
      }
      layout={compact ? undefined : LinearTransition.springify().damping(18)}
    >
      <Glass radius={radius.lg} blur={false} innerStyle={styles.card}>
        <Pressy onPress={() => setOpen((o) => !o)} haptics="select" scale={0.995}>
          <View style={styles.head}>
            <View style={[styles.slotIcon, { backgroundColor: s.tint }]}>
              <s.Icon size={16} color={colors.ink} strokeWidth={2.2} />
            </View>
            <View style={{ flex: 1 }}>
              <Small muted>{t(s.labelKey, lang)}</Small>
              <Text variant="bodyMedium" numberOfLines={1}>
                {meal.name}
              </Text>
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <Mono color={colors.leafDeep} style={{ fontSize: 13 }}>
                {meal.totals.kcal} kcal
              </Mono>
              <Small muted style={{ fontSize: 11 }}>
                {t('mealGProtein', lang, { n: meal.totals.protein })}
              </Small>
            </View>
            <ChevronDown
              size={18}
              color={colors.ink3}
              style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }}
            />
          </View>
        </Pressy>

        <View style={styles.items}>
          {meal.items.map((it, i) => {
            const p = productsById[it.productId];
            if (!p) return null;
            return (
              <Animated.View
                key={`${it.productId}-${i}`}
                entering={compact ? undefined : FadeInDown.delay(80 + i * 40).duration(280)}
              >
                <Pressy
                  onPress={() => router.push({ pathname: '/product/[id]', params: { id: p.id } })}
                  haptics="select"
                  style={styles.chip}
                >
                  <ProductImage uri={p.image} tint={p.tint} name={p.name} size={34} radius={10} />
                  <View style={{ flexShrink: 1, maxWidth: 130 }}>
                    <Text variant="smallMedium" numberOfLines={1}>
                      {p.name}
                    </Text>
                    <Small muted style={{ fontSize: 11 }}>
                      {it.grams} g
                    </Small>
                  </View>
                </Pressy>
              </Animated.View>
            );
          })}
        </View>

        {open && meal.steps?.length ? (
          <Animated.View entering={FadeInDown.duration(240)} style={styles.steps}>
            {meal.steps.map((st, i) => (
              <View key={i} style={styles.step}>
                <View style={styles.stepNo}>
                  <Mono color={colors.inkOnDark} style={{ fontSize: 11 }}>
                    {i + 1}
                  </Mono>
                </View>
                <Small color={colors.ink2} style={{ flex: 1 }}>
                  {st}
                </Small>
              </View>
            ))}
            <View style={styles.prep}>
              <Clock size={12} color={colors.ink3} />
              <Small muted style={{ fontSize: 11 }}>
                {t('mealPrepLine', lang, { min: meal.prepMinutes })}
              </Small>
            </View>
          </Animated.View>
        ) : null}
      </Glass>
    </Animated.View>
  );
}

/** Memoised: a month plan renders dozens of these; only re-render when the meal itself changes. */
export const MealCard = memo(MealCardBase);

const styles = StyleSheet.create({
  card: { padding: 14 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  slotIcon: {
    width: 34,
    height: 34,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  items: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingRight: 12,
    paddingLeft: 4,
    paddingVertical: 4,
    borderRadius: 14,
    backgroundColor: 'rgba(255,255,255,0.65)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.9)',
    maxWidth: '100%',
  },
  steps: { marginTop: 12, gap: 8 },
  step: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  stepNo: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: colors.night,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  prep: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 },
});
