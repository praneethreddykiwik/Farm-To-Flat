/**
 * Support contact.
 *   GET   /support           public — the email/phone the app shows, each only if its toggle is on
 *   GET   /admin/support     operator — full settings incl. toggles
 *   PATCH /admin/support     operator — edit email / phone / visibility
 */
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../http.js';
import { validateBody } from '../validate.js';
import {
  getProduct,
  getSupport,
  publicPaymentOptions,
  publicSupport,
  updateSupport,
} from '../store.js';
import { getSettings } from '../ops-store.js';

/**
 * Row 30: the weekly amounts, only while the switch is on (an empty object otherwise), and only
 * for products that still exist and have a figure above zero.
 */
function quantityGuidance() {
  const s = getSettings('quantityGuidance');
  if (!s.enabled) return { enabled: false, weekly: {} };
  const weekly = {};
  for (const [id, v] of Object.entries(s.weekly || {}))
    if (Number(v) > 0 && getProduct(id)) weekly[id] = Number(v);
  return { enabled: true, weekly };
}

export const supportRouter = Router();
supportRouter.get(
  '/',
  asyncHandler(async (_req, res) =>
    // The app also learns here whether it may offer to pay in cash. The cap ships with it so the
    // app can explain WHY the option vanished on a large basket instead of silently hiding it.
    // `features`: the Home-screen nudges the admin can switch (Friday report → Settings).
    res.json({
      support: publicSupport(),
      payment: publicPaymentOptions(),
      features: { nudges: getSettings('appNudges'), quantity: quantityGuidance() },
    }),
  ),
);

export const adminSupportRouter = Router();
adminSupportRouter.get(
  '/support',
  asyncHandler(async (_req, res) => res.json({ support: getSupport() })),
);
adminSupportRouter.patch(
  '/support',
  validateBody(
    z.object({
      email: z.string().email().or(z.literal('')).optional(),
      phone: z.string().max(20).optional(),
      showEmail: z.boolean().optional(),
      showPhone: z.boolean().optional(),
    }),
  ),
  asyncHandler(async (req, res) => res.json({ support: await updateSupport(req.body) })),
);
