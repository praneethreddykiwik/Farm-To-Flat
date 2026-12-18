/**
 * Standing orders (authenticated) — a household's recurring weekly basket, set once, so the morning
 * drop becomes a default rather than a nightly decision. The basket + chosen weekdays live in ONE
 * OpsRecord per customer (kind 'standingOrder'); there is no automatic charge or placement — the app
 * fills the cart from it and the customer still confirms. This is Fooducia's answer to a rival's
 * recurring-delivery push: we keep the habit without ever taking the final tap away from the buyer.
 *
 *   GET    /standing-orders          the saved basket + a fresh price + when it next runs
 *   PUT    /standing-orders          create/replace { items, days, addressId? }
 *   POST   /standing-orders/pause    { until? } — stop, or skip up to a date
 *   POST   /standing-orders/resume   switch it back on
 *   DELETE /standing-orders          remove it
 */
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, fail } from '../http.js';
import { validateBody } from '../validate.js';
import { getOps, putOps, removeOps } from '../ops-store.js';
import { priceCart } from '../customer-store.js';
import { todayISO, addDaysISO, weekdayOf } from '../lib/dates.js';

export const standingOrdersRouter = Router();

const KIND = 'standingOrder';

const ItemsSchema = z
  .array(
    z.object({
      productId: z.string().min(1).max(60),
      quantity: z.union([
        z.number().positive().max(100000),
        z.string().regex(/^(?=.*[1-9])\d{1,6}(\.\d{1,3})?$/),
      ]),
    }),
  )
  .min(1)
  .max(60);

// Which weekdays the basket repeats on: 0 = Sunday … 6 = Saturday (matches weekdayOf()).
const DaysSchema = z.array(z.number().int().min(0).max(6)).min(1).max(7);

const SaveBody = z.object({
  items: ItemsSchema,
  days: DaysSchema,
  addressId: z.string().min(1).max(60).nullable().optional(),
});

const DateStr = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .nullable()
  .optional();

/** Does the standing order deliver on this date? Active, not paused past it, weekday chosen. */
function appliesOn(so, iso) {
  if (!so || so.active === false) return false;
  if (so.pausedUntil && iso <= so.pausedUntil) return false;
  return Array.isArray(so.days) && so.days.includes(weekdayOf(iso));
}

/** The next date, from `fromIso` onward (within two weeks), the basket is due — or null. */
function nextDate(so, fromIso) {
  for (let i = 0; i < 14; i++) {
    const iso = addDaysISO(fromIso, i);
    if (appliesOn(so, iso)) return iso;
  }
  return null;
}

/** What the app receives: the saved order, a fresh price for its items, and when it next runs. */
function view(cid, so) {
  if (!so) return { standingOrder: null };
  const priced = priceCart(cid, so.items);
  const today = todayISO();
  const tomorrow = addDaysISO(today, 1);
  return {
    standingOrder: {
      items: so.items,
      days: so.days,
      active: so.active !== false,
      pausedUntil: so.pausedUntil || null,
      addressId: so.addressId || null,
      updatedAt: so.updatedAt || null,
    },
    preview: {
      items: priced.items.map((x) => ({
        productId: x.productId,
        name: x.name,
        quantity: x.quantity,
        unitPricePaise: x.unitPricePaise,
        lineTotalPaise: x.lineTotalPaise,
      })),
      subtotalPaise: priced.subtotalPaise,
      totalPaise: priced.totalPaise,
      // Products the catalogue no longer has, so the app can flag them instead of silently dropping.
      missing: so.items
        .filter((l) => !priced.items.some((x) => x.productId === l.productId))
        .map((l) => l.productId),
    },
    appliesTomorrow: appliesOn(so, tomorrow),
    nextDate: nextDate(so, today),
  };
}

standingOrdersRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    res.json(view(req.customerId, getOps(KIND, req.customerId) || null));
  }),
);

standingOrdersRouter.put(
  '/',
  validateBody(SaveBody),
  asyncHandler(async (req, res) => {
    const cid = req.customerId;
    // At least one line must still be a real, orderable product, or there is nothing to repeat.
    const priced = priceCart(cid, req.body.items);
    if (!priced.items.length)
      throw fail(422, 'NO_VALID_ITEMS', 'None of these products are available right now.');
    const prev = getOps(KIND, cid) || {};
    const now = new Date().toISOString();
    const data = {
      items: req.body.items,
      days: [...new Set(req.body.days)].sort((a, b) => a - b),
      addressId: req.body.addressId ?? prev.addressId ?? null,
      active: true,
      pausedUntil: null,
      createdAt: prev.createdAt || now,
      updatedAt: now,
    };
    await putOps(KIND, cid, data);
    res.json(view(cid, data));
  }),
);

standingOrdersRouter.post(
  '/pause',
  validateBody(z.object({ until: DateStr })),
  asyncHandler(async (req, res) => {
    const cid = req.customerId;
    const so = getOps(KIND, cid);
    if (!so) throw fail(404, 'NOT_FOUND', 'There is no standing order to pause.');
    // With a date: keep it on but skip up to that day. Without: stop it until switched back on.
    const data = {
      ...so,
      active: req.body.until ? true : false,
      pausedUntil: req.body.until || null,
      updatedAt: new Date().toISOString(),
    };
    await putOps(KIND, cid, data);
    res.json(view(cid, data));
  }),
);

standingOrdersRouter.post(
  '/resume',
  asyncHandler(async (req, res) => {
    const cid = req.customerId;
    const so = getOps(KIND, cid);
    if (!so) throw fail(404, 'NOT_FOUND', 'There is no standing order to resume.');
    const data = { ...so, active: true, pausedUntil: null, updatedAt: new Date().toISOString() };
    await putOps(KIND, cid, data);
    res.json(view(cid, data));
  }),
);

standingOrdersRouter.delete(
  '/',
  asyncHandler(async (req, res) => {
    await removeOps(KIND, req.customerId);
    res.json({ standingOrder: null });
  }),
);

export { appliesOn, nextDate };
