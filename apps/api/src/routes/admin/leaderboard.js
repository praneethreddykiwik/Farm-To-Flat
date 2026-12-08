/**
 * Admin side of the community leaderboard (WP-17). Mounted under /admin (adminAuth, adminAuthorize,
 * viewerMask). Reads are open to ADMIN/SUPER_ADMIN and, masked, to View only; every write is
 * ADMIN/SUPER_ADMIN (no RULES entry = admins only) and audit-logged.
 *
 *   GET    /leaderboard                       per community: households vs threshold, unlocked, override
 *   GET    /leaderboard/boards?communityId&period=month|all   both boards, with who is who
 *   PUT    /leaderboard/communities/:communityId/override     { override: AUTO|ON|OFF }
 *   GET    /leaderboard/months                month-end winners, newest first
 *   POST   /leaderboard/months/compute        { month? } work out a month now (not an approved one)
 *   POST   /leaderboard/months/:id/approve    Praneeth's approval — only then is anything announced
 *   POST   /leaderboard/months/:id/gift       { board, place } or { householdId }: gift delivered
 *   GET    /leaderboard/exclusions            staff, promoters and hand-excluded households
 *   POST   /leaderboard/exclusions            { mobile, reason } take a household off the board
 *   DELETE /leaderboard/exclusions/:customerId
 *
 * Settings (threshold, switch, reward for everyone, towers, gifts) are the `leaderboard` document
 * on /business/settings/leaderboard.
 *
 * Key names matter here: customerName, mobile and flat are what lib/viewer-mask.js hides from the
 * View only role. A display name sits beside a mobile, so it is cut to an initial for them too.
 */
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, fail } from '../../http.js';
import { validateBody, validateQuery } from '../../validate.js';
import { getOps, listOps, putOps, removeOps } from '../../ops-store.js';
import { getCustomer, getCustomerIdByMobile, listAddresses } from '../../customer-store.js';
import { recordAction } from '../../lib/audit.js';
import { track } from '../../lib/events.js';
import { mobile as mobileRule, shortText } from '../../lib/validators.js';
import { maskMobile } from '../../lib/customer-history.js';
import {
  collect,
  computeMonth,
  countedInvites,
  householdId,
  householdKey,
  monthOf,
  previousMonth,
  rankBoard,
  runMonthEnd,
  unlockState,
} from '../../lib/leaderboard.js';

export const adminLeaderboardRouter = Router();

/** Who lives at a household, for the operator: name, number, tower and flat. */
function householdDetail(data, key, customerId = null) {
  const meta = data.meta.get(key);
  const members = [...(meta?.members || [])];
  const cid = customerId || members[0] || null;
  const c = cid ? getCustomer(cid) : null;
  const addr = cid
    ? (listAddresses(cid) || []).find((a) => householdKey(a.communityId, a.block, a.flat) === key)
    : null;
  const order = (data.delivered.get(key) || []).slice(-1)[0]?.o;
  const profile = cid ? getOps('leaderboardProfile', cid) : null;
  return {
    householdId: householdId(key),
    customerName: c?.name || order?.customerName || null,
    mobile: c?.mobile || order?.mobile || null,
    block: meta?.block || null,
    flat: addr?.flat || order?.address?.flat || null,
    displayName: profile?.displayName || null,
    shown: !!profile?.shown,
  };
}

adminLeaderboardRouter.get(
  '/leaderboard',
  asyncHandler(async (req, res) => {
    // Opening the page is also a chance to catch up a month end that a sleeping instance missed
    // (not for View only: reading must not write).
    if (req.staff?.role !== 'VIEWER') await runMonthEnd().catch(() => null);
    const data = collect();
    const communities = data.communities.map((c) => {
      const u = unlockState(data, c.id);
      return {
        id: c.id,
        name: c.name,
        isActive: c.isActive !== false,
        blocks: (c.blocks || []).length,
        registered: u.registered,
        ordering30: u.ordering30,
        orderingMonth: u.orderingMonth,
        counted: u.counted,
        unlockAt: u.unlockAt,
        basis: u.basis,
        remaining: u.remaining,
        unlocked: u.unlocked,
        override: u.override,
        unlockedAt: u.unlockedAt,
      };
    });
    res.json({
      settings: data.settings,
      month: monthOf(data.now),
      communities,
      excludedHouseholds: data.excluded.size,
    });
  }),
);

adminLeaderboardRouter.get(
  '/leaderboard/boards',
  validateQuery(
    z.object({
      communityId: z.string().trim().min(1).max(40),
      period: z.enum(['month', 'all']).optional(),
    }),
  ),
  asyncHandler(async (req, res) => {
    const { communityId, period = 'month' } = /** @type {any} */ (req).validatedQuery;
    const data = collect();
    if (!data.communities.some((c) => c.id === communityId))
      throw fail(404, 'NOT_FOUND', 'No such community.');
    const invites = countedInvites(data);
    const p = period === 'all' ? 'ALL' : monthOf(data.now);
    const out = {};
    for (const board of /** @type {const} */ (['invites', 'orders']))
      out[board] = rankBoard(data, communityId, board, p, invites)
        .slice(0, 50)
        .map((r) => ({
          rank: r.rank,
          score: r.score,
          weekRun: r.run,
          firstOrderOn: r.firstDay,
          ...householdDetail(data, r.key),
        }));
    res.json({ communityId, period, boards: out });
  }),
);

adminLeaderboardRouter.put(
  '/leaderboard/communities/:communityId/override',
  validateBody(z.object({ override: z.enum(['AUTO', 'ON', 'OFF']) })),
  asyncHandler(async (req, res) => {
    const data = collect();
    const c = data.communities.find((x) => x.id === req.params.communityId);
    if (!c) throw fail(404, 'NOT_FOUND', 'No such community.');
    const rec = getOps('leaderboardCommunity', c.id) || {};
    await putOps('leaderboardCommunity', c.id, {
      ...rec,
      override: req.body.override,
      // Forcing it off and back to automatic starts the count again.
      unlockedAt: req.body.override === 'OFF' ? null : rec.unlockedAt || null,
      updatedAt: new Date().toISOString(),
    });
    await recordAction({
      staff: req.staff,
      action: 'LEADERBOARD_OVERRIDE',
      target: c.id,
      details: { override: req.body.override },
    });
    res.json({ community: { id: c.id, ...unlockState(collect(), c.id) } });
  }),
);

/** A month record with the people filled in for the operator. */
function monthView(data, rec) {
  const community = data.communities.find((c) => c.id === rec.communityId);
  return {
    id: rec.id,
    month: rec.month,
    communityId: rec.communityId,
    communityName: community?.name || null,
    status: rec.status,
    computedAt: rec.computedAt,
    approvedAt: rec.approvedAt || null,
    winners: (rec.winners || []).map((w) => ({
      board: w.board,
      place: w.place,
      score: w.score,
      giftItem: w.giftItem,
      giftStatus: w.giftStatus,
      giftDeliveredAt: w.giftDeliveredAt || null,
      ...householdDetail(data, w.key, w.customerId),
    })),
    everyone: (rec.everyone || []).map((e) => ({
      giftStatus: e.giftStatus,
      ...householdDetail(data, e.key, e.customerId),
    })),
  };
}

adminLeaderboardRouter.get(
  '/leaderboard/months',
  asyncHandler(async (_req, res) => {
    const data = collect();
    const months = listOps('leaderboardMonth')
      .sort((a, b) => (a.month < b.month ? 1 : a.month > b.month ? -1 : 0))
      .slice(0, 60)
      .map((m) => monthView(data, m));
    res.json({ months, lastMonth: previousMonth(monthOf(data.now)) });
  }),
);

adminLeaderboardRouter.post(
  '/leaderboard/months/compute',
  validateBody(
    z.object({
      month: z
        .string()
        .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
        .optional(),
      communityId: z.string().trim().min(1).max(40).optional(),
    }),
  ),
  asyncHandler(async (req, res) => {
    const data = collect();
    const month = req.body.month || previousMonth(monthOf(data.now));
    if (month >= monthOf(data.now))
      throw fail(422, 'MONTH_NOT_OVER', 'Winners are worked out once the month has ended.');
    const targets = data.communities.filter(
      (c) => !req.body.communityId || c.id === req.body.communityId,
    );
    if (!targets.length) throw fail(404, 'NOT_FOUND', 'No such community.');
    const out = [];
    for (const c of targets) {
      if (!unlockState(data, c.id).unlocked && !req.body.communityId) continue;
      const existing = getOps('leaderboardMonth', `${month}_${c.id}`);
      if (existing?.status === 'APPROVED') {
        out.push(existing);
        continue;
      }
      out.push(await computeMonth(month, c.id, { data, force: true }));
    }
    await recordAction({
      staff: req.staff,
      action: 'LEADERBOARD_MONTH_COMPUTED',
      target: month,
      details: { communities: out.length },
    });
    res.json({ months: out.map((m) => monthView(data, m)) });
  }),
);

const monthRec = (id) => {
  const rec = getOps('leaderboardMonth', id);
  if (!rec) throw fail(404, 'NOT_FOUND', 'No such month.');
  return rec;
};

adminLeaderboardRouter.post(
  '/leaderboard/months/:id/approve',
  asyncHandler(async (req, res) => {
    const rec = monthRec(req.params.id);
    if (rec.status === 'APPROVED')
      return res.json({ month: monthView(collect(), rec), unchanged: true });
    const next = await putOps('leaderboardMonth', rec.id, {
      ...rec,
      status: 'APPROVED',
      approvedAt: new Date().toISOString(),
    });
    for (const w of next.winners || [])
      track('leaderboard_prize_awarded', {
        board: w.board,
        place: w.place,
        gift_item: w.giftItem || null,
        community_id: rec.communityId,
        month: rec.month,
      });
    await recordAction({
      staff: req.staff,
      action: 'LEADERBOARD_WINNERS_APPROVED',
      target: rec.id,
      details: { winners: (next.winners || []).length },
    });
    res.json({ month: monthView(collect(), next) });
  }),
);

adminLeaderboardRouter.post(
  '/leaderboard/months/:id/gift',
  validateBody(
    z.union([
      z.object({
        board: z.enum(['invites', 'orders']),
        place: z.number().int().min(1).max(3),
        giftItem: shortText(60).optional(),
      }),
      z.object({ householdId: z.string().regex(/^hh_[a-f0-9]{12}$/) }),
    ]),
  ),
  asyncHandler(async (req, res) => {
    const rec = monthRec(req.params.id);
    if (rec.status !== 'APPROVED')
      throw fail(409, 'NOT_APPROVED', 'Approve the winners before marking gifts delivered.');
    const at = new Date().toISOString();
    const body = req.body;
    let hit = false;
    const winners = (rec.winners || []).map((w) => {
      if ('board' in body && w.board === body.board && w.place === body.place) {
        hit = true;
        return {
          ...w,
          giftStatus: 'DELIVERED',
          giftDeliveredAt: at,
          giftItem: body.giftItem || w.giftItem,
        };
      }
      return w;
    });
    const everyone = (rec.everyone || []).map((e) => {
      if ('householdId' in body && e.householdId === body.householdId) {
        hit = true;
        return { ...e, giftStatus: 'DELIVERED', giftDeliveredAt: at };
      }
      return e;
    });
    if (!hit) throw fail(404, 'NOT_FOUND', 'No such winner in that month.');
    const next = await putOps('leaderboardMonth', rec.id, { ...rec, winners, everyone });
    await recordAction({
      staff: req.staff,
      action: 'LEADERBOARD_GIFT_DELIVERED',
      target: rec.id,
      details: 'board' in body ? { board: body.board, place: body.place } : { everyone: true },
    });
    res.json({ month: monthView(collect(), next) });
  }),
);

adminLeaderboardRouter.get(
  '/leaderboard/exclusions',
  asyncHandler(async (_req, res) => {
    const data = collect();
    const manual = new Map(listOps('leaderboardExclusion').map((e) => [e.id, e]));
    const rows = [...data.excluded].map(([key, reason]) => {
      const d = householdDetail(data, key);
      return { ...d, mobile: d.mobile ? maskMobile(d.mobile) : null, reason };
    });
    // Every hand exclusion, so it can be removed (its person may have no household yet).
    const pending = [...manual.values()].map((e) => {
      const c = getCustomer(e.id);
      return {
        customerId: e.id,
        customerName: c?.name || null,
        mobile: c?.mobile ? maskMobile(c.mobile) : null,
        reason: 'MANUAL',
        note: e.reason || null,
        at: e.at || null,
      };
    });
    res.json({
      households: rows.sort((a, b) => a.reason.localeCompare(b.reason)),
      manual: pending,
      count: rows.length,
    });
  }),
);

adminLeaderboardRouter.post(
  '/leaderboard/exclusions',
  validateBody(z.object({ mobile: mobileRule, reason: shortText(80).optional() })),
  asyncHandler(async (req, res) => {
    const cid = getCustomerIdByMobile(req.body.mobile);
    if (!cid) throw fail(404, 'NOT_FOUND', 'No customer has that number.');
    await putOps('leaderboardExclusion', cid, {
      reason: req.body.reason || null,
      at: new Date().toISOString(),
    });
    await recordAction({ staff: req.staff, action: 'LEADERBOARD_EXCLUDED', target: cid });
    res.json({ ok: true, customerId: cid });
  }),
);

adminLeaderboardRouter.delete(
  '/leaderboard/exclusions/:customerId',
  asyncHandler(async (req, res) => {
    const had = await removeOps('leaderboardExclusion', req.params.customerId);
    if (!had) throw fail(404, 'NOT_FOUND', 'That household is not excluded by hand.');
    await recordAction({
      staff: req.staff,
      action: 'LEADERBOARD_UNEXCLUDED',
      target: req.params.customerId,
    });
    res.json({ ok: true });
  }),
);
