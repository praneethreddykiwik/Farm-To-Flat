import React, { forwardRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useDispatch, useSelector } from 'react-redux';
import { Baby, Minus, Plus, UserRound } from 'lucide-react-native';
import { Button, Pressy, Sheet, Small, Text } from '../ui';
import { colors, radius } from '../theme';
import { haptic } from '../lib/haptics';
import { MAX_ADULTS, MAX_CHILDREN } from '../lib/household';
import {
  declineHousehold,
  selectHousehold,
  setHousehold,
} from '../features/household/householdSlice';
import { selectLanguage } from '../features/ui/uiSlice';
import { selectPlannerAllowed } from '../features/role/roleSlice';
import { useMealHouseholdQuery } from '../api/api';
import { t } from '../lib/i18n';

/**
 * "2 adults, 1 child" in the shopper's language. In English it reads exactly as `householdLabel`
 * (lib/household) does; that one stays for the places that are still English.
 */
export function householdText(h, lang) {
  if (!h) return '';
  const a = t(h.adults === 1 ? 'acctAdultOne' : 'acctAdultMany', lang, { n: h.adults });
  if (!h.children) return a;
  const c = t(h.children === 1 ? 'acctChildOne' : 'acctChildMany', lang, { n: h.children });
  return `${a}, ${c}`;
}

/**
 * "Who's eating at home?" — two numbers, adults and children.
 *
 * Asked once after the first sign-in and changeable from Profile and the basket. It is what lets
 * the app say "that may be light for four" instead of nothing at all. Nothing else is asked, and the
 * answer stays on this phone (see features/household).
 *
 * Closing it without answering counts as "not now": it is not put in front of the shopper again on
 * its own.
 */
export const HouseholdSheet = /** @type {any} */ (
  forwardRef(function HouseholdSheet(/** @type {any} */ { onDone }, ref) {
    const dispatch = useDispatch();
    const lang = useSelector(selectLanguage);
    return (
      <Sheet
        ref={ref}
        title={t('acctHouseholdTitle', lang)}
        // The review on 17 Nov 2026 asked for the WHY to be unmistakable before anyone answers a
        // personal question: what the number is used for, a concrete example, and what is NOT done.
        subtitle={t('acctHouseholdSub', lang)}
        onDismiss={() => dispatch(declineHousehold())}
      >
        <Picker
          onSave={(h) => {
            dispatch(setHousehold(h));
            haptic.success();
            /** @type {any} */ (ref)?.current?.dismiss();
            onDone?.(h);
          }}
          onSkip={() => /** @type {any} */ (ref)?.current?.dismiss()}
        />
      </Sheet>
    );
  })
);

function Picker({ onSave, onSkip }) {
  const saved = useSelector(selectHousehold);
  const lang = useSelector(selectLanguage);
  const aiVisible = useSelector(selectPlannerAllowed);
  const planner = useMealHouseholdQuery(undefined, { skip: !aiVisible });
  const synced = aiVisible && planner.data?.household?.mode === 'family';
  const [adults, setAdults] = useState(saved?.adults ?? 2);
  const [children, setChildren] = useState(saved?.children ?? 0);
  return (
    <View style={{ gap: 12 }}>
      <Counter
        label={t('acctAdults', lang)}
        hint={t('acctAdultsHint', lang)}
        fewerLabel={t('acctFewerAdults', lang)}
        moreLabel={t('acctMoreAdults', lang)}
        noneLabel={t('acctNone', lang)}
        value={adults}
        min={1}
        max={MAX_ADULTS}
        onChange={setAdults}
        Icon={UserRound}
        tint={colors.mint}
      />
      <Counter
        label={t('acctChildren', lang)}
        hint={t('acctChildrenHint', lang)}
        fewerLabel={t('acctFewerChildren', lang)}
        moreLabel={t('acctMoreChildren', lang)}
        noneLabel={t('acctNone', lang)}
        value={children}
        min={0}
        max={MAX_CHILDREN}
        onChange={setChildren}
        Icon={Baby}
        tint={colors.butter}
      />
      <View style={styles.why}>
        <Text variant="smallMedium">{t('acctWhyTitle', lang)}</Text>
        <Small muted>{t('acctWhyBody1', lang)}</Small>
        {synced ? (
          // Rapture7 row 8: the meal planner (super admin only, for now) keeps the two counts on
          // the account when "My family" is chosen there, so "never sent" would not be true.
          <Small muted>{t('fpHouseholdSynced', lang)}</Small>
        ) : (
          <Small muted>{t('acctWhyBody2', lang)}</Small>
        )}
      </View>
      <Button
        title={t('acctHouseholdSave', lang, { label: householdText({ adults, children }, lang) })}
        variant="accent"
        onPress={() => onSave({ adults, children })}
        style={{ marginTop: 4 }}
      />
      <Pressy onPress={onSkip} haptics="select" style={{ alignSelf: 'center', padding: 8 }}>
        <Small muted>{t('plannerNudgeLater', lang)}</Small>
      </Pressy>
    </View>
  );
}

/**
 * One count with a − / + stepper. Shared with the meal planner's family sheet (PlannerModeSheet).
 * The three wording props are optional: left out, they read as they always did in English.
 */
export function Counter({
  label,
  hint,
  fewerLabel = `Fewer ${String(label).toLowerCase()}`,
  moreLabel = `More ${String(label).toLowerCase()}`,
  noneLabel = 'None',
  value,
  min,
  max,
  onChange,
  Icon,
  tint,
}) {
  const step = (d) => {
    const next = Math.min(max, Math.max(min, value + d));
    if (next === value) {
      haptic.warning();
      return;
    }
    haptic.select();
    onChange(next);
  };
  // One little figure per person, up to six; beyond that the number says it.
  const shown = Math.min(value, 6);
  return (
    <View style={styles.counter}>
      <View style={{ flex: 1 }}>
        <Text variant="bodyMedium">{label}</Text>
        <Small muted>{hint}</Small>
        <View style={styles.people}>
          {Array.from({ length: shown }, (_, i) => (
            <View key={i} style={[styles.person, { backgroundColor: tint }]}>
              <Icon size={14} color={colors.leafDeep} strokeWidth={2.2} />
            </View>
          ))}
          {value > shown ? <Small muted>+{value - shown}</Small> : null}
          {value === 0 ? <Small muted>{noneLabel}</Small> : null}
        </View>
      </View>
      <View style={styles.stepper}>
        <Pressy
          onPress={() => step(-1)}
          haptics="none"
          style={styles.btn}
          accessibilityLabel={fewerLabel}
        >
          <Minus size={18} color={colors.inkOnDark} strokeWidth={2.5} />
        </Pressy>
        <Text variant="h2" color={colors.sprout} style={styles.figure}>
          {value}
        </Text>
        <Pressy
          onPress={() => step(1)}
          haptics="none"
          style={styles.btn}
          accessibilityLabel={moreLabel}
        >
          <Plus size={18} color={colors.inkOnDark} strokeWidth={2.5} />
        </Pressy>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  why: {
    gap: 6,
    padding: 12,
    borderRadius: 14,
    backgroundColor: 'rgba(30,122,76,0.07)',
    marginTop: 2,
  },
  counter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    borderRadius: radius.lg,
    backgroundColor: 'rgba(255,255,255,0.8)',
    borderWidth: StyleSheet.hairlineWidth * 2,
    borderColor: colors.hairline,
  },
  people: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 8, minHeight: 26 },
  person: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.night,
    borderRadius: radius.pill,
    height: 48,
  },
  btn: { width: 46, height: 48, alignItems: 'center', justifyContent: 'center' },
  figure: { width: 34, textAlign: 'center' },
});
