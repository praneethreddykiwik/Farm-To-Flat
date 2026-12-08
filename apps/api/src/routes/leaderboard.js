/**
 * Customer side of the community leaderboard (WP-17). All signed-in (mounted behind requireAuth).
 *
 *   GET  /leaderboard           my community: locked/unlocked, the towers, both boards (this month
 *                               and all time), my place and next step, last month's winners
 *   GET  /leaderboard/compare   every community as a tower — aggregate numbers only
 *   GET  /leaderboard/me        my opt-in and display name (and a suggestion)
 *   PUT  /leaderboard/me        { shown, displayName? } — join with a name, or stay hidden
 *
 * What comes back about OTHER households is a rank, a count and the display name they chose — or,
 * if they have not joined, the tower they live in. Never an account name, mobile, flat or id.
 * See lib/leaderboard.js for the counting rules.
 */
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, fail } from '../http.js';
import { getOps, putOpsSoft } from '../ops-store.js';
import { displayNameProblem, cleanDisplayName } from '../lib/validators.js';
import { track } from '../lib/events.js';
import {
  approvedWinnersFor,
  boardForCustomer,
  collect,
  compareCommunities,
  countedInvites,
  monthEndInfo,
  monthOf,
  profileFor,
  towersFor,
  unlockState,
} from '../lib/leaderboard.js';

export const leaderboardRouter = Router();

/** Where this customer's household is, or null before they have saved an address. */
function homeOf(data, customerId) {
  const key = data.homeOf.get(customerId) || null;
  const communityId = key ? data.meta.get(key)?.communityId : null;
  const community = communityId ? data.communities.find((c) => c.id === communityId) : null;
  return { key, community };
}

leaderboardRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const data = collect();
    const s = data.settings;
    const { key, community } = homeOf(data, req.customerId);
    const profile = profileFor(req.customerId, data);
    const base = {
      enabled: s.enabled !== false,
      monthEnd: monthEndInfo(data.now),
      profile,
      features: { towers: s.towerBoard !== false, compare: s.compareBoard !== false },
      topN: Math.max(3, Math.min(50, Number(s.topN) || 10)),
    };
    if (s.enabled === false || !community)
      return res.json({ ...base, community: null, status: null, towers: [], boards: null });
    const u = unlockState(data, community.id);
    const status = {
      unlocked: u.unlocked,
      households: u.counted,
      unlockAt: u.unlockAt,
      remaining: u.remaining,
      basis: u.basis,
    };
    const towers = s.towerBoard !== false ? towersFor(data, community.id) : [];
    const excluded = data.excluded.has(key);
    if (!u.unlocked)
      return res.json({
        ...base,
        community: { id: community.id, name: community.name },
        status,
        towers,
        boards: null,
        excluded,
        winners: null,
      });
    const invites = countedInvites(data);
    const month = monthOf(data.now);
    const boards = {};
    for (const board of ['invites', 'orders'])
      boards[board] = {
        month: boardForCustomer(data, community.id, board, month, key, invites),
        all: boardForCustomer(data, community.id, board, 'ALL', key, invites),
      };
    res.json({
      ...base,
      community: { id: community.id, name: community.name },
      status,
      towers,
      boards,
      excluded,
      winners: approvedWinnersFor(data, community.id, key),
    });
  }),
);

leaderboardRouter.get(
  '/compare',
  asyncHandler(async (req, res) => {
    const data = collect();
    if (data.settings.enabled === false || data.settings.compareBoard === false)
      return res.json({ communities: [] });
    const { community } = homeOf(data, req.customerId);
    res.json({ communities: compareCommunities(data, community?.id || null) });
  }),
);

leaderboardRouter.get(
  '/me',
  asyncHandler(async (req, res) => res.json({ profile: profileFor(req.customerId, collect()) })),
);

const ProfileBody = z
  .object({
    shown: z.boolean(),
    displayName: z.string().max(80).optional().nullable(),
  })
  .strict();

leaderboardRouter.put(
  '/me',
  asyncHandler(async (req, res) => {
    const r = ProfileBody.safeParse(req.body || {});
    if (!r.success) throw fail(422, 'VALIDATION', 'Invalid request.', r.error.issues);
    const prev = getOps('leaderboardProfile', req.customerId);
    const typed = r.data.displayName != null ? cleanDisplayName(r.data.displayName) : null;
    // Hiding keeps the name for next time; joining needs one.
    const name = typed || prev?.displayName || null;
    if (r.data.shown) {
      if (!name) throw fail(422, 'VALIDATION', 'Choose a display name to join the board.');
      const why = displayNameProblem(name);
      if (why) throw fail(422, 'VALIDATION', why);
    } else if (typed) {
      const why = displayNameProblem(typed);
      if (why) throw fail(422, 'VALIDATION', why);
    }
    putOpsSoft('leaderboardProfile', req.customerId, {
      shown: r.data.shown,
      displayName: name,
      updatedAt: new Date().toISOString(),
    });
    if (!prev || prev.shown !== r.data.shown) {
      const data = collect();
      track(
        'leaderboard_opt_in',
        {
          shown: r.data.shown,
          community_id: homeOf(data, req.customerId).community?.id || null,
        },
        { customerId: req.customerId },
      );
    }
    res.json({ profile: profileFor(req.customerId, collect()) });
  }),
);
