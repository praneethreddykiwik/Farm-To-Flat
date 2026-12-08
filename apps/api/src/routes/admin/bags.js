/**
 * Reusable bags — the admin Bags page (Rapture7 App Build List row 4).
 *   GET  /admin/bags                 households with bags still with them, totals per community
 *   POST /admin/bags/:key/correct    { count, note } set one household's count right (audited)
 *
 * Who: reading is ADMIN / SUPER_ADMIN and the View only role (names masked by viewer-mask); the
 * correction is ADMIN / SUPER_ADMIN only — the default for a route RULES does not list.
 * The counts themselves are recorded on each order (routes/admin/orders.js: /deliver, /bags).
 */
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, fail } from '../../http.js';
import { validateBody } from '../../validate.js';
import { recordAction } from '../../lib/audit.js';
import { BAG_MAX, bagBalances, bagsReport, correctBags } from '../../lib/bags.js';
import { getCustomer } from '../../customer-store.js';

export const adminBagsRouter = Router();

adminBagsRouter.get(
  '/bags',
  asyncHandler(async (_req, res) => res.json(bagsReport())),
);

const CorrectBody = z.object({
  count: z.number().int().min(0).max(BAG_MAX),
  note: z.string().trim().min(3, 'Say why the count is being changed.').max(200),
});

adminBagsRouter.post(
  '/bags/:key/correct',
  validateBody(CorrectBody),
  asyncHandler(async (req, res) => {
    const key = String(req.params.key || '');
    const known = bagBalances().get(key);
    if (!known && !getCustomer(key))
      throw fail(404, 'NOT_FOUND', 'No household with that key has had a delivery.');
    const from = known?.held ?? 0;
    if (from === req.body.count)
      return res.json({ from, to: from, delta: 0, unchanged: true, report: bagsReport() });
    // Written and awaited first, as every other admin correction: no record, no change.
    await recordAction({
      staff: req.staff,
      action: 'BAGS_CORRECTED',
      target: key,
      details: { from, to: req.body.count, note: req.body.note },
    });
    const r = await correctBags(key, req.body.count, { note: req.body.note, staff: req.staff });
    res.json({ ...r, report: bagsReport() });
  }),
);
