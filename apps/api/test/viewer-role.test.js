/**
 * The View only role (App Build List item 7): Rapture7 reads orders, households and reports, and
 * can neither change anything nor learn who the customers are.
 *
 * Tested by class, not by spot:
 *   - every admin route in the codebase is read from the route files, so a route added later is
 *     covered without editing this test;
 *   - every write (POST/PUT/PATCH/DELETE) is refused, by the pure rule AND over HTTP;
 *   - every read the role is allowed is actually called, with a seeded household whose name,
 *     number, email, flat and driver note are unmistakable, and none of them may appear anywhere in
 *     what comes back — while an owner reading the same route still sees them (so the test cannot
 *     pass by reading empty answers).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.ADMIN_TOKEN = process.env.ADMIN_TOKEN || 'test-admin-token';
process.env.ADMIN_GOOGLE_EMAILS = 'owner@fooducia.test:SUPER_ADMIN,agency@rapture7.test:VIEWER';
const TOKEN = process.env.ADMIN_TOKEN;

const { app } = await import('../src/index.js');
const store = await import('../src/store.js');
const { roleMayAccess, viewerMayAccess } = await import('../src/routes/admin/auth.js');
const { issueAdminSession } = await import('../src/lib/admin-session.js');
const { roleForEmail } = await import('../src/lib/admin-directory.js');
const { maskForViewer, scrubText } = await import('../src/lib/viewer-mask.js');
const { resolveAccess } = await import('../src/lib/roles.js');

// ── every admin route, read from the source ─────────────────────────────────────────────────────
const ROUTE_DIR = join(import.meta.dirname, '../src/routes/admin');
const ROUTES = readdirSync(ROUTE_DIR)
  .filter((f) => f.endsWith('.js') && f !== 'auth-public.js')
  .flatMap((f) =>
    [
      ...readFileSync(join(ROUTE_DIR, f), 'utf8').matchAll(
        /[A-Za-z]+Router\.(get|post|put|patch|delete)\(\s*['`]([^'`]+)/g,
      ),
    ].map((m) => ({ method: m[1].toUpperCase(), path: m[2], file: f })),
  );

// The seeded household. Distinctive enough that a match anywhere can only be a leak.
const WHO = {
  name: 'Zephyrine Quillfeather',
  first: 'Zephyrine',
  last: 'Quillfeather',
  mobile: '9123498765',
  email: 'zephyrine.q@example.org',
  flat: 'ZQ-4417',
  note: 'Leave with Quillfeather guard',
};
const SECRETS = [
  WHO.first,
  WHO.last,
  WHO.mobile,
  WHO.email,
  WHO.flat,
  'Quillfeather guard',
  '•' + WHO.mobile.slice(-4),
];

const viewer = issueAdminSession({ email: 'agency@rapture7.test', role: 'VIEWER' }).token;
const owner = (method, path) =>
  request(app)[method.toLowerCase()](`/api/v1/admin${path}`).set('x-admin-token', TOKEN);
const asViewer = (method, path) =>
  request(app)[method.toLowerCase()](`/api/v1/admin${path}`).set('x-admin-session', viewer);

let ids = {};
let seeded = {};
let demandKey = 'x';
beforeAll(async () => {
  const [community] = store.listCommunities();
  const product = store.listProducts()[0];
  // A signed-in account with the name and email on it, so /customers has a real person to show.
  await request(app).post('/api/v1/auth/otp/request').send({ mobile: WHO.mobile });
  const v = await request(app)
    .post('/api/v1/auth/otp/verify')
    .send({ mobile: WHO.mobile, otp: '123456' });
  const auth = { Authorization: `Bearer ${v.body.accessToken}` };
  await request(app).patch('/api/v1/me').set(auth).send({ name: WHO.name, email: WHO.email });
  const me = await request(app).get('/api/v1/me').set(auth);
  const today = new Date().toISOString().slice(0, 10);
  const made = store.createOrder({
    communityId: community.id,
    block: community.blocks?.[0],
    flat: WHO.flat,
    lines: [[product.id, 2]],
    customerId: me.body.customer?.id || null,
    customerName: WHO.name,
    mobile: WHO.mobile,
    deliveryNote: WHO.note,
    status: 'DELIVERED',
    deliveryDate: today,
    window: 'MORNING',
  });
  const order = made.order || made;
  // The same person shows up on other screens too: a complaint in their own words, and a waitlist
  // request for a place we do not deliver yet. Both must reach the owner (asserted below) and
  // neither may reach the agency.
  const issue = await request(app)
    .post(`/api/v1/orders/${order.id}/issue`)
    .set(auth)
    .send({ reason: 'QUALITY', note: `Wilted greens, call ${WHO.first} on ${WHO.mobile}` });
  const sub = await request(app)
    .post('/api/v1/demand/subscriptions')
    .set(auth)
    .send({ communityName: 'Lakeview Towers', locality: 'Gachibowli', pincode: '500032' });
  seeded = { issue: issue.status, waitlist: sub.status };
  const list = await owner('GET', '/customers');
  const key = (list.body.customers || list.body.items || []).find((c) =>
    JSON.stringify(c).includes(WHO.first),
  )?.key;
  ids = {
    id: order.id,
    key: key || me.body.customer?.id,
    communityId: community.id,
    productId: product.id,
    name: 'cutoffReminders',
    date: today,
    orderId: order.id,
    code: 'NONE',
    email: 'nobody%40example.org',
    issueId: 'x',
  };
  const areas = await owner('GET', '/demand');
  const area = JSON.stringify(areas.body).match(/"key":"([^"]+)"/);
  demandKey = area ? area[1] : 'x';
});

// /demand/:key is a waitlist area, not a customer: give it the seeded area so its people are read.
const fill = (path) =>
  path.replace(/:([A-Za-z]+)/g, (_, k) =>
    encodeURIComponent((k === 'key' && path.startsWith('/demand') ? demandKey : ids[k]) ?? 'x'),
  );

describe('View only: the rule', () => {
  it('finds the admin routes to check (sanity)', () => {
    expect(ROUTES.length).toBeGreaterThan(100);
    expect(ROUTES.filter((r) => r.method !== 'GET').length).toBeGreaterThan(50);
  });

  it('refuses every write route', () => {
    const allowed = ROUTES.filter(
      (r) => r.method !== 'GET' && roleMayAccess('VIEWER', r.path, r.method),
    );
    expect(allowed).toEqual([]);
  });

  it('refuses the owner-only and personal reads', () => {
    for (const p of [
      '/access',
      '/admin-emails',
      '/audit',
      '/wallet-audit',
      '/otp-status',
      '/sentry-test',
      '/payment-settings',
      '/payments-status',
      '/payment-exceptions',
      '/alerts',
      '/tickets',
      '/support',
      '/deletions',
      '/customer-lookup',
      '/customers/abc/account',
      '/orders/export.csv',
      '/orders/export.xlsx',
      '/orders/notes',
      '/Orders/Export.CSV/', // case and slash tricks reach the same handler
    ])
      expect([p, roleMayAccess('VIEWER', p, 'GET')]).toEqual([p, false]);
  });

  it('allows the reports, orders and households it is for', () => {
    for (const p of [
      '/metrics',
      '/orders',
      '/orders/ord_1',
      '/customers',
      '/customers/g_abc',
      '/report/weekly',
      '/report/weekly.xlsx',
      '/insights',
      '/growth/counter-sessions',
      '/finance',
      '/charges',
      '/communities',
    ])
      expect([p, roleMayAccess('VIEWER', p, 'GET')]).toEqual([p, true]);
    expect(viewerMayAccess('/orders', 'HEAD')).toBe(true);
  });

  it('is never a phone role: the staff app and the Access page refuse it', async () => {
    expect(resolveAccess('VIEWER').isStaff).toBe(false);
    const r = await owner('POST', '/access').send({ mobile: '9123400001', role: 'VIEWER' });
    expect(r.status).toBe(422);
  });
});

describe('View only: over HTTP', () => {
  it('signs in with Google as View only', () => {
    expect(roleForEmail('agency@rapture7.test')).toBe('VIEWER');
  });

  it('gets 403 on every write, and the write does not happen', async () => {
    const before = JSON.stringify(store.listCoupons?.() ?? store.listCommunities());
    for (const r of ROUTES.filter((x) => x.method !== 'GET')) {
      const res = await asViewer(r.method, fill(r.path)).send({});
      expect([`${r.method} ${r.path}`, res.status]).toEqual([`${r.method} ${r.path}`, 403]);
    }
    expect(JSON.stringify(store.listCoupons?.() ?? store.listCommunities())).toBe(before);
  });

  it('every read it may open shows no name, number, email, flat or note', async () => {
    const reads = ROUTES.filter(
      (r) => r.method === 'GET' && roleMayAccess('VIEWER', r.path, 'GET'),
    );
    expect(reads.length).toBeGreaterThan(30);
    const leaks = [];
    let opened = 0;
    for (const r of reads) {
      const path = fill(r.path);
      const res = await asViewer('GET', path);
      expect([`GET ${r.path}`, res.status === 403]).toEqual([`GET ${r.path}`, false]);
      if (res.status === 200) opened += 1;
      const text = res.text ?? (res.body ? JSON.stringify(res.body) : '');
      for (const s of SECRETS) if (text.includes(s)) leaks.push(`${r.path} shows "${s}"`);
    }
    expect(leaks).toEqual([]);
    expect(opened).toBeGreaterThan(25);
  });

  it('the owner reading the same order still sees the household (the test is not reading empties)', async () => {
    const o = await owner('GET', `/orders/${ids.id}`);
    expect(o.status).toBe(200);
    expect(JSON.stringify(o.body)).toContain(WHO.first);
    const v = await asViewer('GET', `/orders/${ids.id}`);
    expect(v.status).toBe(200);
    expect(JSON.stringify(v.body)).not.toContain(WHO.first);
    // …but the order itself is still there to read: its id, community and money.
    expect(JSON.stringify(v.body)).toContain(ids.id);
  });

  it('the complaint and the waitlist request reached the owner, and not the agency', async () => {
    expect(seeded).toEqual({ issue: 201, waitlist: 201 });
    for (const path of ['/issues', `/demand/${demandKey}`]) {
      const o = await owner('GET', path);
      expect([path, JSON.stringify(o.body).includes(WHO.first)]).toEqual([path, true]);
      const v = await asViewer('GET', path);
      expect(v.status).toBe(200);
      for (const s of SECRETS) expect([path, s, v.text.includes(s)]).toEqual([path, s, false]);
    }
  });

  it('the weekly report download opens (it is already free of personal details)', async () => {
    const r = await asViewer('GET', '/report/weekly.xlsx');
    expect(r.status).toBe(200);
  });
});

describe('who can access admin: adding a View only address', () => {
  it('adds, lists and removes an address as View only', async () => {
    const add = await owner('POST', '/admin-emails').send({
      email: 'Anil@Rapture7.test',
      role: 'VIEWER',
    });
    expect(add.status).toBe(200);
    expect(add.body.managed).toContainEqual({ email: 'anil@rapture7.test', role: 'VIEWER' });
    expect(roleForEmail('anil@rapture7.test')).toBe('VIEWER');
    // An address without a role is still an admin, as before.
    await owner('POST', '/admin-emails').send({ email: 'ops@fooducia.test' });
    expect(roleForEmail('ops@fooducia.test')).toBe('ADMIN');
    await owner('DELETE', '/admin-emails/anil%40rapture7.test');
    await owner('DELETE', '/admin-emails/ops%40fooducia.test');
    expect(roleForEmail('anil@rapture7.test')).toBe(null);
  });

  it('refuses a role it does not offer', async () => {
    const r = await owner('POST', '/admin-emails').send({
      email: 'x@rapture7.test',
      role: 'SUPER_ADMIN',
    });
    expect(r.status).toBe(422);
  });
});

describe('the mask itself', () => {
  it('keeps ids, codes, settings and numbers that are not phones', () => {
    const out = maskForViewer({
      id: 'ord_9876543210',
      key: 'g_98765432101234abcdef',
      couponCode: 'WELCOME5',
      deliveryOtp: { enabled: true },
      note: false,
      totalPaise: 9876543210,
      community: 'Honer Aquantis',
      block: 'Tower 3',
    });
    expect(out).toEqual({
      id: 'ord_9876543210',
      key: 'g_98765432101234abcdef',
      couponCode: 'WELCOME5',
      deliveryOtp: { enabled: true },
      note: false,
      totalPaise: 9876543210,
      community: 'Honer Aquantis',
      block: 'Tower 3',
    });
  });

  it('hides a person and anything that looks like a phone or email, at any depth', () => {
    const out = maskForViewer({
      rows: [{ name: 'Asha Rao', mobile: '9876543210', flat: '1204', label: 'x' }],
      text: 'Call +91 98765 43210 or asha@example.com',
      address: { flat: 'B-402', line1: 'Road 3', tower: 'T2' },
    });
    expect(out.rows[0]).toEqual({ name: 'A•••', mobile: '•••', flat: '•••', label: 'X•••' });
    expect(out.text).toBe('Call ••• or •••');
    expect(out.address).toEqual({ flat: '•••', line1: '•••', tower: 'T2' });
    expect(scrubText('order FD-1001 for 3 kg')).toBe('order FD-1001 for 3 kg');
  });

  it('does not change the object it was given', () => {
    const live = { name: 'Asha', mobile: '9876543210' };
    maskForViewer(live);
    expect(live).toEqual({ name: 'Asha', mobile: '9876543210' });
  });
});
