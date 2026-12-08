import React, { forwardRef, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSelector } from 'react-redux';
import { Baby, UserRound, X } from 'lucide-react-native';
import { Button, Pressy, Sheet, Small } from '../ui';
import { colors } from '../theme';
import { Counter } from './HouseholdSheet';
import { MAX_ADULTS, MAX_CHILDREN, familyLabel } from '../lib/familyPlan';
import { t } from '../lib/i18n';
import { selectLanguage } from '../features/ui/uiSlice';

/**
 * "Plan for my family" — the two counts behind a family meal plan (Rapture7 row 8).
 *
 * Opened from the planner's "My family" choice and its "Change" link. `onSave` saves on the
 * server and resolves true only when the server said so; the sheet closes only then. Closing it any
 * other way (X, swipe, "Not now") changes nothing.
 *
 * @param {{ initial: {adults:number, children:number}, onSave: (h: {adults:number, children:number}) => Promise<boolean> }} props
 */
export const PlannerModeSheet = /** @type {any} */ (
  forwardRef(function PlannerModeSheet(/** @type {any} */ { initial, onSave }, ref) {
    const lang = useSelector(selectLanguage);
    const [adults, setAdults] = useState(initial?.adults ?? 2);
    const [children, setChildren] = useState(initial?.children ?? 0);
    const [busy, setBusy] = useState(false);
    // A fresh opening starts from what is saved now, not from an earlier unsaved edit.
    useEffect(() => {
      setAdults(initial?.adults ?? 2);
      setChildren(initial?.children ?? 0);
    }, [initial?.adults, initial?.children]);

    const save = async () => {
      if (busy) return;
      setBusy(true);
      try {
        const ok = await onSave({ adults, children });
        if (ok) /** @type {any} */ (ref)?.current?.dismiss();
      } finally {
        setBusy(false);
      }
    };
    const label = familyLabel({ mode: 'family', adults, children }, lang);

    return (
      <Sheet ref={ref} title={t('fpSheetTitle', lang)} subtitle={t('fpSheetSub', lang)}>
        <View style={{ gap: 12 }}>
          <Pressy
            onPress={() => /** @type {any} */ (ref)?.current?.dismiss()}
            haptics="select"
            style={styles.close}
            accessibilityLabel={t('close', lang)}
          >
            <X size={18} color={colors.ink2} />
          </Pressy>
          <Counter
            label={t('fpAdultsLabel', lang)}
            hint={t('fpAdultsHint', lang)}
            value={adults}
            min={1}
            max={MAX_ADULTS}
            onChange={setAdults}
            Icon={UserRound}
            tint={colors.mint}
          />
          <Counter
            label={t('fpChildrenLabel', lang)}
            hint={t('fpChildrenHint', lang)}
            value={children}
            min={0}
            max={MAX_CHILDREN}
            onChange={setChildren}
            Icon={Baby}
            tint={colors.butter}
          />
          <View style={styles.why}>
            <Small muted>{t('fpPrivacy', lang)}</Small>
          </View>
          <Button
            title={t('fpSave', lang, { label })}
            variant="accent"
            loading={busy}
            onPress={save}
            style={{ marginTop: 4 }}
          />
          <Pressy
            onPress={() => /** @type {any} */ (ref)?.current?.dismiss()}
            haptics="select"
            style={{ alignSelf: 'center', padding: 8 }}
          >
            <Small muted>{t('fpNotNow', lang)}</Small>
          </Pressy>
        </View>
      </Sheet>
    );
  })
);

const styles = StyleSheet.create({
  close: { alignSelf: 'flex-end', padding: 6, marginBottom: -8 },
  why: {
    gap: 6,
    padding: 12,
    borderRadius: 14,
    backgroundColor: 'rgba(30,122,76,0.07)',
    marginTop: 2,
  },
});
