/**
 * Made-up data for the admin page sweep.
 *
 * Everything here goes in through the API's own routes — the same ones the app and the panel use —
 * against an API that is running IN MEMORY (no DATABASE_URL). Nothing is written to a database and
 * nothing here can reach a live system: the caller passes a base URL, and `assertLocal` below
 * refuses anything that is not this machine.
 *
 * The point of the data is to look like a real, slightly messy day: long names, paise amounts, an
 * order in every state, a refund, cash on delivery, a coupon nobody labelled, a complaint, a wallet
 * with several movements, an account waiting to be deleted. Empty pages hide the mistakes the sweep
 * is looking for.
 *
 * No real people: the names are invented and the mobile numbers are a made-up run (90000 001xx).
 */

type Json = Record<string, any>;

export type SeedSummary = {
  customers: number;
  orders: Record<string, number>;
  extras: string[];
};

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** This script creates accounts and orders. It must never be pointed at a real API. */
function assertLocal(apiOrigin: string) {
  const host = new URL(apiOrigin).hostname;
  if (!LOCAL_HOSTS.has(host))
    throw new Error(
      `[admin sweep] refusing to seed ${apiOrigin}: test data is only ever written to an in-memory API on this machine.`,
    );
}

// The app allows a name of up to 40 characters; these sit at or just under that.
const LONG_NAMES = [
  'Venkata Subrahmanya Lakshmi Narasimharao',
  'Anantha Padmanabha Iyer-Ramachandran',
  'Meenakshi Sundareswari Thirunavukkarasu',
  'Bhagyalakshmi Annapurna Devi Kothapalli',
  'Mohammed Abdul Rahman Shaik Moinuddin',
  'Tejaswini Saraswathi Vemuri',
  'Raghavendra Prasad Kulkarni-Deshpande',
];

/**
 * Words the seed puts in, which the sweep then expects to find on the page that should show them.
 * A sweep that reads empty pages finds no junk and proves nothing; this is what stops that.
 */
export const SEEDED = {
  customer: LONG_NAMES[0],
  walletOwner: LONG_NAMES[3],
  leaving: 'Padmavathi Seetharamanjaneyulu Garimella',
  coupon: 'SWEEP-NOLABEL',
  promoter: 'Kameswari Venkata Naga Durga Prasad',
  vendor: 'Sri Venkateswara Fuel Station, Nallagandla',
  waitlist: 'Sweep Test Residency Phase Two',
  link: 'Lift poster, Tower C',
  area: 'Kollur',
  review: 'The spinach had wilted',
  complaint: 'We ordered coriander and got mint instead',
  ticket: 'I was charged twice',
  sessionNote: 'Stall beside the lift lobby',
};

const LONG_NOTE =
  'Diesel for the second van on the Nallagandla and Tellapur runs, plus the toll both ways and a ' +
  'puncture repair near the hub; receipt handed to accounts on Friday evening.';

export async function seedAdminData(apiOrigin: string, adminToken: string): Promise<SeedSummary> {
  assertLocal(apiOrigin);
  const base = `${apiOrigin}/api/v1`;

  async function call(method: string, path: string, body?: Json, headers: Json = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: res.status, ok: res.ok, data };
  }
  /** A call that has to work: a seed that half-ran would make the sweep pass on empty pages. */
  async function must(method: string, path: string, body?: Json, headers: Json = {}) {
    const r = await call(method, path, body, headers);
    if (!r.ok)
      throw new Error(
        `[admin sweep] seed step failed: ${method} ${path} → ${r.status} ${JSON.stringify(r.data)}`,
      );
    return r.data;
  }
  const admin = { 'x-admin-token': adminToken };
  const adminGet = (p: string) => must('GET', `/admin${p}`, undefined, admin);
  const adminDo = (m: string, p: string, b?: Json) => must(m, `/admin${p}`, b, admin);

  // The API must be the in-memory one. /health says where its data lives.
  const health = await fetch(`${apiOrigin}/health`).then((r) => r.json());
  if (health.data !== 'in-memory')
    throw new Error(
      `[admin sweep] refusing to seed: the API at ${apiOrigin} reports data "${health.data}", not "in-memory".`,
    );

  const { communities } = await must('GET', '/communities');
  const { products } = await adminGet('/products');
  const available = products.filter(
    (p: Json) => p.isActive !== false && (p.availability || 'AVAILABLE') === 'AVAILABLE',
  );

  // Cash on delivery is off until an operator turns it on; one of the orders below is a cash order.
  await adminDo('PATCH', '/payment-settings', {
    codEnabled: true,
    codMaxOrderPaise: 500000,
    deliveryOtpEnabled: true,
  });

  // ── customers ────────────────────────────────────────────────────────────────────────────────
  let n = 0;
  async function customer(name: string, communityIdx = 0) {
    n += 1;
    const mobile = `90000001${String(n).padStart(2, '0')}`;
    await must('POST', '/auth/otp/request', { mobile });
    // The fixed development code: the in-memory API hands it out to every number outside production.
    const v = await must('POST', '/auth/otp/verify', { mobile, otp: '123456' });
    const auth = { Authorization: `Bearer ${v.accessToken}` };
    await must('PATCH', '/me', { name }, auth);
    const com = communities[communityIdx % communities.length];
    const a = await must(
      'POST',
      '/addresses',
      {
        communityId: com.id,
        block: com.blocks[n % com.blocks.length],
        flat: `${10 + n}0${(n % 8) + 1}`,
        floor: String(10 + n),
        landmark: 'Opposite the children’s play area, second gate',
      },
      auth,
    );
    const me = await must('GET', '/me', undefined, auth);
    return {
      id: (me.customer || me).id as string,
      name,
      mobile,
      auth,
      addressId: a.address.id as string,
    };
  }
  type Customer = Awaited<ReturnType<typeof customer>>;

  /** Fill a basket past the order minimum, starting at a different shelf for each basket. */
  let basketNo = 0;
  async function fillBasket(c: Customer) {
    basketNo += 1;
    const start = (basketNo * 5) % available.length;
    for (let i = 0; i < available.length; i += 1) {
      const p = available[(start + i) % available.length];
      const put = await call(
        'PUT',
        '/cart/items',
        { productId: p.id, quantity: Number(p.increment) * 3 },
        c.auth,
      );
      if (!put.ok) continue; // sold out for the day, or capped: try the next shelf
      const { cart } = await must('GET', '/cart', undefined, c.auth);
      if (cart.meetsMinimum && cart.items.length >= 4) return;
    }
    throw new Error('[admin sweep] could not build a basket above the order minimum');
  }

  async function place(c: Customer, extra: Json = {}) {
    await fillBasket(c);
    const { windows } = await must(
      'GET',
      `/delivery-windows?addressId=${c.addressId}`,
      undefined,
      c.auth,
    );
    const win = windows.find((w: Json) => w.isOpen);
    if (!win) throw new Error('[admin sweep] no open delivery window to order into');
    return must(
      'POST',
      '/orders',
      { addressId: c.addressId, deliveryDate: win.date, window: win.window, ...extra },
      c.auth,
    );
  }
  /** Pay for an order. With no payment gateway configured the API settles it on our say-so. */
  const pay = (c: Customer, placed: Json) =>
    placed.paymentIntent
      ? must('POST', '/payments/verify', { paymentId: placed.paymentIntent.paymentId }, c.auth)
      : null;
  const setStatus = (id: string, status: string) =>
    adminDo('PATCH', `/orders/${id}/status`, { status });
  /** Hand an order over at the door: the customer's code, and the cash if it is a cash order. */
  async function deliver(c: Customer, id: string) {
    await setStatus(id, 'PACKING');
    await setStatus(id, 'OUT_FOR_DELIVERY');
    const { order } = await must('GET', `/orders/${id}`, undefined, c.auth);
    await adminDo('POST', `/orders/${id}/deliver`, {
      ...(order.deliveryOtp ? { otp: String(order.deliveryOtp) } : {}),
      ...(order.paymentMethod === 'COD' ? { collectedPaise: Number(order.totalPaise) } : {}),
    });
  }

  const people: Customer[] = [];
  for (let i = 0; i < LONG_NAMES.length; i += 1) people.push(await customer(LONG_NAMES[i], i));
  const [asha, bala, chitra, divya, eshan, farid, gita] = people;
  // Never orders anything: this is the account that asks to be deleted further down.
  const leavingSoon = await customer(SEEDED.leaving, 1);

  // ── a coupon nobody gave a label to, a promoter, a counter session ───────────────────────────
  await adminDo('POST', '/coupons', {
    code: SEEDED.coupon,
    type: 'FLAT',
    valuePaise: 7550,
    minOrderPaise: 0,
  });
  await adminDo('POST', '/growth/promoters', {
    code: 'SWEEP7',
    name: SEEDED.promoter,
    stall: 'Clubhouse lobby, beside the notice board',
    communityId: communities[0].id,
    mobile: '9000000190',
  });
  const today = new Date().toISOString().slice(0, 10);
  await adminDo('POST', '/growth/counter-sessions', {
    communityId: communities[0].id,
    date: today,
    start: '17:00',
    end: '20:30',
    promoterCodes: ['SWEEP7'],
    note: `${SEEDED.sessionNote}; ran out of sample bags by seven and the banner stand broke.`,
  });

  // ── orders: one in every state ───────────────────────────────────────────────────────────────
  // Delivered, paid online, came through the promoter — then rated, and a problem reported.
  const d1 = await place(asha, {
    code: 'SWEEP7',
    deliveryNote: 'Leave with the security guard at gate 2 if nobody answers the bell.',
  });
  await pay(asha, d1);
  await deliver(asha, d1.order.id);
  await must(
    'PUT',
    `/orders/${d1.order.id}/review`,
    {
      rating: 2,
      comment: `${SEEDED.review} by the time it reached us and one tomato was split, though the delivery itself was on time and the person was polite.`,
      tags: ['Not fresh', 'On time'],
    },
    asha.auth,
  );
  await must(
    'POST',
    `/orders/${d1.order.id}/issue`,
    {
      reason: 'WRONG_ITEM',
      note: `${SEEDED.complaint}; the bag label says coriander.`,
    },
    asha.auth,
  );

  // Delivered, cash at the door.
  const d2 = await place(bala, { paymentMethod: 'COD' });
  await deliver(bala, d2.order.id);
  await must('PUT', `/orders/${d2.order.id}/review`, { rating: 5, tags: ['Fresh'] }, bala.auth);

  // Cash on delivery, still to be packed.
  await place(chitra, { paymentMethod: 'COD' });

  // A wallet with several movements: two top-ups, a credit and a debit by the operator, part of an
  // order paid from it — and then that order cancelled, so the money comes back as a refund.
  const { denominationsPaise } = await must('GET', '/wallet', undefined, divya.auth);
  for (const amount of denominationsPaise.slice(0, 2)) {
    const t = await must('POST', '/wallet/topup', { amountPaise: Number(amount) }, divya.auth);
    await must('POST', '/payments/verify', { paymentId: t.paymentIntent.paymentId }, divya.auth);
  }
  await adminDo('POST', `/customers/${divya.id}/wallet`, {
    direction: 'CREDIT',
    amountPaise: 12550,
    reason: 'Goodwill credit for the late delivery on Tuesday',
  });
  await adminDo('POST', `/customers/${divya.id}/wallet`, {
    direction: 'DEBIT',
    amountPaise: 2575,
    reason: 'Correcting a credit that was entered twice',
  });
  const cancelled = await place(divya, { useWallet: true, couponCode: SEEDED.coupon });
  await pay(divya, cancelled);
  await must(
    'POST',
    `/orders/${cancelled.order.id}/cancel`,
    { reason: 'Travelling this week, will order again when we are back.' },
    divya.auth,
  );

  // Packed, with the customer asking to cancel.
  const packing = await place(eshan);
  await pay(eshan, packing);
  await setStatus(packing.order.id, 'PACKING');
  await must(
    'POST',
    `/orders/${packing.order.id}/cancel`,
    { reason: 'Ordered twice by mistake.' },
    eshan.auth,
  );

  // On the road.
  const road = await place(farid);
  await pay(farid, road);
  await setStatus(road.order.id, 'PACKING');
  await setStatus(road.order.id, 'OUT_FOR_DELIVERY');

  // Paid and waiting (confirmed).
  const confirmed = await place(farid);
  await pay(farid, confirmed);

  // A payment that failed, then the same basket placed again and left unpaid.
  const failed = await place(gita);
  await must(
    'POST',
    '/payments/verify',
    { paymentId: failed.paymentIntent.paymentId, success: false },
    gita.auth,
  );
  await place(gita);

  // ── support ticket ───────────────────────────────────────────────────────────────────────────
  await must(
    'POST',
    '/support/tickets',
    {
      category: 'PAYMENT',
      message: `${SEEDED.ticket} for last Thursday’s order according to my bank statement. Please check and tell me when the second amount will come back.`,
      context: { platform: 'android', appVersion: '1.4.2', screen: 'Orders' },
    },
    asha.auth,
  );

  // ── money out: an expense with a long note, some wastage ─────────────────────────────────────
  await adminDo('POST', '/finance/expenses', {
    date: today,
    category: 'FUEL',
    kind: 'VARIABLE',
    amountPaise: 184350,
    vendor: SEEDED.vendor,
    note: LONG_NOTE,
  });
  await adminDo('POST', '/finance/expenses', {
    date: today,
    category: 'RENT',
    kind: 'FIXED',
    amountPaise: 4500000,
    recurring: 'MONTHLY',
  });
  await adminDo('PUT', `/procurement/wastage/${today}/${available[0].id}`, {
    usedQty: 12.5,
    wastedQty: 1.75,
    note: 'Bottom crate got wet in the van.',
  });

  // ── growth: a community asking to be served, a tagged link ───────────────────────────────────
  await adminDo('POST', '/growth/waitlist', {
    name: SEEDED.waitlist,
    area: SEEDED.area,
    towers: 14,
    flats: 1260,
    distanceKm: 7.5,
    note: 'Asked by the residents’ association secretary; wants a stall on a Saturday first.',
  });
  await adminDo('POST', '/growth/links', {
    name: SEEDED.link,
    src: 'poster',
    note: 'Printed 40 copies.',
  });

  // ── people outside the communities we serve, asking for delivery where they live ─────────────
  for (const c of [farid, gita, leavingSoon]) {
    await must(
      'POST',
      '/demand/subscriptions',
      {
        lat: 17.4583,
        lng: 78.2717,
        locality: SEEDED.area,
        pincode: '502300',
        communityName: SEEDED.waitlist,
        source: 'not_listed',
      },
      c.auth,
    );
  }

  // ── a reminder that was sent, so the routine report has a row ────────────────────────────────
  await adminDo('POST', '/insights/reminders', {
    channel: 'WHATSAPP',
    communityId: communities[0].id,
    note: 'Evening before the Thursday run; sent to the residents’ group by the stall promoter.',
  });

  // ── an account scheduled for deletion (no orders in progress on it) ──────────────────────────
  await adminDo('POST', `/customers/${leavingSoon.id}/deletion`, {
    reason: 'Asked on the phone: moving out of the city next month',
  });

  // ── read back, so a seed that silently did less than this fails here and not as a green sweep ─
  const { orders } = await adminGet('/orders');
  const mine = orders.filter((o: Json) => String(o.mobile || '').startsWith('90000001'));
  const byStatus: Record<string, number> = {};
  for (const o of mine) byStatus[o.status] = (byStatus[o.status] || 0) + 1;
  for (const s of [
    'PENDING_PAYMENT',
    'CONFIRMED',
    'PACKING',
    'OUT_FOR_DELIVERY',
    'DELIVERED',
    'CANCELLED',
  ])
    if (!byStatus[s]) throw new Error(`[admin sweep] seed left no ${s} order`);
  if (!mine.some((o: Json) => o.paymentMethod === 'COD'))
    throw new Error('[admin sweep] seed left no cash-on-delivery order');

  return {
    customers: n,
    orders: byStatus,
    extras: [
      'coupon without a label',
      'promoter',
      'counter session',
      'review ×2',
      'complaint',
      'support ticket',
      'expense with a long note',
      'wastage',
      'waitlist request',
      'tagged link',
      'scheduled deletion',
      'wallet with several entries',
      'requests from an area we do not serve',
      'reminder',
    ],
  };
}
