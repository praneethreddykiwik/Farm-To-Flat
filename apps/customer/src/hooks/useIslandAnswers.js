import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useDispatch, useSelector } from 'react-redux';
import { selectAuth } from '../features/auth/authSlice';
import { selectRoleState } from '../features/role/roleSlice';
import { cardKey, cleanAnswers, handlerFor } from '../lib/islandCard';
import {
  islandCard,
  saveWaitingAnswers,
  savedCards,
  waitingAnswers,
} from '../lib/islandCardNative';
import { MEAL_KIND } from '../lib/mealIsland';
import { recordMealAnswer } from '../lib/mealIslandAnswer';

/**
 * What an answer pressed on a card does, by the card's kind. Each is a thunk that resolves to
 * 'done' or 'retry'. A new kind of card adds one line here.
 */
const HANDLERS = {
  [MEAL_KIND]: recordMealAnswer,
};

/**
 * Acts on answers pressed on Dynamic Island cards. A card only notes the answer on the phone; this
 * hook, mounted once at the root, takes the notes the next time the app runs and hands each to the
 * code for its kind.
 *
 * An answer is kept until it is acted on (a failed save is tried again on the next open, for three
 * days), is ignored unless it carries the token of a card this phone put up, and never crosses to
 * another account. Does nothing at all on Android or on an iPhone build without the card.
 */
export function useIslandAnswers() {
  const dispatch = /** @type {(a: any) => any} */ (useDispatch());
  const status = useSelector(selectAuth).status;
  const roleKnown = useSelector(selectRoleState).resolved;
  const ok = islandCard.available() && status === 'signedIn' && roleKnown;
  const [tick, setTick] = useState(0);
  const busy = useRef(false);

  useEffect(() => {
    if (!islandCard.available()) return undefined;
    const sub = AppState.addEventListener('change', (s) => s === 'active' && setTick((n) => n + 1));
    return () => sub.remove();
  }, []);

  // Signed out: every card goes, and an answer pressed for this account must not be acted on for
  // the next one.
  useEffect(() => {
    if (status !== 'signedOut' || !islandCard.available()) return;
    islandCard.takeAnswers();
    saveWaitingAnswers([]);
    islandCard.endAll();
  }, [status]);

  useEffect(() => {
    if (!ok) return;
    (async () => {
      const now = Date.now();
      const fresh = await islandCard.takeAnswers();
      const queue = cleanAnswers([...waitingAnswers(now), ...fresh], now);
      saveWaitingAnswers(queue); // on the phone before anything is sent
      if (!queue.length || busy.current) return;
      busy.current = true;
      try {
        const saved = savedCards();
        for (const a of queue) {
          const handler = handlerFor(a, saved, HANDLERS);
          let result = 'done'; // unknown kind, or not from a card we put up: dropped
          if (handler) {
            try {
              result = await dispatch(handler(a));
            } catch {
              result = 'retry';
            }
          }
          if (result === 'retry') break; // it stays on the phone for the next open
          // Re-read: another answer may have arrived while this one was being acted on.
          saveWaitingAnswers(waitingAnswers().filter((q) => cardKey(q) !== cardKey(a)));
        }
      } finally {
        busy.current = false;
      }
    })();
  }, [ok, tick, dispatch]);
}
