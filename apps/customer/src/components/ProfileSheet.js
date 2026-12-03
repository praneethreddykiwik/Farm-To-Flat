import React, { forwardRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useDispatch, useSelector } from 'react-redux';
import { Button, Chip, Input, Label, Sheet, Small } from '../ui';
import { colors } from '../theme';
import {
  profileUpdated,
  providerSet,
  selectProfile,
  selectProvider,
} from '../features/plan/planSlice';
import { dailyTargets } from '../lib/nutrition';
import { env } from '../lib/env';
import { selectLanguage } from '../features/ui/uiSlice';
import { t } from '../lib/i18n';
import { ACCT_DIET_KEYS } from '../lib/i18n-acct';

// The second of each pair is the KEY of the word shown (see lib/i18n-acct.js); the first is what
// is stored and sent to the planner, and never changes with the language.
const GOALS = [
  ['lose', 'acctGoal_lose'],
  ['maintain', 'acctGoal_maintain'],
  ['muscle', 'acctGoal_muscle'],
  ['gain', 'acctGoal_gain'],
];
const ACTIVITY = [
  ['sedentary', 'acctActivity_sedentary'],
  ['moderate', 'acctActivity_moderate'],
  ['active', 'acctActivity_active'],
];
const DIETS = ['vegetarian', 'vegetarian + eggs', 'non-vegetarian', 'vegan'];
// Common allergens / dislikes to exclude with one tap. The planner drops these from items AND steps.
// These English words are what is stored and sent; the word shown is `acctAvoid_<word>`.
const AVOID_OPTIONS = [
  'Eggs',
  'Chicken',
  'Mutton',
  'Prawns',
  'Dairy',
  'Peanuts',
  'Gluten',
  'Soy',
  'Onion',
  'Garlic',
  'Brinjal',
  'Okra',
  'Mushroom',
];
// One-tap meal-timing / cooking rules appended to the standing instructions. Left in English on
// purpose: the chip shows exactly the words it types into the box, and those go to the planner.
const INSTRUCTION_PRESETS = [
  'No acidic foods at lunch',
  'Light dinner',
  'High-protein breakfast',
  'Dinner before 8 pm',
  'Under 20 min to cook',
];

/**
 * The customer's standing profile and instructions. Everything here is sent with every plan request,
 * so the planner follows it without being asked again ("customization the AI keeps").
 */
export const ProfileSheet = /** @type {any} */ (
  forwardRef(function ProfileSheet(/** @type {any} */ { onSaved }, ref) {
    const dispatch = useDispatch();
    const saved = useSelector(selectProfile);
    const provider = useSelector(selectProvider);
    const lang = useSelector(selectLanguage);
    const [p, setP] = useState(saved);
    const set = (k, v) => setP((x) => ({ ...x, [k]: v }));
    const isExcluded = (n) => (p.excludes || []).includes(n);
    const toggleExclude = (n) =>
      setP((x) => {
        const cur = x.excludes || [];
        return { ...x, excludes: cur.includes(n) ? cur.filter((v) => v !== n) : [...cur, n] };
      });
    const addInstruction = (text) =>
      setP((x) => {
        const cur = (x.customInstructions || '').trim();
        if (cur.toLowerCase().includes(text.toLowerCase())) return x;
        return { ...x, customInstructions: cur ? `${cur}. ${text}` : text };
      });
    const isNonVegDiet = p.diet === 'non-vegetarian';
    const targets = dailyTargets(p);
    const both = !!env.groqKey && !!env.geminiKey;

    const save = () => {
      dispatch(profileUpdated(p));
      onSaved?.();
      /** @type {any} */ (ref)?.current?.dismiss();
    };

    return (
      <Sheet
        ref={ref}
        title={t('acctAboutTitle', lang)}
        subtitle={t('acctAboutSub', lang)}
        scroll
        snapPoints={['88%']}
        keyboard
      >
        <ScrollView
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ gap: 16, paddingBottom: 24 }}
        >
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Input
              label={t('acctAge', lang)}
              value={String(p.age || '')}
              onChangeText={(v) => set('age', v.replace(/\D/g, ''))}
              keyboardType="number-pad"
              placeholder="24"
              style={{ flex: 1 }}
            />
            <Input
              label={t('acctWeight', lang)}
              value={String(p.weightKg || '')}
              onChangeText={(v) => set('weightKg', v.replace(/[^\d.]/g, ''))}
              keyboardType="decimal-pad"
              placeholder="70"
              style={{ flex: 1 }}
            />
            <Input
              label={t('acctHeight', lang)}
              value={String(p.heightCm || '')}
              onChangeText={(v) => set('heightCm', v.replace(/\D/g, ''))}
              keyboardType="number-pad"
              placeholder="172"
              style={{ flex: 1 }}
            />
          </View>

          <View>
            <Label style={{ marginBottom: 8 }}>{t('acctSex', lang)}</Label>
            <View style={styles.chips}>
              {[
                ['male', 'acctSex_male'],
                ['female', 'acctSex_female'],
              ].map(([k, l]) => (
                <Chip
                  key={k}
                  label={t(l, lang)}
                  selected={p.sex === k}
                  onPress={() => set('sex', k)}
                />
              ))}
            </View>
          </View>

          <View>
            <Label style={{ marginBottom: 8 }}>{t('acctGoal', lang)}</Label>
            <View style={styles.chips}>
              {GOALS.map(([k, l]) => (
                <Chip
                  key={k}
                  label={t(l, lang)}
                  selected={p.goal === k}
                  onPress={() => set('goal', k)}
                />
              ))}
            </View>
          </View>

          <View>
            <Label style={{ marginBottom: 8 }}>{t('acctActivity', lang)}</Label>
            <View style={styles.chips}>
              {ACTIVITY.map(([k, l]) => (
                <Chip
                  key={k}
                  label={t(l, lang)}
                  selected={p.activity === k}
                  onPress={() => set('activity', k)}
                />
              ))}
            </View>
          </View>

          <View>
            <Label style={{ marginBottom: 8 }}>{t('acctDiet', lang)}</Label>
            <View style={styles.chips}>
              {DIETS.map((d) => (
                <Chip
                  key={d}
                  label={t(ACCT_DIET_KEYS[d], lang)}
                  selected={p.diet === d}
                  onPress={() => set('diet', d)}
                />
              ))}
            </View>
          </View>

          <View>
            <Label style={{ marginBottom: 8 }}>{t('acctMealsADay', lang)}</Label>
            <View style={styles.chips}>
              {[2, 3, 4].map((n) => (
                <Chip
                  key={n}
                  label={t('acctMealsN', lang, { n })}
                  selected={Number(p.mealsPerDay) === n}
                  onPress={() => set('mealsPerDay', n)}
                />
              ))}
            </View>
          </View>

          <View>
            <Label style={{ marginBottom: 8 }}>{t('acctCheatDays', lang)}</Label>
            <View style={styles.chips}>
              {[0, 1, 2, 3].map((n) => (
                <Chip
                  key={n}
                  label={n === 0 ? t('acctZeroDays', lang) : `${n}`}
                  selected={Number(p.cheatDaysPerWeek ?? 0) === n}
                  onPress={() => set('cheatDaysPerWeek', n)}
                />
              ))}
            </View>
            <Small muted style={{ marginTop: 6 }}>
              {t('acctCheatNote', lang)}
            </Small>
          </View>

          <View>
            <Label style={{ marginBottom: 8 }}>{t('acctCookingStyle', lang)}</Label>
            <View style={styles.chips}>
              {[
                ['south', 'acctRegion_south'],
                ['north', 'acctRegion_north'],
                ['both', 'acctRegion_both'],
              ].map(([k, l]) => (
                <Chip
                  key={k}
                  label={t(l, lang)}
                  selected={(p.region || 'south') === k}
                  onPress={() => set('region', k)}
                />
              ))}
            </View>
          </View>

          {isNonVegDiet ? (
            <View>
              <Label style={{ marginBottom: 8 }}>{t('acctNonVegDays', lang)}</Label>
              <View style={styles.chips}>
                {[0, 1, 2, 3, 4, 5].map((n) => (
                  <Chip
                    key={n}
                    label={n === 0 ? t('acctZeroDays', lang) : `${n}`}
                    selected={Number(p.nonVegDaysPerWeek ?? 4) === n}
                    onPress={() => set('nonVegDaysPerWeek', n)}
                  />
                ))}
              </View>
              <Small muted style={{ marginTop: 6 }}>
                {t('acctNonVegNote', lang)}
              </Small>
            </View>
          ) : null}

          <View>
            <Label style={{ marginBottom: 8 }}>{t('acctAvoid', lang)}</Label>
            <View style={styles.chips}>
              {AVOID_OPTIONS.map((a) => (
                <Chip
                  key={a}
                  label={t(`acctAvoid_${a}`, lang)}
                  selected={isExcluded(a)}
                  onPress={() => toggleExclude(a)}
                />
              ))}
            </View>
            <Small muted style={{ marginTop: 6 }}>
              {t('acctAvoidNote', lang)}
            </Small>
            <Input
              value={p.avoid}
              onChangeText={(v) => set('avoid', v)}
              placeholder={t('acctAvoidPh', lang)}
              style={{ marginTop: 10 }}
            />
          </View>

          <View>
            <Label style={{ marginBottom: 8 }}>{t('acctInstructions', lang)}</Label>
            <View style={styles.chips}>
              {INSTRUCTION_PRESETS.map((preset) => (
                <Chip key={preset} label={preset} onPress={() => addInstruction(preset)} />
              ))}
            </View>
            <Input
              value={p.customInstructions}
              onChangeText={(v) => set('customInstructions', v)}
              placeholder={t('acctInstructionsPh', lang)}
              multiline
              numberOfLines={3}
              style={{ marginTop: 10 }}
              hint={t('acctInstructionsHint', lang)}
            />
          </View>

          {both ? (
            <View>
              <Label style={{ marginBottom: 8 }}>{t('acctEngine', lang)}</Label>
              <View style={styles.chips}>
                <Chip
                  label="Groq"
                  selected={(provider || env.aiProvider) === 'groq'}
                  onPress={() => dispatch(providerSet('groq'))}
                />
                <Chip
                  label="Gemini"
                  selected={(provider || env.aiProvider) === 'gemini'}
                  onPress={() => dispatch(providerSet('gemini'))}
                />
              </View>
            </View>
          ) : null}

          <View style={styles.targets}>
            <Small color={colors.ink2}>
              {t('acctDailyTarget', lang)}{' '}
              <Small style={{ fontFamily: 'IBMPlexMono_500Medium' }}>
                {t('acctTargetValue', lang, { kcal: targets.kcal, protein: targets.protein })}
              </Small>
            </Small>
            <Small muted style={{ fontSize: 11, marginTop: 4 }}>
              {targets.method}
            </Small>
          </View>

          <Button title={t('acctSave', lang)} onPress={save} />
        </ScrollView>
      </Sheet>
    );
  })
);

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  targets: { backgroundColor: 'rgba(255,255,255,0.55)', borderRadius: 14, padding: 12 },
});
