import { useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useDispatch, useSelector } from 'react-redux';
import { useMealDayQuery } from '../api/api';
import { selectAuth } from '../features/auth/authSlice';
import { selectProfile, selectScheduled } from '../features/plan/planSlice';
import { selectPlannerAllowed, selectEffectiveRole } from '../features/role/roleSlice';
import { showToast } from '../features/ui/uiSlice';
import { addDaysISO, todayISO } from '../lib/dates';
import { t } from '../lib/i18n';
import { deviceLang } from '../lib/lang';
import { cardToShowNow, mealIslandRoleOk } from '../lib/mealIsland';
import { mealIsland, onMealIslandAsked } from '../lib/mealIslandNative';
import {
  REMINDER_DAYS,
  armMealReminders,
  clearMealReminders,
  slotsForMeals,
} from '../lib/mealReminders';

/**
 * Keeps the next few days of meal-time reminders in step with reality: the meals actually on the
 * plan, the meals already logged today, and whether the customer wants reminders at all.
 *
 * Re-arms when any of those change and each time the app comes back to the foreground (which is
 * also how the window rolls forward a day). Mounted once, at the root.
 *
 * Reminders are ON by default once a plan is on the calendar, and can be switched off from the
 * meal-tracking screen (`profile.mealReminders`). Without a plan they stay off unless the customer
 * turns them on, in which case they follow "meals a day" from the profile.
 *
 * iPhone (iOS 26 and later), super admin, tracking agreed to: the next few meals are put up as
 * Dynamic Island cards at their time instead of notifications (lib/mealIsland.js). Everyone else,
 * and every other phone, gets the notifications exactly as before.
 */
export function useMealReminders() {
  const dispatch = useDispatch();
  const status = useSelector(selectAuth).status;
  const signedIn = status === 'signedIn';
  const enabledFor = useSelector(selectPlannerAllowed) && signedIn; // same audience as the tracker
  const { role, resolved: roleKnown } = useSelector(selectEffectiveRole);
  const profile = useSelector(selectProfile);
  // A card's "I had it" is recorded in the tracker, so the tracker must have been agreed to.
  const island = enabledFor && mealIslandRoleOk(role) && !!profile.trackingConsentAt;
  const scheduled = useSelector(selectScheduled);
  const [tick, setTick] = useState(0);
  const today = todayISO();

  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => s === 'active' && setTick((n) => n + 1));
    return () => sub.remove();
  }, []);

  const { data: day } = useMealDayQuery(today, { skip: !enabledFor });
  const loggedKey = (day?.logs || [])
    .map((l) => l.slot)
    .sort()
    .join(',');

  const mealsByDate = useMemo(() => {
    /** @type {Record<string, { slot: string, name?: string, kcal?: number }[]>} */
    const out = {};
    for (let i = 0; i < REMINDER_DAYS; i++) {
      const date = addDaysISO(today, i);
      const meals = scheduled.flatMap((p) =>
        p.days
          .filter((d) => d.date === date)
          .flatMap((d) =>
            d.meals.map((m) => ({ slot: m.slot, name: m.name, kcal: m.totals?.kcal })),
          ),
      );
      if (meals.length) out[date] = meals;
    }
    return out;
  }, [scheduled, today]);

  const hasPlan = Object.keys(mealsByDate).length > 0;
  const wanted = profile.mealReminders ?? hasPlan;
  const defaultSlots = useMemo(
    () => (profile.mealReminders === true ? slotsForMeals(profile.mealsPerDay) : []),
    [profile.mealReminders, profile.mealsPerDay],
  );

  useEffect(() => {
    if (!enabledFor || !wanted) {
      clearMealReminders();
      // Cards too. Not while the role is still loading at start-up: a card that is up must not
      // blink away each time the app opens.
      if (status === 'signedOut' || (signedIn && roleKnown && !enabledFor)) mealIsland.endAll();
      else if (enabledFor) mealIsland.endWaiting(); // reminders switched off: none to come
      return;
    }
    armMealReminders(
      {
        now: new Date(),
        dates: Array.from({ length: REMINDER_DAYS }, (_, i) => addDaysISO(today, i)),
        mealsByDate,
        defaultSlots,
        logged: { [today]: loggedKey ? loggedKey.split(',') : [] },
      },
      { island },
    );
  }, [
    enabledFor,
    wanted,
    island,
    status,
    signedIn,
    roleKnown,
    mealsByDate,
    defaultSlots,
    loggedKey,
    today,
    tick,
  ]);

  // "Show on Dynamic Island" in the tracker: the next meal's card, now.
  const latest = useRef(/** @type {any} */ (null));
  useEffect(() => {
    latest.current = { island, mealsByDate, defaultSlots, loggedKey, today };
  }, [island, mealsByDate, defaultSlots, loggedKey, today]);
  useEffect(
    () =>
      onMealIslandAsked(async () => {
        const v = latest.current;
        if (!v?.island || !mealIsland.supported()) return;
        const card = cardToShowNow({
          now: new Date(),
          dates: Array.from({ length: REMINDER_DAYS }, (_, i) => addDaysISO(v.today, i)),
          mealsByDate: v.mealsByDate,
          defaultSlots: v.defaultSlots,
          logged: { [v.today]: v.loggedKey ? v.loggedKey.split(',') : [] },
        });
        const id = card ? await mealIsland.showNow(card) : null;
        dispatch(
          showToast(
            id
              ? {
                  title: t('libOnIsland', deviceLang()),
                  message: t('libOnIslandBody', deviceLang()),
                  tone: 'success',
                }
              : {
                  title: t('libIslandFailed', deviceLang()),
                  message: t('libIslandFailedBody', deviceLang()),
                  tone: 'neutral',
                },
          ),
        );
      }),
    [dispatch],
  );
}
