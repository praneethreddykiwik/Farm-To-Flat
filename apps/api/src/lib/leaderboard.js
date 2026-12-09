/**
 * The community leaderboard (WP-17; Leaderboard Strategy v4, Build List rows 29a–29i).
 *
 * Everything is COUNTED from what is already recorded — delivered orders and the referral records —
 * at the moment it is asked for. Nothing here keeps a running score that could drift from the
 * orders it came from. Four small OpsRecord kinds hold what cannot be derived:
 *
 *   leaderboardProfile    customerId → { shown, displayName }  the opt-in (29a)
 *   leaderboardCommunity  communityId → { override, unlockedAt } unlock state + admin override (29d)
 *   leaderboardMonth      `${month}_${communityId}` → winners awaiting approval (29e)
 *   leaderboardExclusion  customerId → { reason }  households an operator took off the board
 *
 * THE HOUSEHOLD is the flat: community + block + flat, spelled loosely ("B-402" = "b402"). Two
 * phones in one flat are one household (the "one flat, one household" rule), and it is the
 * household that ranks, wins and is excluded.
 *
 * Fairness rules (29h), each with a test in test/leaderboard.test.js:
 *   - delivered orders only (status DELIVERED); each order counts once, whatever its size;
 *   - an invitation counts once, when a DIFFERENT flat places its FIRST delivered order;
 *   - one prize a month per household — the higher place is kept, the other passes down;
 *   - staff (the Access page's numbers), promoters (their numbers on the Growth page) and anyone
 *     excluded by hand (the agency has Google sign-ins, not phones, so it is excluded by hand), and
 *     every household they belong to, never appear;
 *   - ties: the longer run of consecutive weeks with a delivered order, then the earlier first
 *     delivered order.
 *
 * Privacy: what a CUSTOMER receives about other households is a rank, a number and either the
 * display name they chose or "a neighbour in Tower C". Never a name from the account, a mobile, a
 * flat, or an id that could be traced back. The admin sees who is who (masked for View only).
 */
import { createHash } from 'node:crypto';
import { listCommunities, rawOrders } from '../store.js';
import { getCustomer, listAddresses, listCustomerRecords } from '../customer-store.js';
import { listStaff } from '../access-store.js';
import { getOps, getSettings, listOps, putOps, putOpsSoft } from '../ops-store.js';
import { isErased } from './customer-history.js';
import { addDaysISO, todayISO } from './dates.js';
import { track } from './events.js';
import { isTestOrder } from './test-data.js';

export const BOARDS = ['invites', 'orders'];
export const PLACES = 3;

const norm = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
const last10 = (m) =>
  String(m ?? '')
    .replace(/\D/g, '')
    .slice(-10);

/** Household key: never leaves the server in a customer answer. */
export const householdKey = (communityId, block, flat) =>
  communityId && norm(flat) ? `${communityId}|${norm(block)}|${norm(flat)}` : null;

/** An opaque handle for the admin screens: the key itself carries the flat. */
export const householdId = (key) =>
  `hh_${createHash('sha256').update(`lb:${key}`).digest('hex').slice(0, 12)}`;

const orderKey = (o) => householdKey(o.address?.communityId, o.address?.block, o.address?.flat);
const orderDay = (o) =>
  /^\d{4}-\d{2}-\d{2}$/.test(String(o.deliveryDate || ''))
    ? o.deliveryDate
    : todayISO(Date.parse(o.deliveredAt || o.createdAt || '') || Date.now());
/** Monday-based week number of a YYYY-MM-DD day (1970-01-01 was a Thursday). */
const weekOf = (day) => Math.floor((Date.parse(`${day}T00:00:00Z`) / 864e5 + 3) / 7);

/** The IST month (YYYY-MM) of an instant. */
export const monthOf = (now = Date.now()) => todayISO(now).slice(0, 7);
/** The month before `month` (YYYY-MM). */
export function previousMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}
/** Last day (YYYY-MM-DD) of a month. */
export function lastDayOf(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/**
 * Everything the boards are counted from, read once. Cheap enough to do per request at this size
 * (a few thousand orders); if it ever is not, this is the one place to cache.
 * @param {number} [now]
 */
export function collect(now = Date.now()) {
  const settings = getSettings('leaderboard');
  /** key → { communityId, block, members:Set<customerId> } households with a saved address */
  const registered = new Map();
  /** customerId → their household (default address, else first) */
  const homeOf = new Map();
  const customers = listCustomerRecords().filter((c) => !isErased(c));
  const live = new Set(customers.map((c) => c.id));
  const communities = listCommunities();
  const blockLabel = new Map(); // `${communityId}|${norm(block)}` → the community's own spelling
  for (const c of communities)
    for (const b of c.blocks || []) blockLabel.set(`${c.id}|${norm(b)}`, b);
  const labelOf = (communityId, block) =>
    blockLabel.get(`${communityId}|${norm(block)}`) || String(block || '').trim() || null;

  for (const c of customers) {
    const addrs = listAddresses(c.id) || [];
    for (const a of addrs) {
      const key = householdKey(a.communityId, a.block, a.flat);
      if (!key) continue;
      if (!registered.has(key))
        registered.set(key, {
          communityId: a.communityId,
          block: labelOf(a.communityId, a.block),
          members: new Set(),
        });
      registered.get(key).members.add(c.id);
    }
    const home = addrs.find((a) => a.isDefault) || addrs[0];
    const key = home && householdKey(home.communityId, home.block, home.flat);
    if (key) homeOf.set(c.id, key);
  }

  /** key → delivered orders (oldest first) */
  const delivered = new Map();
  /** key → { communityId, block, members } for households known only from orders */
  const meta = new Map();
  const seen = new Set();
  const all = rawOrders()
    .filter((o) => o.status === 'DELIVERED' && !seen.has(o.id) && seen.add(o.id))
    // An erased account's orders are anonymised; they no longer belong to a household we can show.
    .filter((o) => !o.customerId || live.has(o.customerId))
    // WP-7: staff and test households never rank.
    .filter((o) => !isTestOrder(o))
    .map((o) => ({ o, key: orderKey(o), day: orderDay(o) }))
    .filter((x) => x.key)
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  for (const x of all) {
    if (!delivered.has(x.key)) delivered.set(x.key, []);
    delivered.get(x.key).push(x);
    if (!meta.has(x.key))
      meta.set(x.key, {
        communityId: x.o.address.communityId,
        block: labelOf(x.o.address.communityId, x.o.address.block),
        members: new Set(),
      });
    if (x.o.customerId) meta.get(x.key).members.add(x.o.customerId);
  }
  for (const [key, r] of registered) {
    if (!meta.has(key)) meta.set(key, { ...r, members: new Set(r.members) });
    else for (const m of r.members) meta.get(key).members.add(m);
  }
  // A customer with no saved address still has a home: the flat of their latest delivered order.
  for (const x of all)
    if (x.o.customerId && !homeOf.has(x.o.customerId)) homeOf.set(x.o.customerId, x.key);

  return {
    now,
    settings,
    communities,
    registered,
    homeOf,
    delivered,
    meta,
    excluded: exclusions({ customers, registered, homeOf, all }),
  };
}

/**
 * Households that never appear (29h): staff, promoters, and those excluded by hand — and every
 * household any of them belongs to. key → reason.
 */
function exclusions({ customers, registered, homeOf, all }) {
  const staff = new Set(
    listStaff()
      .map((s) => last10(s.mobile))
      .filter(Boolean),
  );
  const promoters = new Set(
    listOps('promoter')
      .map((p) => last10(p.mobile))
      .filter(Boolean),
  );
  const manual = new Map(listOps('leaderboardExclusion').map((e) => [e.id, e]));
  /** @type {Map<string, string>} */
  const out = new Map();
  const reasonFor = (customerId, mobile) => {
    const m = last10(mobile);
    if (customerId && manual.has(customerId)) return 'MANUAL';
    if (m && staff.has(m)) return 'STAFF';
    if (m && promoters.has(m)) return 'PROMOTER';
    return null;
  };
  const mark = (key, why) => key && why && !out.has(key) && out.set(key, why);
  for (const c of customers) {
    const why = reasonFor(c.id, c.mobile);
    if (!why) continue;
    mark(homeOf.get(c.id), why);
    for (const [key, r] of registered) if (r.members.has(c.id)) mark(key, why);
  }
  for (const x of all) mark(x.key, reasonFor(x.o.customerId, x.o.mobile));
  return out;
}

// ── unlock (29d) ────────────────────────────────────────────────────────────

/** Households counted toward the unlock, both ways, for one community. */
export function householdCounts(data, communityId) {
  const since = addDaysISO(todayISO(data.now), -30);
  const month = monthOf(data.now);
  let registered = 0;
  let ordering30 = 0;
  let orderingMonth = 0;
  for (const [key, r] of data.registered)
    if (r.communityId === communityId && !data.excluded.has(key)) registered += 1;
  for (const [key, list] of data.delivered) {
    if (data.meta.get(key)?.communityId !== communityId || data.excluded.has(key)) continue;
    if (list.some((x) => x.day >= since)) ordering30 += 1;
    if (list.some((x) => x.day.startsWith(month))) orderingMonth += 1;
  }
  return { registered, ordering30, orderingMonth };
}

/**
 * Is the board open in this community? The override wins; on AUTO it opens at the threshold and
 * stays open (unlockedAt is kept), so a household moving out does not close it again. The first
 * time it opens records `leaderboard_unlocked` — once.
 */
export function unlockState(data, communityId) {
  const s = data.settings;
  const counts = householdCounts(data, communityId);
  const rec = getOps('leaderboardCommunity', communityId) || {};
  const override = ['ON', 'OFF'].includes(rec.override) ? rec.override : 'AUTO';
  const unlockAt = Math.max(1, Number(s.unlockAt) || 30);
  const basis = s.unlockBasis === 'ORDERING' ? 'ORDERING' : 'REGISTERED';
  const counted = basis === 'ORDERING' ? counts.ordering30 : counts.registered;
  const reached = counted >= unlockAt;
  let unlocked =
    s.enabled !== false &&
    (override === 'ON' || (override === 'AUTO' && (reached || !!rec.unlockedAt)));
  if (unlocked && !rec.unlockedAt) {
    const at = new Date(data.now).toISOString();
    putOpsSoft('leaderboardCommunity', communityId, { ...rec, override, unlockedAt: at });
    track('leaderboard_unlocked', {
      community_id: communityId,
      households: counted,
      basis: basis.toLowerCase(),
      by: override === 'ON' ? 'admin' : 'threshold',
    });
  }
  return {
    ...counts,
    unlockAt,
    basis,
    counted,
    remaining: Math.max(0, unlockAt - counted),
    override,
    unlocked,
    unlockedAt: rec.unlockedAt || (unlocked ? new Date(data.now).toISOString() : null),
  };
}

// ── the boards (29b) ────────────────────────────────────────────────────────

/** Longest run of consecutive weeks with a delivered order, among `days` (YYYY-MM-DD). */
export function longestWeekRun(days) {
  const weeks = [...new Set(days.map(weekOf))].sort((a, b) => a - b);
  let best = 0;
  let run = 0;
  for (let i = 0; i < weeks.length; i += 1) {
    run = i > 0 && weeks[i] === weeks[i - 1] + 1 ? run + 1 : 1;
    best = Math.max(best, run);
  }
  return best;
}

const inPeriod = (day, period) => period === 'ALL' || day.startsWith(period);
const periodEnd = (period, now) => (period === 'ALL' ? todayISO(now) : lastDayOf(period));

/**
 * Invitations that count (29h): the invited customer's FIRST delivered order, delivered to a flat
 * that is not the inviter's, and that is that flat's first delivered order ever (a flat already on
 * Fooducia cannot be "invited" again by a second phone). Each invited flat counts once.
 * @returns {{ inviterKey: string, inviteeKey: string, day: string }[]}
 */
export function countedInvites(data) {
  const firstOfCustomer = new Map();
  for (const list of data.delivered.values())
    for (const x of list)
      if (x.o.customerId) {
        const cur = firstOfCustomer.get(x.o.customerId);
        if (!cur || x.day < cur.day) firstOfCustomer.set(x.o.customerId, x);
      }
  const out = [];
  const usedInvitee = new Set();
  const refs = listOps('referral')
    .filter((r) => r.referrerId && (r.refereeId || r.id) && r.status !== 'VOID')
    .map((r) => ({ r, first: firstOfCustomer.get(r.refereeId || r.id) }))
    .filter((x) => x.first)
    .sort((a, b) => (a.first.day < b.first.day ? -1 : 1));
  for (const { r, first } of refs) {
    const inviterKey = data.homeOf.get(r.referrerId);
    const inviteeKey = first.key;
    if (!inviterKey || inviterKey === inviteeKey || usedInvitee.has(inviteeKey)) continue;
    // The flat's own first delivered order must be this one.
    if (data.delivered.get(inviteeKey)?.[0]?.o.id !== first.o.id) continue;
    usedInvitee.add(inviteeKey);
    out.push({ inviterKey, inviteeKey, day: first.day });
  }
  return out;
}

/**
 * One board, every household that scored, best first.
 * @param {ReturnType<typeof collect>} data
 * @param {string} communityId
 * @param {'invites'|'orders'} board
 * @param {string} period 'ALL' or 'YYYY-MM'
 */
export function rankBoard(data, communityId, board, period, invites = null) {
  const end = periodEnd(period, data.now);
  const scores = new Map();
  if (board === 'orders') {
    for (const [key, list] of data.delivered) {
      if (data.meta.get(key)?.communityId !== communityId) continue;
      const n = list.filter((x) => inPeriod(x.day, period) && x.day <= end).length;
      if (n > 0) scores.set(key, n);
    }
  } else {
    for (const inv of invites || countedInvites(data)) {
      if (data.meta.get(inv.inviterKey)?.communityId !== communityId) continue;
      if (!inPeriod(inv.day, period) || inv.day > end) continue;
      scores.set(inv.inviterKey, (scores.get(inv.inviterKey) || 0) + 1);
    }
  }
  const rows = [...scores]
    .filter(([key]) => !data.excluded.has(key))
    .map(([key, score]) => {
      const days = (data.delivered.get(key) || []).map((x) => x.day).filter((d) => d <= end);
      return {
        key,
        score,
        run: longestWeekRun(days),
        firstDay: days[0] || '9999-12-31',
        block: data.meta.get(key)?.block || null,
        rank: 0, // set below, once sorted
      };
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.run - a.run ||
        (a.firstDay < b.firstDay ? -1 : a.firstDay > b.firstDay ? 1 : 0) ||
        (a.key < b.key ? -1 : 1),
    );
  rows.forEach((r, i) => (r.rank = i + 1));
  return rows;
}

/**
 * The one step that moves a household up (29c): the fewest more delivered orders (or delivered
 * invitations) that lift it at least one place, and the place it reaches. Counted conservatively —
 * a tie is assumed lost — so the promise is never bigger than the truth.
 */
export function nextStep(rows, key, board) {
  const action = board === 'orders' ? 'ORDER' : 'INVITE';
  const mine = rows.find((r) => r.key === key);
  if (mine?.rank === 1) return { action, more: 0, toRank: 1, top: true };
  // Not on the board yet: one delivered order (or invitation) puts it there.
  if (!mine)
    return { action, more: 1, toRank: 1 + rows.filter((r) => r.score >= 1).length, top: false };
  const score = mine?.score || 0;
  const rank = mine?.rank || rows.length + 1;
  for (let more = 1; more <= 60; more += 1) {
    const toRank = 1 + rows.filter((r) => r.key !== key && r.score >= score + more).length;
    if (toRank < rank) return { action, more, toRank, top: false };
  }
  return { action, more: 1, toRank: rank, top: false };
}

// ── what a customer sees ────────────────────────────────────────────────────

/** The opt-in of whoever in the household last chose to be shown. */
function shownName(data, key) {
  const members = data.meta.get(key)?.members || new Set();
  let best = null;
  for (const cid of members) {
    const p = getOps('leaderboardProfile', cid);
    if (p?.shown && p.displayName && (!best || String(p.updatedAt) > String(best.updatedAt)))
      best = p;
  }
  return best?.displayName || null;
}

/** A row as another household may see it: a rank, a number, a chosen name or a tower. */
export function publicRow(data, r, myKey) {
  const name = shownName(data, r.key);
  return {
    rank: r.rank,
    score: r.score,
    isMe: r.key === myKey,
    name,
    // "A neighbour in Tower C" — the tower, never the flat.
    block: name ? null : r.block,
  };
}

/** Top N for a customer, plus their own place and next step. */
export function boardForCustomer(data, communityId, board, period, myKey, invites) {
  const rows = rankBoard(data, communityId, board, period, invites);
  const n = Math.max(3, Math.min(50, Number(data.settings.topN) || 10));
  const omit = data.settings.hiddenRows === 'OMIT';
  const top = rows
    .slice(0, n)
    .map((r) => publicRow(data, r, myKey))
    .filter((r) => r.isMe || !omit || r.name);
  const mine = rows.find((r) => r.key === myKey);
  return {
    rows: top,
    total: rows.length,
    me: {
      rank: mine?.rank || null,
      score: mine?.score || 0,
      inTop: !!mine && mine.rank <= n,
      next: myKey && !data.excluded.has(myKey) ? nextStep(rows, myKey, board) : null,
    },
  };
}

/** The tower picture (29f): per block, the share of its registered households that ordered. */
export function towersFor(data, communityId) {
  const community = data.communities.find((c) => c.id === communityId);
  const month = monthOf(data.now);
  const byBlock = new Map(
    (community?.blocks || []).map((b) => [norm(b), { block: b, homes: 0, ordered: 0 }]),
  );
  const keys = new Set(
    [...data.registered.keys()].filter((k) => data.registered.get(k).communityId === communityId),
  );
  for (const k of keys) {
    if (data.excluded.has(k)) continue;
    const b = norm(data.registered.get(k).block);
    if (!byBlock.has(b))
      byBlock.set(b, { block: data.registered.get(k).block, homes: 0, ordered: 0 });
    const t = byBlock.get(b);
    t.homes += 1;
    if ((data.delivered.get(k) || []).some((x) => x.day.startsWith(month))) t.ordered += 1;
  }
  return [...byBlock.values()].map((t) => ({
    ...t,
    fill: t.homes > 0 ? Math.round((t.ordered / t.homes) * 100) / 100 : 0,
  }));
}

/** Community against community: aggregates only. */
export function compareCommunities(data, myCommunityId) {
  return data.communities
    .filter((c) => c.isActive !== false)
    .map((c) => {
      const u = unlockState(data, c.id);
      return {
        id: c.id,
        name: c.name,
        households: u.registered,
        orderedThisMonth: u.orderingMonth,
        fill:
          u.registered > 0
            ? Math.round((Math.min(u.orderingMonth, u.registered) / u.registered) * 100) / 100
            : 0,
        unlocked: u.unlocked,
        isMine: c.id === myCommunityId,
      };
    })
    .sort((a, b) => b.fill - a.fill || b.households - a.households || a.name.localeCompare(b.name));
}

/** The customer's own leaderboard profile (with a suggested name: first name and tower). */
export function profileFor(customerId, data) {
  const p = getOps('leaderboardProfile', customerId);
  const c = getCustomer(customerId);
  const key = data.homeOf.get(customerId);
  const block = key ? data.meta.get(key)?.block : null;
  const first =
    String(c?.name || '')
      .trim()
      .split(/\s+/)[0] || '';
  return {
    joined: !!p?.shown,
    shown: !!p?.shown,
    displayName: p?.displayName || null,
    suggestedName: first ? (block ? `${first}, ${block}` : first).slice(0, 24) : null,
    decided: !!p,
  };
}

// ── month end (29e, 29h, 29i) ───────────────────────────────────────────────

const monthId = (month, communityId) => `${month}_${communityId}`;
export const giftFor = (settings, place) =>
  String([settings.giftFirst, settings.giftSecond, settings.giftThird][place - 1] || '').trim() ||
  null;

/**
 * Top three on each board, one prize per household: a household on both boards keeps the better
 * place (equal places: the invitations board, listed first in the strategy) and the other board's
 * place passes down to the next household.
 */
export function pickWinners(byBoard) {
  /** key → board it is kept for */
  const kept = new Map();
  for (let guard = 0; guard < 20; guard += 1) {
    const picks = {};
    for (const board of BOARDS)
      picks[board] = byBoard[board]
        .filter((r) => r.score > 0 && (!kept.has(r.key) || kept.get(r.key) === board))
        .slice(0, PLACES);
    const [a, b] = BOARDS;
    const clash = picks[a].find((r) => picks[b].some((x) => x.key === r.key));
    if (!clash) {
      return BOARDS.flatMap((board) =>
        picks[board].map((r, i) => ({ board, place: i + 1, key: r.key, score: r.score })),
      );
    }
    const pa = picks[a].findIndex((r) => r.key === clash.key);
    const pb = picks[b].findIndex((r) => r.key === clash.key);
    kept.set(clash.key, pb < pa ? b : a);
  }
  return [];
}

/** Households with a delivered order in each of the month's four weeks (days 1–7, 8–14, 15–21, 22–end). */
export function everyWeekHouseholds(data, communityId, month) {
  const out = [];
  for (const [key, list] of data.delivered) {
    if (data.meta.get(key)?.communityId !== communityId || data.excluded.has(key)) continue;
    const q = new Set(
      list
        .filter((x) => x.day.startsWith(month))
        .map((x) => Math.min(3, Math.floor((Number(x.day.slice(8, 10)) - 1) / 7))),
    );
    if (q.size === 4) out.push(key);
  }
  return out;
}

/** The member of a household to name on a prize: whoever joined the board, else the latest orderer. */
function contactFor(data, key) {
  const members = [...(data.meta.get(key)?.members || [])];
  const shown = members.find((cid) => getOps('leaderboardProfile', cid)?.shown);
  if (shown) return shown;
  const list = data.delivered.get(key) || [];
  return list[list.length - 1]?.o.customerId || members[0] || null;
}

/**
 * Work out a month's winners for one community. Nothing is announced: the record waits for an
 * operator's approval. An approved month is never recomputed.
 */
export async function computeMonth(month, communityId, { data = collect(), force = false } = {}) {
  const id = monthId(month, communityId);
  const existing = getOps('leaderboardMonth', id);
  if (existing && (existing.status === 'APPROVED' || !force)) return existing;
  const invites = countedInvites(data);
  const byBoard = {
    invites: rankBoard(data, communityId, 'invites', month, invites),
    orders: rankBoard(data, communityId, 'orders', month, invites),
  };
  const winners = pickWinners(byBoard).map((w) => ({
    ...w,
    householdId: householdId(w.key),
    block: data.meta.get(w.key)?.block || null,
    customerId: contactFor(data, w.key),
    giftItem: giftFor(data.settings, w.place),
    giftStatus: 'PENDING',
    giftDeliveredAt: null,
  }));
  const everyone = data.settings.rewardEveryone
    ? everyWeekHouseholds(data, communityId, month).map((key) => ({
        key,
        householdId: householdId(key),
        block: data.meta.get(key)?.block || null,
        customerId: contactFor(data, key),
        giftStatus: 'PENDING',
      }))
    : [];
  return putOps('leaderboardMonth', id, {
    month,
    communityId,
    status: 'AWAITING_APPROVAL',
    computedAt: new Date().toISOString(),
    winners,
    everyone,
    approvedAt: null,
  });
}

/**
 * On (or after) the 1st, IST: last month's winners for every community whose board is open.
 * Idempotent — a month already worked out is left alone. Run by the hourly timer and whenever the
 * admin page opens, so a missed hour (a deploy, a sleeping instance) costs nothing.
 */
export async function runMonthEnd(now = Date.now()) {
  const month = previousMonth(monthOf(now));
  const data = collect(now);
  if (data.settings.enabled === false) return [];
  const done = [];
  for (const c of data.communities) {
    if (getOps('leaderboardMonth', monthId(month, c.id))) continue;
    if (!unlockState(data, c.id).unlocked) continue;
    done.push(await computeMonth(month, c.id, { data }));
  }
  return done;
}

let monthTimer = null;
/** Hourly; only the instance holding the scheduled-jobs lease runs it. */
export function startLeaderboardMonthEnd(isLeader, everyMs = 60 * 60e3) {
  if (monthTimer) return monthTimer;
  monthTimer = setInterval(() => {
    if (!isLeader()) return;
    runMonthEnd().catch((e) =>
      // eslint-disable-next-line no-console
      console.error('[leaderboard] month end failed:', e?.message || e),
    );
  }, everyMs);
  monthTimer.unref?.();
  return monthTimer;
}

/** Latest APPROVED month for a community, for the customer screen (names: chosen ones only). */
export function approvedWinnersFor(data, communityId, myKey) {
  const recs = listOps('leaderboardMonth')
    .filter((m) => m.communityId === communityId && m.status === 'APPROVED')
    .sort((a, b) => (a.month < b.month ? 1 : -1));
  const rec = recs[0];
  if (!rec) return null;
  return {
    month: rec.month,
    winners: (rec.winners || []).map((w) => {
      const name = shownName(data, w.key);
      return {
        board: w.board,
        place: w.place,
        score: w.score,
        isMe: w.key === myKey,
        name,
        block: name ? null : w.block,
      };
    }),
  };
}

/** Days left in this IST month, and the month's last day — "the month ends on the 31st". */
export function monthEndInfo(now = Date.now()) {
  const month = monthOf(now);
  const end = lastDayOf(month);
  const today = todayISO(now);
  const daysLeft = Math.round(
    (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 864e5,
  );
  return { month, endsOn: end, daysLeft };
}
