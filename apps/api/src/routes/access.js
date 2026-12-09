/**
 * Access resolution — the app calls this right after sign-in to learn whether the signed-in number is
 * staff (and which role/sections/AI-access) so it can open into the right surface.
 *
 *   GET /api/v1/access/resolve   (authenticated)
 *     -> { mobile, isStaff, role, roleLabel?, sections, aiAccess }
 *
 * AUTHENTICATED and self-only: it resolves ONLY the caller's own verified number (from the Bearer
 * session), never an arbitrary ?mobile= — otherwise anyone could enumerate which numbers are staff and
 * their exact privileges. The route is mounted behind requireAuth in index.js.
 */
import { Router } from 'express';
import { asyncHandler } from '../http.js';
import { resolveAccess } from '../lib/roles.js';
import { findStaffByMobile } from '../access-store.js';
import { getCustomer } from '../customer-store.js';
import { z } from 'zod';
import { validateBody } from '../validate.js';
import { plannerAccessFor, recordPlannerConsent } from '../lib/planner-access.js';
import { track } from '../lib/events.js';

export const accessRouter = Router();

accessRouter.get(
  '/resolve',
  asyncHandler(async (req, res) => {
    // requireAuth (mounted in index.js) has set req.customerId. Resolve the caller's OWN number only.
    const cust = getCustomer(req.customerId);
    const mobile = cust?.mobile || null;
    const s = mobile ? findStaffByMobile(mobile) : null;
    const p = plannerAccessFor(req.customerId);
    res.json({
      mobile,
      ...resolveAccess(s?.role, s?.aiAccess),
      // WP-6: whether this account may use the meal planner, or may once it accepts the consent.
      planner: { allowed: p.allowed, needsConsent: p.needsConsent },
    });
  }),
);

/**
 * WP-6: accept or withdraw the meal planner consent. Only asked when the owner has opened the
 * planner to customers; withdrawing stops the planner and tracker at once (the server checks it on
 * every request). Meal history can still be deleted from the tracker.
 */
accessRouter.post(
  '/planner-consent',
  validateBody(z.object({ accept: z.boolean() })),
  asyncHandler(async (req, res) => {
    const doc = await recordPlannerConsent(req.customerId, req.body.accept);
    track(
      'planner_consent',
      { accepted: doc.accepted, version: doc.version },
      { customerId: req.customerId },
    );
    const p = plannerAccessFor(req.customerId);
    res.json({ planner: { allowed: p.allowed, needsConsent: p.needsConsent } });
  }),
);
