/** Customer-facing fixes from the 3 Dec 2026 review. */
import { describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { personName } = await import('../src/lib/validators.js');
const { restoreCartFromOrder } = await import('../src/customer-store.js');

const auth = (t) => ({ Authorization: `Bearer ${t}` });
async function login(mobile) {
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  return v.body;
}

describe('names in Telugu and Hindi', () => {
  it('are accepted whole, vowel signs included', () => {
    for (const name of ['రాము', 'లక్ష్మి', 'राम', 'सीता देवी', "D'Souza", 'Anne-Marie', 'K. Rao'])
      expect(personName.safeParse(name).success, name).toBe(true);
  });
  it('still refuse digits, symbols and emoji', () => {
    for (const name of ['Ram123', 'a@b', 'Ravi 😀', '<b>x</b>'])
      expect(personName.safeParse(name).success, name).toBe(false);
  });
});

describe('delivery windows with no hint', () => {
  it('are for the signed-in customer’s own community, not the first one', async () => {
    const { accessToken } = await login('9222000310');
    const { body: c } = await request(app).get('/api/v1/communities');
    const mine = c.communities[c.communities.length - 1];
    expect(mine.id).not.toBe(c.communities[0].id);
    await request(app)
      .post('/api/v1/addresses')
      .set(auth(accessToken))
      .send({ communityId: mine.id, block: mine.blocks[0], flat: '301', floor: '3' });
    const strip = (w) => w.map(({ date, window, isOpen }) => ({ date, window, isOpen }));
    const bare = await request(app).get('/api/v1/delivery-windows').set(auth(accessToken));
    const named = await request(app).get(`/api/v1/delivery-windows?communityId=${mine.id}`);
    expect(bare.status).toBe(200);
    expect(strip(bare.body.windows)).toEqual(strip(named.body.windows));
  });
  it('still answer for a signed-out caller', async () => {
    const r = await request(app).get('/api/v1/delivery-windows');
    expect(r.status).toBe(200);
  });
});

describe('a basket restored after a failed payment', () => {
  it('does not bring a coupon’s free gift back as a paid line', async () => {
    const { accessToken, customer } = await login('9222000311');
    const cid = customer?.id;
    expect(cid).toBeTruthy();
    const ok = restoreCartFromOrder(cid, {
      couponCode: null,
      items: [
        { productId: 'p_palak', quantity: 2 },
        { productId: 'p_palak', quantity: 1, free: true },
      ],
    });
    expect(ok).toBe(true);
    const cart = await request(app).get('/api/v1/cart').set(auth(accessToken));
    expect(cart.body.cart.items.length).toBe(1);
    expect(Number(cart.body.cart.items[0].quantity)).toBe(2);
  });
});
