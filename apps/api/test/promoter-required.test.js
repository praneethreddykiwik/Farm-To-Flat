/**
 * A promoter needs a stall, a mobile number and a community (owner, 8 Dec 2026). They used to be
 * optional, so a QR card could be printed for someone nobody could place or ring.
 *
 * The server is the gate: the form checks too, but a request sent past the form must be refused
 * here, in words the owner can read — never "Invalid request".
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { savePromoter } = await import('../src/lib/growth.js');
const { promoterGap } = await import('../src/routes/admin/business.js');

const A = '/api/v1/admin';
const full = (over = {}) => ({
  code: 'REQ01',
  name: 'Lakshmi Narasimha',
  stall: 'Clubhouse gate, Sunday',
  mobile: '9876501234',
  communityId: 'com_avatar',
  ...over,
});
const add = (body) => request(app).post(`${A}/growth/promoters`).send(body);
const edit = (code, body) => request(app).patch(`${A}/growth/promoters/${code}`).send(body);
const without = (key, code) => {
  const b = full({ code });
  delete b[key];
  return b;
};

describe('adding a promoter', () => {
  it.each([
    ['stall', 'Enter the stall'],
    ['mobile', 'mobile number'],
    ['communityId', 'Choose the community'],
  ])('is refused without %s, and says which box', async (key, words) => {
    for (const body of [
      without(key, 'REQA1'),
      full({ code: 'REQA2', [key]: '' }),
      full({ code: 'REQA3', [key]: null }),
      ...(key === 'stall' ? [full({ code: 'REQA4', stall: '   ' })] : []),
    ]) {
      const r = await add(body);
      expect(r.status).toBe(422);
      expect(r.body.error.message).toContain(words);
      expect(r.body.error.message).not.toMatch(/invalid request|undefined|null/i);
    }
    const list = (await request(app).get(`${A}/growth/promoters`)).body.promoters;
    expect(list.some((p) => /^REQA/.test(p.code))).toBe(false);
  });

  it('is refused for a mobile that is not a 10-digit Indian number', async () => {
    for (const mobile of ['12345', '5876501234', '98765012345', 'abcdefghij'])
      expect((await add(full({ code: 'REQB1', mobile }))).status).toBe(422);
  });

  it('is refused for a community that does not exist', async () => {
    const r = await add(full({ code: 'REQC1', communityId: 'com_nowhere' }));
    expect(r.status).toBe(422);
    expect(r.body.error.message).toBe('That community does not exist.');
  });

  it('is accepted with all three, and they are saved as typed', async () => {
    const r = await add(full());
    expect(r.status).toBe(201);
    const p = (await request(app).get(`${A}/growth/promoters`)).body.promoters.find(
      (x) => x.code === 'REQ01',
    );
    expect(p.stall).toBe('Clubhouse gate, Sunday');
    expect(p.mobile).toBe('9876501234');
    expect(p.communityId).toBe('com_avatar');
    expect(p.communityName).toBeTruthy();
  });
});

describe('editing a promoter', () => {
  it('cannot blank the stall, the mobile or the community', async () => {
    await add(full({ code: 'REQD1' }));
    for (const body of [
      { stall: '' },
      { stall: null },
      { mobile: '' },
      { mobile: null },
      { communityId: '' },
      { communityId: null },
    ]) {
      const r = await edit('REQD1', body);
      expect(r.status).toBe(422);
      expect(r.body.error.message).not.toMatch(/invalid request/i);
    }
    const p = (await request(app).get(`${A}/growth/promoters`)).body.promoters.find(
      (x) => x.code === 'REQD1',
    );
    expect(p.stall).toBe('Clubhouse gate, Sunday');
    expect(p.mobile).toBe('9876501234');
    expect(p.communityId).toBe('com_avatar');
  });

  it('can still change each of them to another real value', async () => {
    await add(full({ code: 'REQE1' }));
    const r = await edit('REQE1', {
      stall: 'Tower 4 lobby',
      mobile: '9123456780',
      communityId: 'com_highfields',
    });
    expect(r.status).toBe(200);
    expect(r.body.promoter.stall).toBe('Tower 4 lobby');
    expect(r.body.promoter.mobile).toBe('9123456780');
    expect(r.body.promoter.communityId).toBe('com_highfields');
  });

  it('a promoter added before the rule can still be switched off and on', async () => {
    // As the records made before 8 Dec look: a name and nothing else.
    await savePromoter('REQOLD', { name: 'Added earlier' });
    const off = await edit('REQOLD', { active: false });
    expect(off.status).toBe(200);
    expect(off.body.promoter.active).toBe(false);
    const on = await edit('REQOLD', { active: true });
    expect(on.status).toBe(200);
    expect(on.body.promoter.active).toBe(true);
    // …and its name can be corrected without being forced to fill the rest from the list page.
    expect((await edit('REQOLD', { name: 'Added earlier, renamed' })).status).toBe(200);
  });
});

describe('promoterGap', () => {
  it('checks every box for a new promoter and only the sent ones for an edit', () => {
    expect(promoterGap({ name: 'X' }, { all: true })).toMatch(/stall/);
    expect(promoterGap({ name: 'X' })).toBeNull();
    expect(
      promoterGap({ stall: 'A', mobile: '9876501234', communityId: 'c' }, { all: true }),
    ).toBeNull();
    expect(promoterGap({ communityId: '' })).toMatch(/community/);
  });
});
