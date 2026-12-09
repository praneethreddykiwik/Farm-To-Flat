/**
 * "Where do you buy vegetables today?" → "Somewhere else" (10 Dec 2026, owner): the customer can
 * type where, the admin website lists every answer with that text, and the text is erased with
 * the account while the answer stays as an anonymous count.
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { getOps } = await import('../src/ops-store.js');
const { cleanOtherText, forgetCurrentSourceText, OTHER_TEXT_MAX } = await import(
  '../src/lib/current-source.js'
);

const auth = (t) => ({ Authorization: `Bearer ${t}` });
const A = '/api/v1/admin';
let seq = 0;

async function shopper() {
  const mobile = `93591${String(++seq).padStart(5, '0')}`;
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  const token = v.body.accessToken;
  const me = await request(app).get('/api/v1/me').set(auth(token));
  const { body: c } = await request(app).get('/api/v1/communities');
  const com = c.communities[0];
  await request(app)
    .post('/api/v1/addresses')
    .set(auth(token))
    .send({ communityId: com.id, block: com.blocks[0], flat: `${500 + seq}`, floor: '5' });
  return { token, id: me.body.customer.id, community: com.name };
}
const answer = (s, body) =>
  request(app).post('/api/v1/me/current-source').set(auth(s.token)).send(body);

describe('typed "Somewhere else" answer', () => {
  it('is saved with OTHER and listed for the admin with the community, no name or number', async () => {
    const s = await shopper();
    const r = await answer(s, { answer: 'OTHER', otherText: '  Rythu   bazaar on Sunday ' });
    expect(r.status).toBe(200);
    expect(getOps('currentSource', s.id).otherText).toBe('Rythu bazaar on Sunday');
    const a = await request(app).get(`${A}/business/current-source/answers`);
    expect(a.status).toBe(200);
    const row = a.body.recent.find((x) => x.otherText === 'Rythu bazaar on Sunday');
    expect(row).toMatchObject({ answer: 'OTHER', label: 'Somewhere else', community: s.community });
    expect(Object.keys(row).sort()).toEqual(['answer', 'at', 'community', 'label', 'otherText']);
    expect(a.body.counts.find((c) => c.key === 'Somewhere else').n).toBeGreaterThan(0);
  });

  it('is dropped for any answer other than OTHER', async () => {
    const s = await shopper();
    await answer(s, { answer: 'SUPERMARKET', otherText: 'should not be kept' });
    expect(getOps('currentSource', s.id)).toMatchObject({ answer: 'SUPERMARKET', otherText: null });
  });

  it('is cleaned: markup and control characters out, cut to the limit, empty becomes null', () => {
    expect(cleanOtherText('<script>x</script>\nshop')).toBe('script x /script shop');
    expect(cleanOtherText('a'.repeat(400))).toHaveLength(OTHER_TEXT_MAX);
    expect(cleanOtherText('   ')).toBeNull();
    expect(cleanOtherText(42)).toBeNull();
  });

  it('refuses text longer than the request limit and unknown fields', async () => {
    const s = await shopper();
    expect((await answer(s, { answer: 'OTHER', otherText: 'x'.repeat(501) })).status).toBe(422);
    expect((await answer(s, { answer: 'OTHER', note: 'x' })).status).toBe(422);
  });

  it('works without text, as before', async () => {
    const s = await shopper();
    expect((await answer(s, { answer: 'OTHER' })).status).toBe(200);
    expect(getOps('currentSource', s.id)).toMatchObject({ answer: 'OTHER', otherText: null });
  });

  it('erasing the account removes the words but keeps the count', async () => {
    const s = await shopper();
    await answer(s, { answer: 'OTHER', otherText: 'My cousin’s farm' });
    await forgetCurrentSourceText(s.id);
    expect(getOps('currentSource', s.id)).toMatchObject({ answer: 'OTHER', otherText: null });
  });
});
