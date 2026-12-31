/**
 * Community leaderboard (WP-17; Leaderboard Strategy v4; Build List 29a–29i).
 *
 * Every rule gets its own test, on a community of its own so the seed data cannot help or hurt:
 *   unlock at the threshold (both ways of counting) and the admin override;
 *   delivered orders only, each once, size never matters;
 *   an invitation counts only when a different flat makes its first delivered order;
 *   staff, promoters and hand-excluded households never appear;
 *   ties → longer weekly run, then earlier first order;
 *   one prize a month per household;
 *   display names refused when they carry a number, an address, a link or abuse;
 *   nothing about another household reaches a customer but a chosen name or a tower;
 *   who in the admin may do what.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.ADMIN_TOKEN = process.env.ADMIN_TOKEN || 'test-admin-token';
process.env.ADMIN_GOOGLE_EMAILS = 'owner@fooducia.test:SUPER_ADMIN,agency@rapture7.test:VIEWER';
const TOKEN = process.env.ADMIN_TOKEN;

const { app } = await import('../src/index.js');
const store = await import('../src/store.js');
const cs = await import('../src/customer-store.js');
const ops = await import('../src/ops-store.js');
const access = await import('../src/access-store.js');
const lb = await import('../src/lib/leaderboard.js');
const { displayNameProblem } = await import('../src/lib/validators.js');
const { roleMayAccess } = await import('../src/routes/admin/auth.js');
const { issueAdminSession } = await import('../src/lib/admin-session.js');
const { listEvents } = await import('../src/lib/events.js');

const admin = (method, path) =>
  request(app)[method.toLowerCase()](`/api/v1/admin${path}`).set('x-admin-token', TOKEN);
const viewer = issueAdminSession({ email: 'agency@rapture7.test', role: 'VIEWER' }).token;
const asViewer = (method, path) =>
  request(app)[method.toLowerCase()](`/api/v1/admin${path}`).set('x-admin-session', viewer);
const product = store.listProducts()[0];

let seq = 0;
/** A fresh mobile number per household (starts 7, so it never collides with other suites). */
const nextMobile = () => `7${String(300000000 + (seq += 1)).padStart(9, '0')}`;

/** A signed-in customer with a saved address — one registered household. */
async function household(community, block, flat, name = null) {
  const mobile = nextMobile();
  await cs.requestOtp(mobile);
  const v = await cs.verifyOtp(mobile, '123456');
  const cid = v.customer.id;
  if (name) cs.updateCustomer(cid, { name });
  const r = cs.addAddress(cid, { communityId: community.id, block, flat, recipientName: name });
  expect(r.error).toBeUndefined();
  const { accessToken } = cs.issueTokens(cid);
  return { cid, mobile, block, flat, name, token: accessToken };
}

/** A delivered (or other) order to that household's flat. */
function order(
  h,
  community,
  { day, status = 'DELIVERED', qty = 1, flat = h.flat, block = h.block } = {},
) {
  return store.createOrder({
    communityId: community.id,
    block,
    flat,
    lines: [[product.id, qty]],
    customerId: h.cid,
    customerName: h.name,
    mobile: h.mobile,
    status,
    deliveryDate: day || new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10),
    window: 'MORNING',
  });
}

const makeCommunity = (name, blocks = ['Tower A', 'Tower B', 'Tower C']) =>
  store.createCommunity({ name, area: 'Test', blocks, lat: 17.1, lng: 78.1 });

const get = (h, path = '') =>
  request(app)
    .get(`/api/v1/leaderboard${path}`)
    .set({ Authorization: `Bearer ${h.token}` });

beforeAll(async () => {
  await ops.saveSettings('leaderboard', { unlockAt: 5, unlockBasis: 'REGISTERED' });
});

// ── unlock (29d) ──────────────────────────────────────────────────────────────
describe('unlock', () => {
  it('stays locked below the threshold and says how many more households it needs', async () => {
    const c = makeCommunity('Locked Heights');
    const hs = [];
    for (let i = 0; i < 4; i += 1) hs.push(await household(c, 'Tower A', `10${i}`));
    const r = await get(hs[0]);
    expect(r.status).toBe(200);
    expect(r.body.status).toMatchObject({
      unlocked: false,
      households: 4,
      unlockAt: 5,
      remaining: 1,
    });
    expect(r.body.boards).toBe(null);
    // The tower picture is already there on the "coming soon" screen.
    expect(r.body.towers.map((t) => t.block)).toEqual(['Tower A', 'Tower B', 'Tower C']);
    expect(r.body.towers[0].homes).toBe(4);
  });

  it('opens by itself at the threshold, records leaderboard_unlocked once, and stays open', async () => {
    const c = makeCommunity('Opening Court');
    const hs = [];
    for (let i = 0; i < 5; i += 1) hs.push(await household(c, 'Tower B', `20${i}`));
    const r = await get(hs[0]);
    expect(r.body.status.unlocked).toBe(true);
    expect(r.body.boards).toBeTruthy();
    await get(hs[1]);
    await admin('GET', '/leaderboard');
    const unlocked = listEvents({ name: 'leaderboard_unlocked' }).filter(
      (e) => e.props.community_id === c.id,
    );
    expect(unlocked).toHaveLength(1);
    // Raising the bar later does not close a board that already opened.
    await ops.saveSettings('leaderboard', { unlockAt: 50 });
    expect((await get(hs[0])).body.status.unlocked).toBe(true);
    await ops.saveSettings('leaderboard', { unlockAt: 5 });
  });

  it('counts ordering households instead when the setting says so', async () => {
    const c = makeCommunity('Ordering Gardens');
    const hs = [];
    for (let i = 0; i < 6; i += 1) hs.push(await household(c, 'Tower A', `30${i}`));
    await ops.saveSettings('leaderboard', { unlockBasis: 'ORDERING' });
    let r = await get(hs[0]);
    expect(r.body.status).toMatchObject({ unlocked: false, households: 0, basis: 'ORDERING' });
    for (const h of hs.slice(0, 5)) order(h, c);
    r = await get(hs[0]);
    expect(r.body.status).toMatchObject({ unlocked: true, households: 5 });
    await ops.saveSettings('leaderboard', { unlockBasis: 'REGISTERED' });
  });

  it('the admin can force it on or off per community', async () => {
    const c = makeCommunity('Override Towers');
    const h = await household(c, 'Tower A', '401');
    const on = await admin('PUT', `/leaderboard/communities/${c.id}/override`).send({
      override: 'ON',
    });
    expect(on.status).toBe(200);
    expect((await get(h)).body.status.unlocked).toBe(true);
    await admin('PUT', `/leaderboard/communities/${c.id}/override`).send({ override: 'OFF' });
    expect((await get(h)).body.status.unlocked).toBe(false);
    const bad = await admin('PUT', `/leaderboard/communities/${c.id}/override`).send({
      override: 'MAYBE',
    });
    expect(bad.status).toBe(422);
    const list = await admin('GET', '/leaderboard');
    const row = list.body.communities.find((x) => x.id === c.id);
    expect(row).toMatchObject({ override: 'OFF', unlocked: false, registered: 1, unlockAt: 5 });
  });

  it('the master switch hides it everywhere', async () => {
    const c = makeCommunity('Switch Point');
    const h = await household(c, 'Tower A', '501');
    await ops.saveSettings('leaderboard', { enabled: false });
    const r = await get(h);
    expect(r.body.enabled).toBe(false);
    expect(r.body.boards).toBe(null);
    await ops.saveSettings('leaderboard', { enabled: true });
  });
});

// ── fairness (29h) ────────────────────────────────────────────────────────────
describe('fairness rules', () => {
  let c;
  let hs;
  beforeAll(async () => {
    c = makeCommunity('Fairness Enclave');
    hs = [];
    for (let i = 0; i < 6; i += 1) hs.push(await household(c, 'Tower A', `60${i}`));
  });
  const ordersBoard = (period = 'ALL') => lb.rankBoard(lb.collect(), c.id, 'orders', period);
  const scoreOf = (h, period) =>
    ordersBoard(period).find((r) => r.key === lb.householdKey(c.id, h.block, h.flat))?.score || 0;

  it('counts delivered orders only — cancelled, failed and undelivered do not count', () => {
    order(hs[0], c, { day: '2026-10-02' });
    order(hs[0], c, { day: '2026-10-03', status: 'CANCELLED' });
    order(hs[0], c, { day: '2026-10-04', status: 'PAYMENT_FAILED' });
    order(hs[0], c, { day: '2026-10-05', status: 'OUT_FOR_DELIVERY' });
    expect(scoreOf(hs[0])).toBe(1);
  });

  it('counts each order once, whatever its size', () => {
    order(hs[1], c, { day: '2026-10-02', qty: 40 });
    order(hs[2], c, { day: '2026-10-02', qty: 1 });
    order(hs[2], c, { day: '2026-10-03', qty: 1 });
    expect(scoreOf(hs[1])).toBe(1);
    expect(scoreOf(hs[2])).toBe(2);
  });

  it('two phones in one flat are one household', async () => {
    const twin = await household(c, 'Tower A', '6-05');
    order(hs[5], c, { day: '2026-10-06' });
    order(twin, c, { day: '2026-10-07' });
    const rows = ordersBoard().filter((r) => r.key === lb.householdKey(c.id, 'Tower A', '605'));
    expect(rows).toHaveLength(1);
    expect(rows[0].score).toBe(2);
  });

  it('this month and all time are separate views', () => {
    const month = lb.monthOf();
    order(hs[3], c);
    expect(scoreOf(hs[3], month)).toBe(1);
    expect(scoreOf(hs[0], month)).toBe(0); // its order was in October
    expect(scoreOf(hs[0], 'ALL')).toBe(1);
  });

  it('an invitation counts only when a different flat makes its first delivered order', async () => {
    const inviter = hs[4];
    order(inviter, c, { day: '2026-09-01' });
    const friend = await household(c, 'Tower B', '701');
    const sameFlat = await household(c, 'Tower A', inviter.flat); // a second phone at home
    const notYet = await household(c, 'Tower C', '702');
    const old = await household(c, 'Tower C', '703');
    order(old, c, { day: '2026-08-01', status: 'DELIVERED' }); // the flat was already ordering
    const oldPhone2 = await household(c, 'Tower C', '703');
    for (const who of [friend, sameFlat, notYet, oldPhone2])
      ops.putOpsSoft('referral', who.cid, {
        refereeId: who.cid,
        referrerId: inviter.cid,
        status: 'PENDING',
      });
    order(friend, c, { day: '2026-10-10' }); // counts
    order(sameFlat, c, { day: '2026-10-11' }); // same flat: no
    order(notYet, c, { day: '2026-10-12', status: 'CONFIRMED' }); // not delivered: no
    order(oldPhone2, c, { day: '2026-10-13' }); // the flat's first order was months ago: no
    const inv = lb.rankBoard(lb.collect(), c.id, 'invites', 'ALL');
    expect(inv).toHaveLength(1);
    expect(inv[0]).toMatchObject({ key: lb.householdKey(c.id, 'Tower A', inviter.flat), score: 1 });
    // A second delivered order by the same invited flat changes nothing.
    order(friend, c, { day: '2026-10-20' });
    expect(lb.rankBoard(lb.collect(), c.id, 'invites', 'ALL')[0].score).toBe(1);
    // Counted in the month of that first delivered order.
    expect(lb.rankBoard(lb.collect(), c.id, 'invites', '2026-10')[0].score).toBe(1);
    expect(lb.rankBoard(lb.collect(), c.id, 'invites', '2026-11')).toHaveLength(0);
  });

  it('staff, promoter and hand-excluded households never appear — nor anyone in their flat', async () => {
    const staffer = await household(c, 'Tower B', '801');
    const staffFamily = await household(c, 'Tower B', '801');
    const promoter = await household(c, 'Tower B', '802');
    const agency = await household(c, 'Tower B', '803');
    access.addStaff({ mobile: staffer.mobile, role: 'FULFILMENT', name: 'Packer' });
    await ops.putOps('promoter', 'LBPROMO', {
      name: 'Stall',
      mobile: promoter.mobile,
      active: true,
    });
    const ex = await admin('POST', '/leaderboard/exclusions').send({
      mobile: agency.mobile,
      reason: 'Agency',
    });
    expect(ex.status).toBe(200);
    for (const h of [staffFamily, promoter, agency])
      for (let i = 0; i < 9; i += 1) order(h, c, { day: `2026-10-1${i}` });
    const keys = ordersBoard().map((r) => r.key);
    for (const h of [staffer, promoter, agency])
      expect(keys).not.toContain(lb.householdKey(c.id, h.block, h.flat));
    const list = await admin('GET', '/leaderboard/exclusions');
    expect(list.body.households.map((x) => x.reason).sort()).toEqual(
      expect.arrayContaining(['MANUAL', 'PROMOTER', 'STAFF']),
    );
    // Taking the hand exclusion off puts the household back.
    const del = await admin('DELETE', `/leaderboard/exclusions/${ex.body.customerId}`);
    expect(del.status).toBe(200);
    expect(ordersBoard().map((r) => r.key)).toContain(lb.householdKey(c.id, 'Tower B', '803'));
    const missing = await admin('POST', '/leaderboard/exclusions').send({ mobile: '9876501234' });
    expect(missing.status).toBe(404);
  });
});

// ── ties ──────────────────────────────────────────────────────────────────────
describe('ties', () => {
  it('the longer run of weeks with an order wins, then the earlier first order', async () => {
    const c = makeCommunity('Tie Gardens');
    const steady = await household(c, 'Tower A', '1');
    const bursty = await household(c, 'Tower A', '2');
    const early = await household(c, 'Tower A', '3');
    const late = await household(c, 'Tower A', '4');
    // Three orders each. Steady: three weeks in a row. Bursty: one week.
    for (const d of ['2026-10-05', '2026-10-12', '2026-10-19']) order(steady, c, { day: d });
    for (const d of ['2026-10-20', '2026-10-21', '2026-10-22']) order(bursty, c, { day: d });
    // Two orders each, same weekly run: the one who started earlier wins.
    for (const d of ['2026-10-06', '2026-10-26']) order(early, c, { day: d });
    for (const d of ['2026-10-07', '2026-10-27']) order(late, c, { day: d });
    const rows = lb.rankBoard(lb.collect(), c.id, 'orders', '2026-10');
    const at = (h) => rows.find((r) => r.key === lb.householdKey(c.id, h.block, h.flat)).rank;
    expect(at(steady)).toBe(1);
    expect(at(bursty)).toBe(2);
    expect(at(early)).toBe(3);
    expect(at(late)).toBe(4);
  });

  it('counts the weekly run in calendar weeks', () => {
    expect(lb.longestWeekRun(['2026-10-05', '2026-10-12', '2026-10-19'])).toBe(3);
    expect(lb.longestWeekRun(['2026-10-05', '2026-10-06', '2026-10-19'])).toBe(1);
    expect(lb.longestWeekRun([])).toBe(0);
  });
});

// ── own rank and next step (29c) ──────────────────────────────────────────────
describe('next step', () => {
  const rows = [
    { key: 'a', score: 9, rank: 1 },
    { key: 'b', score: 5, rank: 2 },
    { key: 'c', score: 5, rank: 3 },
    { key: 'd', score: 2, rank: 4 },
  ];
  it('says the fewest orders that lift a household at least one place, never promising a tie', () => {
    expect(lb.nextStep(rows, 'd', 'orders')).toEqual({
      action: 'ORDER',
      more: 4,
      toRank: 2,
      top: false,
    });
    expect(lb.nextStep(rows, 'c', 'orders')).toEqual({
      action: 'ORDER',
      more: 1,
      toRank: 2,
      top: false,
    });
    expect(lb.nextStep(rows, 'a', 'orders').top).toBe(true);
    expect(lb.nextStep(rows, 'new', 'invites')).toEqual({
      action: 'INVITE',
      more: 1,
      toRank: 5,
      top: false,
    });
  });
});

// ── month end and prizes (29e, 29i) ───────────────────────────────────────────
describe('month end', () => {
  it('one prize per household: a household top of both boards keeps one, the next moves up', () => {
    const inv = [
      { key: 'x', score: 4 },
      { key: 'y', score: 2 },
      { key: 'z', score: 1 },
    ];
    const ord = [
      { key: 'x', score: 9 },
      { key: 'p', score: 7 },
      { key: 'q', score: 5 },
      { key: 'r', score: 3 },
    ];
    const w = lb.pickWinners({ invites: inv, orders: ord });
    const keys = w.map((x) => x.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(w.filter((x) => x.board === 'invites').map((x) => x.key)).toEqual(['x', 'y', 'z']);
    expect(w.filter((x) => x.board === 'orders').map((x) => x.key)).toEqual(['p', 'q', 'r']);
    // The better place is kept: 2nd on invites but 1st on orders → orders.
    const w2 = lb.pickWinners({
      invites: [
        { key: 'a', score: 5 },
        { key: 'x', score: 4 },
      ],
      orders: [
        { key: 'x', score: 9 },
        { key: 'b', score: 2 },
      ],
    });
    expect(w2.find((x) => x.key === 'x').board).toBe('orders');
    expect(w2.filter((x) => x.board === 'invites').map((x) => x.key)).toEqual(['a']);
  });

  it('lists winners on the 1st, waits for approval, and only then shows them to customers', async () => {
    await ops.saveSettings('leaderboard', { giftFirst: 'Fooducia T-shirt', rewardEveryone: true });
    const c = makeCommunity('Month End Residency');
    const hs = [];
    for (let i = 0; i < 5; i += 1)
      hs.push(await household(c, 'Tower C', `90${i}`, `Resident ${i}`));
    const month = lb.monthOf();
    for (let i = 0; i < 4; i += 1) order(hs[0], c, { day: `${month}-0${i + 1}` });
    order(hs[1], c, { day: `${month}-01` });
    // Every week of the month (1–7, 8–14, 15–21, 22–end) for the 29i list.
    for (const d of ['02', '09', '16', '23']) order(hs[2], c, { day: `${month}-${d}` });
    // The 1st of next month, IST.
    const [y, m] = month.split('-').map(Number);
    const firstNext = Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, 1, 2, 0);
    const done = await lb.runMonthEnd(firstNext);
    const rec = done.find((x) => x.communityId === c.id);
    expect(rec).toMatchObject({ month, status: 'AWAITING_APPROVAL' });
    expect(rec.winners.find((w) => w.board === 'orders' && w.place === 1)).toMatchObject({
      giftItem: 'Fooducia T-shirt',
      giftStatus: 'PENDING',
    });
    expect(rec.everyone).toHaveLength(1);
    // Idempotent: running again does not recompute.
    expect((await lb.runMonthEnd(firstNext)).find((x) => x.communityId === c.id)).toBeUndefined();

    // Customers see nothing yet.
    expect((await get(hs[0])).body.winners).toBe(null);
    // The admin sees who won, with name and flat, for the gift run.
    const list = await admin('GET', '/leaderboard/months');
    const view = list.body.months.find((x) => x.id === rec.id);
    expect(view.winners[0]).toHaveProperty('customerName');
    expect(view.winners[0]).toHaveProperty('flat');
    // Gifts cannot be marked before approval.
    const early = await admin('POST', `/leaderboard/months/${rec.id}/gift`).send({
      board: 'orders',
      place: 1,
    });
    expect(early.status).toBe(409);
    const ok = await admin('POST', `/leaderboard/months/${rec.id}/approve`);
    expect(ok.body.month.status).toBe('APPROVED');
    expect(
      listEvents({ name: 'leaderboard_prize_awarded' }).some((e) => e.props.community_id === c.id),
    ).toBe(true);
    const gift = await admin('POST', `/leaderboard/months/${rec.id}/gift`).send({
      board: 'orders',
      place: 1,
    });
    expect(
      gift.body.month.winners.find((w) => w.board === 'orders' && w.place === 1).giftStatus,
    ).toBe('DELIVERED');
    // An approved month is never recomputed.
    expect((await lb.computeMonth(month, c.id, { force: true })).status).toBe('APPROVED');
    const again = await admin('POST', '/leaderboard/months/compute').send({
      month,
      communityId: c.id,
    });
    expect(again.status).toBe(422); // this month is not over yet in real time
    // Customers now see the winners — hidden households as "a neighbour in Tower C".
    const seen = (await get(hs[4])).body.winners;
    expect(seen.month).toBe(month);
    expect(seen.winners[0]).toMatchObject({ name: null, block: 'Tower C', isMe: false });
    await ops.saveSettings('leaderboard', { rewardEveryone: false });
  });
});

// ── display names (29a) ───────────────────────────────────────────────────────
describe('display names', () => {
  it('refuses numbers, addresses, links, abuse and reserved words; accepts ordinary names', () => {
    for (const bad of [
      'A',
      'x'.repeat(25),
      'Call 98765 43210',
      'asha@example.com',
      'www.asha.in',
      'asha.com',
      'http://x',
      'Fuckface',
      'chutiya B',
      'Fooducia Team',
      'Asha <3',
    ])
      expect([bad, displayNameProblem(bad)]).not.toEqual([bad, null]);
    for (const good of [
      'Asha, Tower C',
      'రమ్య',
      'प्रिया',
      'The Raos',
      'Flat folks 3',
      "D'Souza & Co",
    ])
      expect([good, displayNameProblem(good)]).toEqual([good, null]);
  });

  it('joins with a name, hides, and changes it; refusals say why', async () => {
    const c = makeCommunity('Name Park');
    const h = await household(c, 'Tower A', '11', 'Asha Rao');
    const me = await get(h, '/me');
    expect(me.body.profile).toMatchObject({ joined: false, suggestedName: 'Asha, Tower A' });
    const put = (body) =>
      request(app)
        .put('/api/v1/leaderboard/me')
        .set({ Authorization: `Bearer ${h.token}` })
        .send(body);
    let r = await put({ shown: true, displayName: 'Ring 9876543210' });
    expect(r.status).toBe(422);
    expect(r.body.error.message).toBe('Leave out phone numbers.');
    r = await put({ shown: true });
    expect(r.status).toBe(422);
    r = await put({ shown: true, displayName: '  Asha   R ' });
    expect(r.status).toBe(200);
    expect(r.body.profile).toMatchObject({ joined: true, displayName: 'Asha R' });
    r = await put({ shown: false });
    expect(r.body.profile).toMatchObject({ joined: false, displayName: 'Asha R' });
    r = await put({ shown: false, extra: 1 });
    expect(r.status).toBe(422);
    const ev = listEvents({ name: 'leaderboard_opt_in' }).filter((e) => e.customerId === h.cid);
    expect(ev.map((e) => e.props.shown).sort()).toEqual([false, true]);
    expect(JSON.stringify(ev)).not.toContain('Asha');
  });
});

// ── privacy ───────────────────────────────────────────────────────────────────
describe('what a customer sees of other households', () => {
  it('a rank, a number and a chosen name or a tower — no names, numbers, flats or ids', async () => {
    const c = makeCommunity('Privacy Towers');
    const hs = [];
    for (let i = 0; i < 5; i += 1)
      hs.push(await household(c, 'Tower B', `PV-${i}1`, `Quentin Marchbanks${i}`));
    for (const h of hs) order(h, c);
    order(hs[0], c);
    // One of them joins with a display name.
    await request(app)
      .put('/api/v1/leaderboard/me')
      .set({ Authorization: `Bearer ${hs[1].token}` })
      .send({ shown: true, displayName: 'Sunny side' });
    const me = hs[4];
    const r = await get(me);
    const cmp = await get(me, '/compare');
    const text = JSON.stringify(r.body) + JSON.stringify(cmp.body);
    for (const h of hs.slice(0, 4)) {
      expect(text).not.toContain(h.mobile);
      expect(text).not.toContain(h.flat);
      expect(text).not.toContain(h.cid);
    }
    expect(text).not.toContain('Marchbanks');
    const month = r.body.boards.orders.month;
    expect(month.rows[0]).toMatchObject({ rank: 1, score: 2, name: null, block: 'Tower B' });
    expect(month.rows.some((x) => x.name === 'Sunny side')).toBe(true);
    expect(month.rows.filter((x) => x.isMe)).toHaveLength(1);
    expect(month.me.next).toMatchObject({ action: 'ORDER' });
    // Rows carry exactly these fields and nothing more.
    for (const row of month.rows)
      expect(Object.keys(row).sort()).toEqual(['block', 'isMe', 'name', 'rank', 'score']);
    // Compare: aggregates only.
    const mine = cmp.body.communities.find((x) => x.isMine);
    expect(Object.keys(mine).sort()).toEqual(
      ['fill', 'households', 'id', 'isMine', 'name', 'orderedThisMonth', 'unlocked'].sort(),
    );
    expect(mine).toMatchObject({ households: 5, orderedThisMonth: 5, fill: 1 });
  });

  it('OMIT leaves unjoined households out of the list', async () => {
    const c = makeCommunity('Omit Villas');
    const hs = [];
    for (let i = 0; i < 5; i += 1) hs.push(await household(c, 'Tower A', `O${i}`));
    for (const h of hs) order(h, c);
    await ops.saveSettings('leaderboard', { hiddenRows: 'OMIT' });
    const rows = (await get(hs[0])).body.boards.orders.month.rows;
    expect(rows).toHaveLength(1); // only me
    expect(rows[0].isMe).toBe(true);
    await ops.saveSettings('leaderboard', { hiddenRows: 'ANONYMOUS' });
  });

  it('needs a signed-in customer', async () => {
    expect((await request(app).get('/api/v1/leaderboard')).status).toBe(401);
  });
});

// ── the admin ─────────────────────────────────────────────────────────────────
describe('admin roles', () => {
  it('only admins may change anything; delivery and purchasing roles see nothing', () => {
    for (const role of ['FULFILMENT', 'PROCUREMENT']) {
      expect(roleMayAccess(role, '/leaderboard', 'GET')).toBe(false);
      expect(roleMayAccess(role, '/leaderboard/months/x/approve', 'POST')).toBe(false);
    }
    for (const role of ['ADMIN', 'SUPER_ADMIN']) {
      expect(roleMayAccess(role, '/leaderboard/months/x/approve', 'POST')).toBe(true);
      expect(roleMayAccess(role, '/leaderboard/exclusions', 'POST')).toBe(true);
    }
  });

  it('View only reads the boards with people masked, and cannot write or see the exclusions', async () => {
    const c = makeCommunity('Viewer Court');
    const h = await household(c, 'Tower A', 'VW-77', 'Ottoline Brackenbury');
    order(h, c);
    expect(roleMayAccess('VIEWER', '/leaderboard', 'GET')).toBe(true);
    expect(roleMayAccess('VIEWER', '/leaderboard/exclusions', 'GET')).toBe(false);
    const o = await admin('GET', `/leaderboard/boards?communityId=${c.id}`);
    expect(JSON.stringify(o.body)).toContain('Ottoline');
    const v = await asViewer('GET', `/leaderboard/boards?communityId=${c.id}`);
    expect(v.status).toBe(200);
    const vt = JSON.stringify(v.body);
    expect(vt).not.toContain('Ottoline');
    expect(vt).not.toContain('VW-77');
    expect(vt).not.toContain(h.mobile);
    expect(
      (await asViewer('PUT', `/leaderboard/communities/${c.id}/override`).send({ override: 'ON' }))
        .status,
    ).toBe(403);
    expect((await asViewer('GET', '/leaderboard/exclusions')).status).toBe(403);
  });

  it('the settings document validates the threshold and switches', async () => {
    const bad = await admin('PUT', '/business/settings/leaderboard').send({ unlockAt: 0 });
    expect(bad.status).toBe(422);
    const ok = await admin('PUT', '/business/settings/leaderboard').send({
      unlockAt: 7,
      rewardEveryone: false,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.settings.unlockAt).toBe(7);
    await admin('PUT', '/business/settings/leaderboard').send({ unlockAt: 5 });
  });
});
