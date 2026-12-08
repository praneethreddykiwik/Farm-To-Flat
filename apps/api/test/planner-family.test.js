/**
 * Meal planner "Just me" / "My family" (Rapture7 Build List row 8, 9 Dec 2026): the portion rule,
 * the choice saved per account, the family plan request, and the super-admin gate still shut for
 * everyone else. No AI service is reached: fetch is stubbed.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
for (const k of ['GEMINI_API_KEY', 'TOGETHER_API_KEY', 'AI_CUSTOM_API_KEY', 'AI_PROVIDER_ORDER'])
  process.env[k] = '';
process.env.GROQ_API_KEY = 'fake-groq-key-for-family-test';
process.env.DAILY_AI_CALL_CAP = '100000';

const calls = [];
let reply = '{"title":"T","summary":"","days":[],"cautions":[]}';
vi.stubGlobal('fetch', async (url, init) => {
  const host = new URL(String(url)).host;
  if (host !== 'api.groq.com') throw new Error(`TEST: unexpected outbound call to ${host}`);
  calls.push(JSON.parse(init.body));
  return {
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content: reply } }] }),
    text: async () => '',
  };
});

const { app } = await import('../src/index.js');
const { addStaff } = await import('../src/access-store.js');
const { getOps, saveSettings, SETTINGS_DEFAULTS } = await import('../src/ops-store.js');
const { plannerUsage } = await import('../src/lib/planner-usage.js');
const { todayISO } = await import('../src/lib/dates.js');
const ph = await import('../src/lib/planner-household.js');

let seq = 0;
async function signIn(role = null, aiAccess = false) {
  seq += 1;
  const mobile = `96${String(31000000 + seq).padStart(8, '0')}`;
  const ip = `203.0.113.${seq}`;
  if (role) addStaff({ mobile, role, name: 'Family test', aiAccess });
  await request(app).post('/api/v1/auth/otp/request').set('X-Forwarded-For', ip).send({ mobile });
  const v = await request(app)
    .post('/api/v1/auth/otp/verify')
    .set('X-Forwarded-For', ip)
    .send({ mobile, otp: '123456' });
  expect(v.status).toBe(200);
  return {
    headers: { Authorization: `Bearer ${v.body.accessToken}`, 'X-Forwarded-For': ip },
    id: v.body.customer?.id,
  };
}

describe('the portion rule (lib/planner-household.js)', () => {
  it('a child is 0.6 of an adult by default; just me is 1', () => {
    expect(ph.CHILD_PORTION_DEFAULT).toBe(0.6);
    expect(SETTINGS_DEFAULTS.planner.childPortion).toBe(0.6);
    expect(ph.portionFactor({ mode: 'personal', adults: 4, children: 2 })).toBe(1);
    expect(ph.portionFactor({ mode: 'family', adults: 2, children: 2 })).toBe(3.2);
    expect(ph.portionFactor({ mode: 'family', adults: 4, children: 0 })).toBe(4);
    expect(ph.portionFactor({ mode: 'family', adults: 1, children: 3 }, 0.5)).toBe(2.5);
  });

  it('cleans what it is given: whole numbers, at least one adult, within limits', () => {
    expect(ph.cleanPlannerHousehold(null)).toEqual({ mode: 'personal' });
    expect(ph.cleanPlannerHousehold({ mode: 'weird' })).toEqual({ mode: 'personal' });
    expect(ph.cleanPlannerHousehold({ mode: 'family', adults: 0, children: -3 })).toEqual({
      mode: 'family',
      adults: 1,
      children: 0,
    });
    expect(ph.cleanPlannerHousehold({ mode: 'family', adults: 99, children: 2.6 })).toEqual({
      mode: 'family',
      adults: 12,
      children: 3,
    });
    // The admin's child share is held to 0.3–1.
    expect(ph.childPortionOf(5)).toBe(1);
    expect(ph.childPortionOf(0)).toBe(0.3);
    expect(ph.childPortionOf('x')).toBe(0.6);
  });

  it('the prompt clause keeps grams per adult portion and never appears for just me', () => {
    expect(ph.familyClause({ mode: 'personal' })).toBe('');
    const c = ph.familyClause({ mode: 'family', adults: 2, children: 2 }, 0.6);
    expect(c).toMatch(/2 adults and 2 children/);
    expect(c).toMatch(/0\.6 of an adult portion/);
    expect(c).toMatch(/ONE adult portion/);
    expect(ph.familyClause({ mode: 'family', adults: 1, children: 0 })).not.toMatch(/child/);
  });
});

describe('the choice saved per account (GET/PUT /meals/household)', () => {
  let me;
  beforeAll(async () => {
    me = await signIn('SUPER_ADMIN', true);
  });

  it('starts empty, saves family with counts, keeps the counts when switching to just me', async () => {
    const first = await request(app).get('/api/v1/meals/household').set(me.headers);
    expect(first.status).toBe(200);
    expect(first.body.household).toBeNull();

    const fam = await request(app)
      .put('/api/v1/meals/household')
      .set(me.headers)
      .send({ mode: 'family', adults: 2, children: 2 });
    expect(fam.status).toBe(200);
    expect(fam.body.household).toMatchObject({
      mode: 'family',
      adults: 2,
      children: 2,
      childPortion: 0.6,
      portionFactor: 3.2,
    });
    // Numbers only: nothing else about the people is stored.
    const rec = getOps('plannerHousehold', me.id);
    expect(Object.keys(rec).sort()).toEqual(
      ['adults', 'children', 'customerId', 'id', 'mode', 'updatedAt'].sort(),
    );

    const solo = await request(app)
      .put('/api/v1/meals/household')
      .set(me.headers)
      .send({ mode: 'personal' });
    expect(solo.body.household).toMatchObject({
      mode: 'personal',
      adults: 2,
      children: 2,
      portionFactor: 1,
    });
    const again = await request(app).get('/api/v1/meals/household').set(me.headers);
    expect(again.body.household.mode).toBe('personal');
  });

  it('refuses bad counts, extra fields and family without adults', async () => {
    for (const body of [
      { mode: 'family', adults: 0, children: 1 },
      { mode: 'family', adults: 2, children: 13 },
      { mode: 'family', adults: 2.5 },
      { mode: 'family' },
      { mode: 'family', adults: 2, names: ['Asha'] },
      { mode: 'group', adults: 2 },
    ]) {
      const r = await request(app).put('/api/v1/meals/household').set(me.headers).send(body);
      expect(r.status).toBe(422);
    }
  });
});

describe('the super-admin gate still refuses everyone else', () => {
  it('a customer and an admin without AI get 403 on the household and on a family plan', async () => {
    for (const who of [await signIn(), await signIn('ADMIN', false), await signIn('VIEWER')]) {
      const get = await request(app).get('/api/v1/meals/household').set(who.headers);
      expect(get.status).toBe(403);
      const put = await request(app)
        .put('/api/v1/meals/household')
        .set(who.headers)
        .send({ mode: 'family', adults: 2, children: 1 });
      expect(put.status).toBe(403);
      const plan = await request(app)
        .post('/api/v1/ai/plan')
        .set(who.headers)
        .send({ horizon: 'day', household: { mode: 'family', adults: 2, children: 1 } });
      expect(plan.status).toBe(403);
    }
    expect(calls).toHaveLength(0);
  });
});

describe('a family plan (/ai/plan)', () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it('carries the head count to the model and returns the portion factor; calories stay per adult', async () => {
    const me = await signIn('SUPER_ADMIN', true);
    const r = await request(app)
      .post('/api/v1/ai/plan')
      .set(me.headers)
      .send({ horizon: 'day', household: { mode: 'family', adults: 2, children: 2 } });
    expect(r.status).toBe(200);
    expect(r.body.household).toMatchObject({
      mode: 'family',
      adults: 2,
      children: 2,
      portionFactor: 3.2,
    });
    const sys = calls[0].messages.find((m) => m.role === 'system').content;
    expect(sys).toMatch(/2 adults and 2 children/);
    expect(sys).toMatch(/ONE adult portion/);
    const user = JSON.parse(calls[0].messages.find((m) => m.role === 'user').content);
    expect(user.household).toEqual({ adults: 2, children: 2 });
  });

  it('just me sends no household; with nothing in the request the saved choice is used', async () => {
    const me = await signIn('SUPER_ADMIN', true);
    const solo = await request(app)
      .post('/api/v1/ai/plan')
      .set(me.headers)
      .send({ horizon: 'day', household: { mode: 'personal' } });
    expect(solo.body.household).toMatchObject({ mode: 'personal', portionFactor: 1 });
    expect(calls[0].messages.find((m) => m.role === 'system').content).not.toMatch(/household/);

    await request(app)
      .put('/api/v1/meals/household')
      .set(me.headers)
      .send({ mode: 'family', adults: 3, children: 1 });
    calls.length = 0;
    const saved = await request(app)
      .post('/api/v1/ai/plan')
      .set(me.headers)
      .send({ horizon: 'day' });
    expect(saved.body.household).toMatchObject({ mode: 'family', adults: 3, portionFactor: 3.6 });
  });

  it('the admin setting changes the child share', async () => {
    await saveSettings('planner', { childPortion: 0.5 });
    try {
      const me = await signIn('SUPER_ADMIN', true);
      const r = await request(app)
        .post('/api/v1/ai/plan')
        .set(me.headers)
        .send({ horizon: 'day', household: { mode: 'family', adults: 2, children: 2 } });
      expect(r.body.household).toMatchObject({ childPortion: 0.5, portionFactor: 3 });
    } finally {
      await saveSettings('planner', { childPortion: 0.6 });
    }
  });

  it('refuses names or ages slipped into the household', async () => {
    const me = await signIn('SUPER_ADMIN', true);
    const r = await request(app)
      .post('/api/v1/ai/plan')
      .set(me.headers)
      .send({ horizon: 'day', household: { mode: 'family', adults: 2, ages: [40, 8] } });
    expect(r.status).toBe(422);
    expect(calls).toHaveLength(0);
  });
});

describe('plan events carry the mode', () => {
  it('plan_generated with mode is counted as personal or family, with no personal data', async () => {
    const me = await signIn('SUPER_ADMIN', true);
    for (const mode of ['family', 'family', 'personal']) {
      const r = await request(app)
        .post('/api/v1/events')
        .set(me.headers)
        .send({ name: 'plan_generated', props: { horizon: 'day', mode } });
      expect(r.status).toBe(202);
    }
    const u = plannerUsage({ from: todayISO(), to: todayISO() });
    expect(u.modes.family).toBeGreaterThanOrEqual(2);
    expect(u.modes.personal).toBeGreaterThanOrEqual(1);
  });
});
