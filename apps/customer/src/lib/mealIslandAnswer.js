/**
 * An answer pressed on a meal's Dynamic Island card ("I had it", "Skipped it"), recorded in the
 * tracker with the same request the reminder's own buttons end in. Called by
 * hooks/useIslandAnswers.js, which hands every card's answers to the code for its kind.
 */
import { api } from '../api/api';
import { selectProfile, selectScheduled } from '../features/plan/planSlice';
import { selectEffectiveRole } from '../features/role/roleSlice';
import { showToast } from '../features/ui/uiSlice';
import { todayISO } from './dates';
import {
  NOT_YET,
  logBodyForAnswer,
  mealDayHasCome,
  mealIslandRoleOk,
  parseMealCardId,
} from './mealIsland';
import { settleMealReminder } from './mealReminders';

const SLOT_LABEL = { breakfast: 'Breakfast', lunch: 'Lunch', snack: 'Snack', dinner: 'Dinner' };

/**
 * @param {{ id: string, value: string }} answer
 * @returns {(dispatch: any, getState: () => any) => Promise<'done'|'retry'>}
 *          'retry' keeps the answer on the phone for the next time the app runs (offline, say)
 */
export const recordMealAnswer = (answer) => async (dispatch, getState) => {
  const meal = parseMealCardId(answer.id);
  const state = getState();
  // Not a meal, not someone who has the tracker, or tracking no longer agreed to: nothing to record.
  if (
    !meal ||
    !mealIslandRoleOk(selectEffectiveRole(state).role) ||
    !selectProfile(state).trackingConsentAt
  )
    return 'done';
  // Tomorrow's meal, on a card put up by hand: said plainly, and nothing recorded. Its reminder is
  // left alone, so it still comes at its time.
  const today = todayISO();
  if (!mealDayHasCome(meal.date, today)) {
    dispatch(showToast({ ...NOT_YET, tone: 'neutral' }));
    return 'done';
  }
  const day = dispatch(api.endpoints.mealDay.initiate(meal.date, { forceRefetch: true }));
  try {
    const data = await day.unwrap();
    const planned = selectScheduled(getState())
      .flatMap((p) => p.days.filter((d) => d.date === meal.date).flatMap((d) => d.meals))
      .find((m) => m.slot === meal.slot);
    const body = logBodyForAnswer(answer, {
      loggedSlots: (data?.logs || []).map((l) => l.slot),
      planned: planned ? { name: planned.name, kcal: planned.totals?.kcal || 0 } : null,
      today,
    });
    if (body) {
      await dispatch(api.endpoints.mealLog.initiate(body)).unwrap();
      dispatch(
        showToast({
          title:
            answer.value === 'had'
              ? `${SLOT_LABEL[meal.slot]} logged as planned`
              : `${SLOT_LABEL[meal.slot]} marked as skipped`,
          message: 'From your Dynamic Island.',
          tone: 'success',
        }),
      );
    }
    settleMealReminder(meal.date, meal.slot);
    return 'done';
  } catch {
    return 'retry';
  } finally {
    day.unsubscribe();
  }
};
