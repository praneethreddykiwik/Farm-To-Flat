/**
 * A working stand-in for the community leaderboard API (apps/api/src/routes/leaderboard.js), so the
 * screen can be opened with mocks on. Same SHAPES as the real API, made-up neighbours.
 *
 * The board is open in the demo (34 of 30 households) so every part of the screen shows; set
 * `mockLeaderboard.locked = true` (dev drawer / tests) to see the "coming soon" state instead.
 * The counting rules themselves live in apps/api/src/lib/leaderboard.js and are tested there.
 */
import { COMMUNITIES } from './data';
import { checkDisplayName, cleanDisplayName } from '../../lib/validators';

export const mockLeaderboard = { locked: false, profile: null };

export function resetMockLeaderboard() {
  mockLeaderboard.locked = false;
  mockLeaderboard.profile = null;
}

const ok = (body, status = 200) => ({ status, body: JSON.parse(JSON.stringify(body)) });
const err = (status, code, message) => ({ status, body: { error: { code, message } } });

const NAMES = [
  'Sunny side',
  'The Raos',
  'Priya, Tower C',
  null,
  'Green thumbs',
  null,
  'Anil K',
  null,
  'Lakshmi',
  null,
];

function monthEnd() {
  const ist = new Date(Date.now() + 5.5 * 3600e3);
  const y = ist.getUTCFullYear();
  const m = ist.getUTCMonth();
  const end = new Date(Date.UTC(y, m + 1, 0));
  const today = new Date(Date.UTC(y, m, ist.getUTCDate()));
  return {
    month: `${y}-${String(m + 1).padStart(2, '0')}`,
    endsOn: end.toISOString().slice(0, 10),
    daysLeft: Math.round((end.getTime() - today.getTime()) / 864e5),
  };
}

const previousMonth = (month) => {
  const [y, m] = month.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
};

function profile(state) {
  const p = mockLeaderboard.profile;
  const first = String(state.customer?.name || '').split(' ')[0];
  const block = state.addresses.find((a) => a.isDefault)?.block;
  return {
    joined: !!p?.shown,
    shown: !!p?.shown,
    displayName: p?.displayName || null,
    suggestedName: first ? (block ? `${first}, ${block}` : first).slice(0, 24) : null,
    decided: !!p,
  };
}

function board(blocks, scores, myRank, action) {
  const rows = scores.map((score, i) => {
    const isMe = i + 1 === myRank;
    const name = isMe ? null : NAMES[i % NAMES.length];
    return {
      rank: i + 1,
      score,
      isMe,
      name: isMe && mockLeaderboard.profile?.shown ? mockLeaderboard.profile.displayName : name,
      block: name && !isMe ? null : blocks[i % blocks.length],
    };
  });
  const mine = rows.find((r) => r.isMe);
  const ahead = rows.find((r) => r.rank === myRank - 1);
  if (!myRank)
    return {
      rows,
      total: rows.length,
      me: {
        rank: null,
        score: 0,
        inTop: false,
        next: { action, more: 1, toRank: rows.length + 1, top: false },
      },
    };
  return {
    rows,
    total: rows.length + 6,
    me: {
      rank: myRank,
      score: mine?.score || 0,
      inTop: !!mine,
      next:
        myRank === 1
          ? { action, more: 0, toRank: 1, top: true }
          : {
              action,
              more: Math.max(1, (ahead?.score || 1) - (mine?.score || 0) + 1),
              toRank: myRank - 1,
              top: false,
            },
    },
  };
}

/**
 * @param {string} method
 * @param {string} p
 * @param {any} body
 * @param {{ customer: any, addresses: any[] }} state
 */
export function handleLeaderboard(method, p, body, state) {
  if (!p.startsWith('/leaderboard')) return null;
  const addr = state.addresses.find((a) => a.isDefault) || state.addresses[0];
  const community = COMMUNITIES.find((c) => c.id === addr?.communityId) || null;

  if (method === 'GET' && p === '/leaderboard/me') return ok({ profile: profile(state) });
  if (method === 'PUT' && p === '/leaderboard/me') {
    if (typeof body?.shown !== 'boolean') return err(422, 'VALIDATION', 'Invalid request.');
    const typed = body.displayName != null ? cleanDisplayName(body.displayName) : null;
    const name = typed || mockLeaderboard.profile?.displayName || null;
    if (body.shown && !name)
      return err(422, 'VALIDATION', 'Choose a display name to join the board.');
    if (typed && checkDisplayName(typed))
      return err(422, 'VALIDATION', 'Choose another display name.');
    mockLeaderboard.profile = { shown: body.shown, displayName: name };
    return ok({ profile: profile(state) });
  }
  if (method === 'GET' && p === '/leaderboard/compare')
    return ok({
      communities: COMMUNITIES.map((c, i) => {
        const households = [64, 41, 22, 35, 18][i % 5];
        const ordered = Math.round(households * [0.62, 0.48, 0.3, 0.55, 0.2][i % 5]);
        return {
          id: c.id,
          name: c.name,
          households,
          orderedThisMonth: ordered,
          fill: Math.round((ordered / households) * 100) / 100,
          unlocked: households >= 30,
          isMine: c.id === community?.id,
        };
      }).sort((a, b) => b.fill - a.fill),
    });
  if (method === 'GET' && p === '/leaderboard') {
    const base = {
      enabled: true,
      monthEnd: monthEnd(),
      profile: profile(state),
      features: { towers: true, compare: true },
      topN: 10,
    };
    if (!community) return ok({ ...base, community: null, status: null, towers: [], boards: null });
    const blocks = community.blocks || [];
    const towers = blocks.map((b, i) => {
      const homes = 6 + ((i * 7) % 9);
      const ordered = Math.min(
        homes,
        Math.round(homes * [0.8, 0.45, 0.6, 0.25, 0.7, 0.35, 0.55, 0.15][i % 8]),
      );
      return { block: b, homes, ordered, fill: Math.round((ordered / homes) * 100) / 100 };
    });
    const households = mockLeaderboard.locked ? 18 : 34;
    const status = {
      unlocked: !mockLeaderboard.locked,
      households,
      unlockAt: 30,
      remaining: Math.max(0, 30 - households),
      basis: 'REGISTERED',
    };
    const common = {
      ...base,
      community: { id: community.id, name: community.name },
      status,
      towers,
      excluded: false,
    };
    if (mockLeaderboard.locked) return ok({ ...common, boards: null, winners: null });
    return ok({
      ...common,
      boards: {
        orders: {
          month: board(blocks, [9, 8, 7, 7, 6, 5, 4, 4, 3, 2], 7, 'ORDER'),
          all: board(blocks, [41, 38, 30, 27, 22, 20, 18, 15, 12, 11], 9, 'ORDER'),
        },
        invites: {
          month: board(blocks, [3, 2, 1], 0, 'INVITE'),
          all: board(blocks, [7, 5, 4, 3, 2, 2, 1], 0, 'INVITE'),
        },
      },
      winners: {
        month: previousMonth(monthEnd().month),
        winners: [
          { board: 'invites', place: 1, score: 4, isMe: false, name: 'Sunny side', block: null },
          {
            board: 'invites',
            place: 2,
            score: 3,
            isMe: false,
            name: null,
            block: blocks[1] || null,
          },
          { board: 'orders', place: 1, score: 12, isMe: false, name: 'The Raos', block: null },
          {
            board: 'orders',
            place: 2,
            score: 11,
            isMe: false,
            name: null,
            block: blocks[2] || null,
          },
          { board: 'orders', place: 3, score: 10, isMe: false, name: 'Lakshmi', block: null },
        ],
      },
    });
  }
  return null;
}
