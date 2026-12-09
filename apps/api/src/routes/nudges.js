/**
 * /api/v1/nudges — signed-in only, and only ever about the caller (Build List rows 9, 10, 22):
 *
 *   GET  /                     the second-order offer as the app should show it (or null), the
 *                              customer's nudge choices, and the admin switches the app obeys
 *   POST /offer-popup-seen     the one-time "10% off your next order" pop-up has been shown
 *   PUT  /prefs                mute cut-off reminders / stop the tomorrow's-basket sheet (Profile)
 *   GET  /tomorrow-basket      the lists to suggest for a morning: same weekday last time, and the
 *                              last order — at today's prices, only what is on sale now. Never
 *                              orders or charges anything.
 *
 * The server alone decides who has the offer and what it is worth; the app only displays it.
 */
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../http.js';
import { validateBody, validateQuery } from '../validate.js';
import { getSettings } from '../ops-store.js';
import { secondOfferStatus } from '../lib/launch-offer.js';
import {
  nudgeStateOf,
  setNudgeState,
  setOrderingDays,
  shoppingForDate,
  suggestedBaskets,
} from '../lib/nudges.js';
import { addDaysISO, todayISO } from '../lib/dates.js';

export const nudgesRouter = Router();

const prefsView = (st) => ({
  remindersMuted: st.remindersMuted,
  tomorrowBasketOff: st.tomorrowBasketOff,
  // WP-8: the mornings chosen (null = never asked/answered) and whether a usual basket is saved.
  days: st.days,
  hasUsual: !!st.usual,
});

function offerView(customerId, st) {
  const o = secondOfferStatus(customerId);
  if (!o) return null;
  return {
    pct: o.pct,
    lowPct: o.lowPct,
    thresholdPaise: String(o.thresholdPaise),
    capPaise: String(o.capPaise),
    withinDays: o.withinDays,
    endsAt: o.endsAt,
    daysLeft: o.daysLeft,
    hoursLeft: o.hoursLeft,
    showPopup: o.popupEnabled && !st.offerPopupSeenAt,
    showBanner: o.bannerEnabled,
  };
}

nudgesRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const st = nudgeStateOf(req.customerId);
    const tb = getSettings('tomorrowBasket');
    res.json({
      offer: offerView(req.customerId, st),
      prefs: prefsView(st),
      tomorrowBasket: {
        enabled: tb.enabled !== false,
        homeCard: tb.enabled !== false && tb.homeCard !== false,
      },
      serverTime: new Date().toISOString(),
    });
  }),
);

nudgesRouter.post(
  '/offer-popup-seen',
  validateBody(z.object({}).strict().optional()),
  asyncHandler(async (req, res) => {
    const st = nudgeStateOf(req.customerId);
    if (!st.offerPopupSeenAt)
      setNudgeState(req.customerId, { offerPopupSeenAt: new Date().toISOString() });
    res.json({ ok: true });
  }),
);

nudgesRouter.put(
  '/prefs',
  validateBody(
    z
      .object({
        remindersMuted: z.boolean().optional(),
        tomorrowBasketOff: z.boolean().optional(),
        // WP-8: weekdays 0 (Sunday)–6; [] clears them.
        days: z.array(z.number().int().min(0).max(6)).max(7).optional(),
        daysSource: z.enum(['after_delivery', 'settings']).optional(),
      })
      .strict(),
  ),
  asyncHandler(async (req, res) => {
    const { days, daysSource, ...rest } = req.body;
    if (days) setOrderingDays(req.customerId, days, { source: daysSource || 'settings' });
    const st = Object.keys(rest).length
      ? setNudgeState(req.customerId, rest)
      : nudgeStateOf(req.customerId);
    res.json({ prefs: prefsView(st) });
  }),
);

nudgesRouter.get(
  '/tomorrow-basket',
  validateQuery(
    z.object({
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
    }),
  ),
  asyncHandler(async (req, res) => {
    const tb = getSettings('tomorrowBasket');
    const st = nudgeStateOf(req.customerId);
    const q = /** @type {any} */ (req).validatedQuery || {};
    // Only a morning the customer could still be shopping for: tomorrow up to a week ahead.
    const today = todayISO();
    const wanted = q.date && q.date > today && q.date <= addDaysISO(today, 7) ? q.date : null;
    const forDate = wanted || shoppingForDate();
    if (tb.enabled === false)
      return res.json({ enabled: false, off: st.tomorrowBasketOff, forDate });
    res.json({
      enabled: true,
      off: st.tomorrowBasketOff,
      ...suggestedBaskets(req.customerId, forDate),
    });
  }),
);
