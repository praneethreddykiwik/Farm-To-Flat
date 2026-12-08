/**
 * "A sign-up question is on screen" — one flag, so the other first-visit sheets (who's eating at
 * home) wait their turn instead of opening underneath or on top of it (Build List rows 2 and 25).
 */
import { useSyncExternalStore } from 'react';

let busy = false;
const subs = new Set();

/** @param {boolean} v */
export function setOnboardingBusy(v) {
  if (busy === !!v) return;
  busy = !!v;
  subs.forEach((fn) => fn());
}

export const onboardingBusy = () => busy;

const subscribe = (fn) => {
  subs.add(fn);
  return () => subs.delete(fn);
};

/** True while a sign-up question is showing (or about to). */
export const useOnboardingBusy = () =>
  useSyncExternalStore(subscribe, onboardingBusy, onboardingBusy);
