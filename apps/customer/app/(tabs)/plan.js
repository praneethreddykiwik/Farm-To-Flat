import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { Redirect, useFocusEffect, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useDispatch, useSelector } from 'react-redux';
import Animated, { FadeIn, FadeInDown, FadeOut } from 'react-native-reanimated';
import {
  CalendarDays,
  Sparkles,
  UserRound,
  AlertTriangle,
  ArrowRight,
  Utensils,
} from 'lucide-react-native';
import {
  Ambient,
  Button,
  Chip,
  Display,
  Glass,
  Label,
  Pressy,
  Sheet,
  Small,
  Text,
  Title,
} from '../../src/ui';
import { CartBar } from '../../src/components/CartBar';
import { ConfirmBanner } from '../../src/components/ConfirmBanner';
import { JourneyStrip } from '../../src/components/JourneyStrip';
import { NutritionBars } from '../../src/components/NutritionBars';
import { ScoreBar } from '../../src/components/ScoreBar';
import { MealCard } from '../../src/components/MealCard';
import { PlanShoppingList } from '../../src/components/PlanShoppingList';
import { ProfileSheet } from '../../src/components/ProfileSheet';
import { PlannerModeSheet } from '../../src/components/PlannerModeSheet';
import {
  useAiPlanMutation,
  useGetCatalogQuery,
  useMealHouseholdQuery,
  useMealHouseholdSaveMutation,
} from '../../src/api/api';
import { selectHousehold, setHousehold } from '../../src/features/household/householdSlice';
import { familyLabel } from '../../src/lib/familyPlan';
import { t } from '../../src/lib/i18n';
import {
  draftSet,
  planScheduled,
  remindersAttached,
  selectDraft,
  selectProfile,
  selectProvider,
  selectScheduled,
} from '../../src/features/plan/planSlice';
import { showToast, selectLanguage } from '../../src/features/ui/uiSlice';
import { selectPlannerAllowed, selectPlannerNeedsConsent } from '../../src/features/role/roleSlice';
import { PlannerConsent } from '../../src/components/PlannerConsent';
import { generatePlan } from '../../src/lib/ai';
import { track } from '../../src/lib/tracking';
import { NUTRITION_SOURCE } from '../../src/lib/nutrition';
import { scheduleOrderReminders } from '../../src/lib/reminders';
import {
  addDaysISO,
  dayNumber,
  dayShort,
  monthShort,
  relativeDayLabel,
  todayISO,
} from '../../src/lib/dates';
import { haptic } from '../../src/lib/haptics';
import { colors, fonts, radius } from '../../src/theme';

// Labels are KEYS into the translation table (src/lib/i18n-meal.js), read at render time.
const HORIZONS = [
  ['meal', 'mealOneMeal'],
  ['day', 'mealHorizonToday'],
  ['week', 'mealThisWeek'],
  ['month', 'mealHorizonMonth'],
];
const MEALS = [1, 2, 3, 4];
const PROMPTS = ['mealPrompt1', 'mealPrompt2', 'mealPrompt3', 'mealPrompt4'];

export default function Plan() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const dispatch = useDispatch();
  // WP-6: super admin, or a customer the server lets in; one who still has to say yes sees the
  // consent card instead of the planner.
  const aiVisible = useSelector(selectPlannerAllowed);
  const needsConsent = useSelector(selectPlannerNeedsConsent);
  const lang = useSelector(selectLanguage);
  const profile = useSelector(selectProfile);
  const provider = useSelector(selectProvider);
  const draft = useSelector(selectDraft);
  const scheduled = useSelector(selectScheduled);

  const catalog = useGetCatalogQuery();
  const products = useMemo(() => catalog.data?.products || [], [catalog.data]);
  const [aiPlan] = useAiPlanMutation();
  const productsById = useMemo(
    () => Object.fromEntries(products.map((p) => [p.id, p])),
    [products],
  );
  const [horizon, setHorizon] = useState(/** @type {any} */ ('day'));
  const [mealsPerDay, setMealsPerDay] = useState(Number(profile.mealsPerDay) || 3);
  const [request, setRequest] = useState('');
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState('');
  const [error, setError] = useState(null);
  const [startDate, setStartDate] = useState(addDaysISO(todayISO(), 1));
  const profileSheet = useRef(null);
  const scheduleSheet = useRef(null);
  const scrollRef = useRef(null);
  const profileReady = !!profile.age;

  // Rapture7 row 8: "Just me" or "My family", kept on the account (GET/PUT /meals/household).
  // null = not chosen yet: asked once, at first use; changeable any time below.
  const phoneHousehold = useSelector(selectHousehold);
  const hhQuery = useMealHouseholdQuery(undefined, { skip: !aiVisible });
  const [saveHousehold, saveHouseholdState] = useMealHouseholdSaveMutation();
  const planFor = hhQuery.data?.household || null;
  const chosen = !!planFor;
  const isFamily = planFor?.mode === 'family';
  const familySheet = useRef(null);
  const [askChoice, setAskChoice] = useState(false);
  const familyInitial = useMemo(
    () => ({
      adults: planFor?.adults || phoneHousehold?.adults || 2,
      children: planFor?.children ?? phoneHousehold?.children ?? 0,
    }),
    [planFor?.adults, planFor?.children, phoneHousehold?.adults, phoneHousehold?.children],
  );
  const savedFamilyLabel = planFor?.adults
    ? familyLabel({ mode: 'family', adults: planFor.adults, children: planFor.children }, lang)
    : '';

  const chooseJustMe = async () => {
    if (saveHouseholdState.isLoading) return;
    try {
      await saveHousehold({ mode: 'personal' }).unwrap();
      setAskChoice(false);
      haptic.success();
      dispatch(showToast({ title: t('fpSavedMe', lang), tone: 'success' }));
    } catch {
      haptic.error();
      dispatch(showToast({ title: t('fpSaveFailed', lang), tone: 'error' }));
    }
  };
  /** Saved on the server first; the phone's own copy follows only once the server said so. */
  const saveFamily = async ({ adults, children }) => {
    try {
      await saveHousehold({ mode: 'family', adults, children }).unwrap();
      dispatch(setHousehold({ adults, children }));
      setAskChoice(false);
      haptic.success();
      dispatch(
        showToast({
          title: t('fpSaved', lang, {
            label: familyLabel({ mode: 'family', adults, children }, lang),
          }),
          tone: 'success',
        }),
      );
      return true;
    } catch {
      haptic.error();
      dispatch(showToast({ title: t('fpSaveFailed', lang), tone: 'error' }));
      return false;
    }
  };
  // Usage for the admin's Meal planner tab. Only for people who can actually use it.
  useFocusEffect(
    useCallback(() => {
      if (aiVisible) track('planner_opened', {});
    }, [aiVisible]),
  );

  const run = async () => {
    if (!profileReady) {
      profileSheet.current?.present();
      return;
    }
    // Asked once, at first use. If the choice could not be loaded, plan for one person rather than
    // block the planner on it (the row above says so and offers to try again).
    if (!chosen && !hhQuery.isError) {
      setAskChoice(true);
      haptic.warning();
      dispatch(showToast({ title: t('fpWhoFor', lang), tone: 'neutral' }));
      return;
    }
    const mode = isFamily ? 'family' : 'personal';
    setBusy(true);
    setError(null);
    haptic.soft();
    try {
      const plan = await generatePlan({
        profile: { ...profile, mealsPerDay },
        request,
        horizon,
        products,
        lang,
        provider: provider || undefined,
        onProgress: setStage,
        serverPlan: (body) => aiPlan(body).unwrap(),
        household: isFamily ? planFor : { mode: 'personal' },
      });
      dispatch(draftSet(plan));
      track('plan_generated', { horizon, mode: plan.household?.mode || mode });
      haptic.success();
      setTimeout(() => scrollRef.current?.scrollTo({ y: 420, animated: true }), 250);
    } catch (e) {
      haptic.error();
      setError(e?.message || t('mealPlannerDown', lang));
    } finally {
      setBusy(false);
    }
  };

  const schedule = async (withReminder) => {
    if (!draft) return;
    const days = draft.days.map((d, i) => ({
      date: addDaysISO(startDate, i),
      meals: d.meals,
      totals: d.totals,
    }));
    const entry = {
      id: `sched_${Date.now().toString(36)}`,
      planId: draft.id,
      title: draft.title,
      horizon: draft.horizon,
      startDate,
      days,
      shopping: draft.shopping,
      targets: draft.targets,
      // Who the plan feeds (mode + two counts + portion factor): the calendar, "Confirm tomorrow"
      // and the island card order family-sized quantities from it.
      household: draft.household || { mode: 'personal' },
      reminderIds: [],
    };
    dispatch(planScheduled(entry));
    track('plan_scheduled', {
      horizon: entry.horizon,
      days: entry.days.length,
      mode: entry.household.mode === 'family' ? 'family' : 'personal',
    });
    scheduleSheet.current?.dismiss();
    if (withReminder) {
      const ids = await scheduleOrderReminders(entry);
      dispatch(remindersAttached({ id: entry.id, reminderIds: ids }));
      dispatch(
        showToast({
          title: ids.length
            ? t('mealReminderSet', lang, { date: addDaysISO(startDate, -1) })
            : t('mealPlanAddedNoNotif', lang),
          tone: ids.length ? 'success' : 'neutral',
        }),
      );
    } else {
      dispatch(showToast({ title: t('mealAddedToCalendar', lang), tone: 'success' }));
    }
    haptic.success();
    router.push('/calendar');
  };

  const dateStrip = Array.from({ length: 10 }, (_, i) => addDaysISO(todayISO(), i));

  // Hard client gate: the AI planner is super-admin only. Hiding the tab isn't enough — the route is
  // still reachable by deep link (f2f://plan) — so a normal customer who lands here is sent back to
  // the shop. The server enforces the same rule on /ai/plan, which is the real boundary.
  if (needsConsent) return <PlannerConsent />;
  if (!aiVisible) return <Redirect href="/(tabs)" />;

  return (
    <View style={styles.root}>
      <Ambient />
      {/* keyboardVerticalOffset keeps the tab bar clear; 'padding' alone clipped the page height,
          which stopped the generated plan from scrolling into view. */}
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={0}
        style={{ flex: 1 }}
        enabled={false}
      >
        <ScrollView
          ref={scrollRef}
          contentContainerStyle={{
            paddingTop: insets.top + 12,
            paddingHorizontal: 20,
            paddingBottom: 220,
          }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          automaticallyAdjustKeyboardInsets
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              {/* Not "Your dietitian": dietitian and nutritionist are protected professional titles
                  (National Commission for Allied and Healthcare Professions Act, 2021). This is a
                  planning tool, and it says so. */}
              <Display>{t('mealPlannerTitle', lang)}</Display>
              <Small muted style={{ marginTop: 4 }}>
                {t('mealPlannerSub', lang)}
              </Small>
            </View>
            <Pressy
              onPress={() => profileSheet.current?.present()}
              haptics="select"
              accessibilityLabel={t('mealYourProfile', lang)}
            >
              <Glass radius={radius.pill} innerStyle={styles.iconBtn}>
                <UserRound size={20} color={colors.ink} />
                {!profileReady ? <View style={styles.dot} /> : null}
              </Glass>
            </Pressy>
          </View>

          {!profileReady ? (
            <Pressy
              onPress={() => profileSheet.current?.present()}
              haptics="soft"
              scale={0.985}
              style={{ marginTop: 16 }}
              accessibilityLabel={t('mealSetupA11y', lang)}
            >
              <Glass tone="dark" radius={radius.lg} innerStyle={styles.calRow}>
                <View style={styles.setupIcon}>
                  <Sparkles size={20} color={colors.ink} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text variant="bodyMedium" color={colors.inkOnDark}>
                    {t('mealSetupTitle', lang)}
                  </Text>
                  <Small color="rgba(243,245,239,0.7)">{t('mealSetupBody', lang)}</Small>
                </View>
                <ArrowRight size={18} color={colors.sprout} />
              </Glass>
            </Pressy>
          ) : null}

          {scheduled.length ? (
            <>
              <Pressy
                onPress={() => router.push('/calendar')}
                haptics="soft"
                scale={0.985}
                style={{ marginTop: 16 }}
              >
                <Glass tone="dark" radius={radius.lg} innerStyle={styles.calRow}>
                  <CalendarDays size={20} color={colors.sprout} />
                  <View style={{ flex: 1 }}>
                    <Text variant="bodyMedium" color={colors.inkOnDark}>
                      {t(scheduled.length > 1 ? 'mealPlansOnCalMany' : 'mealPlansOnCalOne', lang, {
                        n: scheduled.length,
                      })}
                    </Text>
                    <Small color="rgba(243,245,239,0.7)">{t('mealPlansOnCalSub', lang)}</Small>
                  </View>
                  <ArrowRight size={18} color={colors.sprout} />
                </Glass>
              </Pressy>
            </>
          ) : null}

          {/* Always here, plan or no plan: the tracker compares against the calendar when there is one. */}
          <Pressy
            onPress={() => router.push('/meal-checkin')}
            haptics="soft"
            scale={0.985}
            style={{ marginTop: 12 }}
          >
            <Glass radius={radius.lg} innerStyle={styles.calRow}>
              <Utensils size={20} color={colors.leafDeep} />
              <View style={{ flex: 1 }}>
                <Text variant="bodyMedium">{t('mealTrackerTitle', lang)}</Text>
                <Small muted>{t('mealTrackerSub', lang)}</Small>
              </View>
              <ArrowRight size={18} color={colors.leafDeep} />
            </Glass>
          </Pressy>

          <ConfirmBanner style={{ marginTop: 12 }} />

          <JourneyStrip style={{ marginTop: 16 }} />

          <Label style={{ marginTop: 22, marginBottom: 8 }}>{t('fpWhoFor', lang)}</Label>
          {hhQuery.isError && !chosen ? (
            <Glass radius={radius.md} innerStyle={styles.errorBox}>
              <AlertTriangle size={18} color={colors.amber} />
              <Small color={colors.ink2} style={{ flex: 1 }}>
                {t('fpLoadFailed', lang)}
              </Small>
              <Pressy onPress={() => hhQuery.refetch()} haptics="select">
                <Small color={colors.leafDeep}>{t('fpRetry', lang)}</Small>
              </Pressy>
            </Glass>
          ) : (
            <>
              <View style={[styles.chips, askChoice && !chosen ? styles.ask : null]}>
                <Chip
                  label={t('fpJustMe', lang)}
                  selected={chosen && !isFamily}
                  onPress={chooseJustMe}
                />
                <Chip
                  label={
                    isFamily && savedFamilyLabel
                      ? `${t('fpMyFamily', lang)} (${savedFamilyLabel})`
                      : t('fpMyFamily', lang)
                  }
                  selected={isFamily}
                  onPress={() => familySheet.current?.present()}
                />
                {isFamily ? (
                  <Pressy
                    onPress={() => familySheet.current?.present()}
                    haptics="select"
                    style={{ justifyContent: 'center', paddingHorizontal: 6 }}
                  >
                    <Small color={colors.leafDeep}>{t('fpChange', lang)}</Small>
                  </Pressy>
                ) : null}
              </View>
              {!chosen && !hhQuery.isLoading ? (
                <Small muted style={{ marginTop: 6 }}>
                  {t('fpChooseOnce', lang)}
                </Small>
              ) : isFamily ? (
                <Small muted style={{ marginTop: 6 }}>
                  {t('fpFamilyNote', lang, { share: planFor.childPortion ?? 0.6 })}
                </Small>
              ) : null}
            </>
          )}

          <Label style={{ marginTop: 18, marginBottom: 8 }}>{t('mealPlanFor', lang)}</Label>
          <View style={styles.chips}>
            {HORIZONS.map(([k, l]) => (
              <Chip
                key={k}
                label={t(l, lang)}
                selected={horizon === k}
                onPress={() => setHorizon(k)}
              />
            ))}
          </View>

          {horizon !== 'meal' ? (
            <>
              <Label style={{ marginTop: 18, marginBottom: 8 }}>{t('mealMealsADay', lang)}</Label>
              <View style={styles.chips}>
                {MEALS.map((n) => (
                  <Chip
                    key={n}
                    label={n === 1 ? t('mealOneMeal', lang) : t('mealNMeals', lang, { n })}
                    selected={mealsPerDay === n}
                    onPress={() => setMealsPerDay(n)}
                  />
                ))}
              </View>
            </>
          ) : null}

          <Label style={{ marginTop: 18, marginBottom: 8 }}>{t('mealTellPlanner', lang)}</Label>
          <Glass radius={radius.lg} innerStyle={styles.inputWrap}>
            <TextInput
              value={request}
              onChangeText={setRequest}
              placeholder={
                profileReady
                  ? t('mealRequestEg', lang, { prompt: t(PROMPTS[0], lang) })
                  : t('mealRequestNoProfile', lang)
              }
              placeholderTextColor={colors.ink3}
              multiline
              style={styles.input}
              editable={!busy}
            />
          </Glass>
          <View style={[styles.chips, { marginTop: 10 }]}>
            {PROMPTS.map((p) => (
              <Chip key={p} label={t(p, lang)} onPress={() => setRequest(t(p, lang))} />
            ))}
          </View>

          <View style={{ marginTop: 16 }}>
            <Button
              title={
                busy
                  ? stage || t('mealPlanning', lang)
                  : profileReady
                    ? t('mealBuildPlan', lang)
                    : t('mealSetupProfile', lang)
              }
              onPress={run}
              loading={busy}
              variant="accent"
              icon={<Sparkles size={18} color={colors.ink} />}
            />
            {profileReady ? (
              <Small muted center style={{ marginTop: 8 }}>
                {t(
                  profile.customInstructions ? 'mealProfileLineFollows' : 'mealProfileLine',
                  lang,
                  {
                    age: profile.age,
                    goal: profile.goal,
                    diet: profile.diet,
                    meals:
                      horizon === 'meal'
                        ? t('mealProfileOneMeal', lang)
                        : t('mealProfileMealsADay', lang, { n: mealsPerDay }),
                  },
                )}
                {isFamily && savedFamilyLabel ? ` · ${savedFamilyLabel}` : ''}
              </Small>
            ) : null}
          </View>

          {error ? (
            <Animated.View
              entering={FadeInDown.duration(240)}
              exiting={FadeOut}
              style={{ marginTop: 14 }}
            >
              <Glass radius={radius.md} innerStyle={styles.errorBox}>
                <AlertTriangle size={18} color={colors.tomato} />
                <Small color={colors.tomato} style={{ flex: 1 }}>
                  {error}
                </Small>
              </Glass>
            </Animated.View>
          ) : null}

          {draft ? (
            <Animated.View entering={FadeIn.duration(300)} style={{ marginTop: 28 }}>
              <Label>{t('mealYourPlan', lang)}</Label>
              <Title style={{ marginTop: 2 }}>{draft.title}</Title>
              {draft.summary ? (
                <Small color={colors.ink2} style={{ marginTop: 4 }}>
                  {draft.summary}
                </Small>
              ) : null}

              <Animated.View
                entering={FadeInDown.delay(100).duration(360).springify().damping(18)}
                style={{ marginTop: 14 }}
              >
                <Glass tone="dark" radius={radius.xl} innerStyle={{ padding: 18 }}>
                  <View style={styles.coverHead}>
                    <Text variant="bodyMedium" color={colors.inkOnDark}>
                      {draft.days.length > 1
                        ? t('mealAvgDayProduce', lang)
                        : t('mealFromProduce', lang)}
                    </Text>
                    <Small color="rgba(243,245,239,0.6)">{t('mealOfDailyTarget', lang)}</Small>
                  </View>
                  <NutritionBars
                    totals={draft.averageDay}
                    targets={draft.targets}
                    dark
                    caption={t('mealComputedFrom', lang, { source: NUTRITION_SOURCE })}
                  />
                </Glass>
              </Animated.View>

              <Animated.View
                entering={FadeInDown.delay(220).duration(360).springify().damping(18)}
                style={{ marginTop: 12 }}
              >
                <Glass radius={radius.lg} innerStyle={{ padding: 16 }}>
                  <ScoreBar
                    percent={draft.score}
                    label={t('mealGoalCoverage', lang)}
                    caption={t(draft.scaled ? 'mealScoreCaptionScaled' : 'mealScoreCaption', lang, {
                      days: draft.days.length,
                      nonVeg: draft.nonVegDays,
                      scaled: draft.scaled,
                    })}
                  />
                </Glass>
              </Animated.View>

              {draft.cautions?.length ? (
                <View style={{ marginTop: 12, gap: 6 }}>
                  {draft.cautions.map((c, i) => (
                    <View key={i} style={styles.caution}>
                      <AlertTriangle size={14} color={colors.amber} />
                      <Small color={colors.ink2} style={{ flex: 1 }}>
                        {c}
                      </Small>
                    </View>
                  ))}
                </View>
              ) : null}

              {draft.days.map((d, di) => (
                <View key={d.day} style={{ marginTop: 20 }}>
                  {draft.days.length > 1 ? (
                    <View style={styles.dayHead}>
                      <Text style={styles.dayTitle}>{t('mealDayN', lang, { n: d.day })}</Text>
                      <Small muted>
                        {t('mealDayTotals', lang, {
                          kcal: d.totals.kcal,
                          protein: d.totals.protein,
                        })}
                      </Small>
                    </View>
                  ) : null}
                  <View style={{ gap: 10 }}>
                    {d.meals.map((m, mi) => (
                      <MealCard
                        key={`${di}-${mi}`}
                        meal={m}
                        productsById={productsById}
                        index={mi}
                        compact={draft.days.length > 3}
                      />
                    ))}
                  </View>
                </View>
              ))}

              <Label style={{ marginTop: 26, marginBottom: 8 }}>
                {draft.days.length > 7
                  ? t('mealWhatToOrderWeek', lang)
                  : t('mealWhatToOrder', lang)}
              </Label>
              <PlanShoppingList
                shopping={draft.shopping}
                productsById={productsById}
                household={draft.household}
                onSchedule={() => scheduleSheet.current?.present()}
              />

              <Small muted center style={{ marginTop: 16, fontSize: 11 }}>
                {t('mealPlanDisclaimer', lang)}
                {__DEV__ ? ` Engine: ${draft.provider} · ${draft.model}` : ''}
              </Small>
            </Animated.View>
          ) : (
            <Animated.View entering={FadeIn.delay(200)} style={{ marginTop: 32 }}>
              <Glass radius={radius.lg} innerStyle={{ padding: 16 }}>
                <Text variant="bodyMedium">{t('mealComingSoon', lang)}</Text>
                <Small muted style={{ marginTop: 4 }}>
                  {t('mealComingSoonBody', lang)}
                </Small>
              </Glass>
            </Animated.View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>

      <ProfileSheet ref={profileSheet} />
      <PlannerModeSheet ref={familySheet} initial={familyInitial} onSave={saveFamily} />

      {/* Explicit snapPoints: dynamic sizing + the horizontal date strip inside computes a 0-height
          sheet on Android, so "Add to calendar" appeared to do nothing. A fixed height presents reliably. */}
      <Sheet
        ref={scheduleSheet}
        title={t('mealStartOn', lang)}
        subtitle={t('mealStartOnSub', lang)}
        snapPoints={['58%']}
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ flexGrow: 0, flexShrink: 0 }}
          contentContainerStyle={{ gap: 10, paddingVertical: 4, alignItems: 'center' }}
        >
          {dateStrip.map((d) => {
            const active = d === startDate;
            return (
              <Pressy key={d} onPress={() => setStartDate(d)} haptics="select">
                <View style={[styles.day, active && styles.dayActive]}>
                  <Small
                    color={active ? 'rgba(243,245,239,0.7)' : colors.ink3}
                    style={{ fontSize: 11 }}
                  >
                    {dayShort(d).toUpperCase()}
                  </Small>
                  <Text
                    style={{
                      fontFamily: fonts.display,
                      fontSize: 22,
                      lineHeight: 26,
                      color: active ? colors.sprout : colors.ink,
                      marginTop: 2,
                    }}
                  >
                    {dayNumber(d)}
                  </Text>
                  <Small
                    color={active ? 'rgba(243,245,239,0.7)' : colors.ink3}
                    style={{ fontSize: 11 }}
                  >
                    {monthShort(d)}
                  </Small>
                </View>
              </Pressy>
            );
          })}
        </ScrollView>
        <Small muted style={{ marginTop: 12 }}>
          {relativeDayLabel(startDate)} →{' '}
          {draft ? addDaysISO(startDate, draft.days.length - 1) : startDate}
        </Small>
        <Button
          title={t('mealAddAndRemind', lang)}
          onPress={() => schedule(true)}
          style={{ marginTop: 18 }}
        />
        <Button
          title={t('mealAddNoReminder', lang)}
          variant="glass"
          onPress={() => schedule(false)}
          style={{ marginTop: 10 }}
        />
      </Sheet>

      <CartBar />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  iconBtn: { width: 46, height: 46, alignItems: 'center', justifyContent: 'center' },
  dot: {
    position: 'absolute',
    top: 10,
    right: 10,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.tomato,
  },
  calRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
  setupIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.sprout,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  ask: {
    padding: 6,
    margin: -6,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: colors.amber,
  },
  inputWrap: { padding: 14 },
  input: {
    fontFamily: fonts.body,
    fontSize: 15,
    color: colors.ink,
    minHeight: 64,
    textAlignVertical: 'top',
  },
  errorBox: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12 },
  coverHead: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  caution: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  dayHead: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  dayTitle: { fontFamily: fonts.display, fontSize: 22, lineHeight: 26, color: colors.ink },
  day: {
    width: 64,
    paddingVertical: 10,
    alignItems: 'center',
    borderRadius: radius.md,
    backgroundColor: 'rgba(255,255,255,0.6)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.8)',
  },
  dayActive: { backgroundColor: colors.night, borderColor: colors.night },
});
