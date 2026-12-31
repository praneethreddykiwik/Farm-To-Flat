/**
 * In-app mock of the /api/v1 contract (docs/api-contract.md). Enough behaviour to exercise
 * every screen end to end without Tharun's API or Adnan's money service running:
 *  - OTP login (dev OTP is 123456), refresh, logout
 *  - catalog, alias search, product detail
 *  - cart with re-pricing, ₹500 minimum, one coupon per order
 *  - delivery windows with capacity, cut-off
 *  - the order transaction incl. wallet leg and payment intent
 *  - wallet top-up + ledger, "webhook" simulated by /payments/verify
 * State lives in memory and resets on reload. Money is integer paise, serialised as strings.
 */
import {
  CATEGORIES,
  COMMUNITIES,
  COUPONS,
  DELIVERY_CHARGE_PAISE,
  MIN_ORDER_VALUE_PAISE,
  PRODUCTS,
  TOPUP_DENOMINATIONS_PAISE,
} from './data';
import { addDaysISO, todayISO, weekdayOf } from '../../lib/dates';
import { shortId } from '../../lib/ids';
import { handleMeals, resetMockMeals } from './meals';
import { handlePlaces, mockGeo, resetMockPlaces } from './places';
import { handleLeaderboard, resetMockLeaderboard } from './leaderboard';
import { handleNudges, resetMockNudges } from './nudges';

const DEV_OTP = '123456';
const LATENCY_MS = [180, 420];

const money = (n) => String(Math.round(n));

/**
 * State survives reloads: it is mirrored into the on-device KV store after every mutating call,
 * so a Fast Refresh or a relaunch does not sign the tester out. Never used by the real API.
 */
let kv = null;
try {
  kv = require('../../lib/kv').kv;
} catch {
  kv = null; // node / vitest
}
const PERSIST_KEY = 'mock.state.v1';

const state = {
  customer: null,
  addresses: [],
  cart: { items: [], couponCode: null },
  wallet: { balancePaise: 0, ledger: [] },
  orders: [],
  payments: {},
  redemptions: new Set(),
  windows: new Map(), // key `${communityId}|${date}|${window}` -> booked count
  notifications: [], // oldest first, as the server stores them
  otp: null,
  // Build List rows 2 and 25: sign-up answers (notification permission, WhatsApp, current source)
  onboarding: freshOnboarding(),
  // The recurring weekly basket (one per customer), or null.
  standingOrder: null,
};

function freshOnboarding() {
  return {
    whatsappOptIn: null,
    whatsappAt: null,
    notifications: null,
    notificationsAt: null,
    currentSource: undefined, // undefined = not asked; null = closed with the X; else the key
  };
}

/** The mock's "Where do you buy vegetables today?" answers — the server's defaults. */
export const MOCK_CURRENT_SOURCE = [
  { key: 'COMMUNITY_VENDOR', label: 'The vendor in my community' },
  { key: 'VEG_APP', label: 'A vegetable app' },
  { key: 'SUPERMARKET', label: 'A supermarket or market' },
  { key: 'OTHER', label: 'Somewhere else' },
];
const contactView = () => {
  const o = state.onboarding;
  return {
    whatsappOptIn: o.whatsappOptIn,
    whatsappAt: o.whatsappAt,
    notifications: o.notifications,
    notificationsAt: o.notificationsAt,
    asked: o.whatsappOptIn !== null || o.notifications !== null,
  };
};

function persist() {
  if (!kv) return;
  try {
    kv.setJSON(PERSIST_KEY, {
      customer: state.customer,
      addresses: state.addresses,
      cart: state.cart,
      wallet: state.wallet,
      orders: state.orders,
      payments: state.payments,
      redemptions: [...state.redemptions],
      windows: [...state.windows.entries()],
      notifications: state.notifications,
      onboarding: state.onboarding,
    });
  } catch {}
}

(function hydrate() {
  if (!kv) return;
  const saved = kv.getJSON(PERSIST_KEY);
  if (!saved || !saved.customer) return;
  state.customer = saved.customer;
  state.addresses = saved.addresses || [];
  state.cart = saved.cart || { items: [], couponCode: null };
  state.wallet = saved.wallet || { balancePaise: 0, ledger: [] };
  state.orders = saved.orders || [];
  state.payments = saved.payments || {};
  state.redemptions = new Set(saved.redemptions || []);
  state.windows = new Map(saved.windows || []);
  state.notifications = saved.notifications || [];
  state.onboarding = { ...freshOnboarding(), ...(saved.onboarding || {}) };
})();

/** Test/dev helper: wipe persisted mock state. */
export function resetMockState() {
  resetMockMeals();
  resetMockNudges();
  resetMockPlaces();
  resetMockLeaderboard();
  state.customer = null;
  state.addresses = [];
  state.cart = { items: [], couponCode: null };
  state.wallet = { balancePaise: 0, ledger: [] };
  state.orders = [];
  state.subscriptions = []; // microgreens weekly subscriptions (M1–M8)
  state.payments = {};
  state.redemptions = new Set();
  state.windows = new Map();
  state.notifications = [];
  state.otp = null;
  state.onboarding = freshOnboarding();
  state.standingOrder = null;
  if (kv) kv.remove(PERSIST_KEY);
}

function err(status, code, message, details) {
  return { status, body: { error: { code, message, ...(details ? { details } : {}) } } };
}
// Responses are deep-cloned so RTK Query's frozen cache never shares objects with mock state.
const ok = (body, status = 200) => ({ status, body: JSON.parse(JSON.stringify(body)) });

function serialiseProduct(p) {
  const cat = CATEGORIES.find((c) => c.id === p.category);
  return {
    id: p.id,
    name: p.name,
    // Mirrors the real API (apps/api/src/serialize.js productPublic): all languages ship with the
    // product so switching is instant. The mock has no translation table, so English is the
    // fallback everywhere — which is exactly what the app must handle gracefully anyway.
    names: {},
    categoryNames: {},
    aliases: p.aliases,
    categoryId: p.category,
    categoryName: cat?.name,
    tint: cat?.tint,
    unit: p.unit,
    increment: p.increment,
    pricePaise: money(p.pricePaise),
    dailyCap: p.dailyCap,
    farm: p.farm,
    image: p.image,
    blurhash: p.blurhash || null,
    variableWeight: !!p.variableWeight,
    diet: p.category === 'cat_meat' ? 'NONVEG' : 'VEG',
    isSeasonal: !!p.isSeasonal,
    goodToKnow: MOCK_KNOWLEDGE[p.id]?.goodToKnow.map((c) => c.text).slice(0, 2) || [],
    isActive: true,
  };
}

// A small sample of the real API's /catalog/:id/knowledge, so the product page can be worked on
// against mocks. The real content and the claims engine live in apps/api (data/knowledge.js,
// lib/claims.js); nothing here is shown to customers.
const MOCK_KNOWLEDGE = {
  p_guava: {
    goodToKnow: [
      {
        text: 'Naturally high in vitamin C',
        level: 'high',
        amount: '228 mg per 100 g',
        pctDaily: 285,
        role: 'Vitamin C helps the body absorb iron from plant foods.',
      },
      {
        text: 'A natural source of fibre',
        level: 'source',
        amount: '5.4 g per 100 g',
        pctDaily: null,
        role: null,
      },
    ],
    nutrition: {
      per: '100 g, raw edible portion',
      rows: [
        { label: 'Energy', value: '68 kcal' },
        { label: 'Protein', value: '2.6 g' },
        { label: 'Carbohydrate', value: '14.3 g' },
        { label: 'Fat', value: '1 g' },
        { label: 'Fibre', value: '5.4 g' },
      ],
      source: 'USDA FoodData Central, SR Legacy',
    },
    footnote:
      'Reference values for the raw edible portion; real produce varies with the harvest. Part of a varied, balanced diet. This is general information, not medical advice.',
    story:
      'Jama kaya with salt and chilli is the taste of the school gate. The winter crop is the sweetest.',
    best: 'Winter',
    keep: 'Ripens in a day or two at room temperature. Refrigerate once it smells sweet.',
    careful: null,
    recipe: {
      name: 'Guava chaat',
      mins: 5,
      serves: 2,
      needs: ['2 guavas, cut in wedges', 'salt', 'chilli powder', 'squeeze of lime'],
      steps: [
        'Sprinkle the wedges with salt, chilli powder and lime.',
        'Eat at once, skin and all.',
      ],
    },
  },
  p_gongura: {
    goodToKnow: [],
    nutrition: null,
    footnote: null,
    story:
      'Gongura is the sour leaf of Andhra and Telangana. Its sharpness is why gongura pachadi tastes like nothing else.',
    best: 'Monsoon through winter',
    keep: 'Do not wash until you cook. Wrap loosely in a cotton cloth and refrigerate. Best within two days.',
    careful: null,
    recipe: {
      name: 'Gongura pachadi',
      mins: 25,
      serves: 6,
      needs: ['2 bunches gongura leaves', '8 dried red chillies', '6 cloves garlic', 'salt, oil'],
      steps: [
        'Roast the chillies in a little oil and set aside.',
        'Fry the leaves until they collapse into a dark paste.',
        'Grind coarsely with garlic and salt.',
      ],
    },
  },
};

function normalise(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9ఀ-౿ ]/g, '')
    .trim();
}

/** cheap trigram similarity for misspelling tolerance */
function trigrams(s) {
  const t = `  ${s} `;
  const set = new Set();
  for (let i = 0; i < t.length - 2; i += 1) set.add(t.slice(i, i + 3));
  return set;
}
function similarity(a, b) {
  const ta = trigrams(a);
  const tb = trigrams(b);
  let inter = 0;
  ta.forEach((g) => tb.has(g) && (inter += 1));
  return inter / Math.max(1, ta.size + tb.size - inter);
}

function searchProducts(q) {
  const n = normalise(q);
  if (!n) return [];
  return PRODUCTS.map((p) => {
    const names = [p.name, ...p.aliases].map(normalise);
    let score = 0;
    names.forEach((name) => {
      if (name === n) score = Math.max(score, 1);
      else if (name.startsWith(n)) score = Math.max(score, 0.9);
      else if (name.includes(n)) score = Math.max(score, 0.75);
      else score = Math.max(score, similarity(name, n) * 0.9);
    });
    return { p, score };
  })
    .filter((x) => x.score >= 0.28)
    .sort((a, b) => b.score - a.score)
    .map((x) => serialiseProduct(x.p));
}

/** One priced line of a basket or an order, in the server's shape. */
function pricedLine(p, quantity, { id = `ci_${shortId(8)}`, note = null, free = false } = {}) {
  const qty = Number(quantity);
  return {
    id,
    productId: p.id,
    name: p.name,
    unit: p.unit,
    increment: p.increment,
    image: p.image,
    blurhash: p.blurhash || null,
    tint: CATEGORIES.find((c) => c.id === p.category)?.tint,
    variableWeight: !!p.variableWeight,
    quantity: qty.toFixed(3),
    unitPricePaise: money(free ? 0 : p.pricePaise),
    lineTotalPaise: money(free ? 0 : Math.round(p.pricePaise * qty)),
    note: note || null,
    ...(free ? { free: true } : {}),
  };
}

function priceCart() {
  const items = state.cart.items.map((it) =>
    pricedLine(
      PRODUCTS.find((x) => x.id === it.productId),
      it.quantity,
      { id: it.id, note: it.note },
    ),
  );
  const subtotal = items.reduce((s, i) => s + Number(i.lineTotalPaise), 0);
  // The same shape the real basket sends (apps/api customer-store.js priceCart). The code is
  // checked again on every pricing, as checkout would check it: one that would be refused stays on
  // the basket so it can be seen and removed, takes nothing off, and says why (`couponError`, and
  // again on `coupon.error`). A FREE_ITEM code takes no money off either — its gift is `freeItem`.
  // The mock used to do neither, so the app's handling of both went untested (sweep 8 Dec 2026).
  let coupon = null;
  let discount = 0;
  let freeItem = null;
  let couponError = null;
  if (state.cart.couponCode) {
    const ev = evaluateCoupon(state.cart.couponCode, subtotal);
    const c = ev.coupon || COUPONS.find((x) => x.code === state.cart.couponCode);
    if (ev.status) couponError = { code: ev.body.error.code, message: ev.body.error.message };
    else {
      discount = ev.discountPaise;
      if (ev.freeLine) {
        const fp = PRODUCTS.find((x) => x.id === ev.freeLine.productId);
        freeItem = {
          productId: fp.id,
          name: fp.name,
          unit: fp.unit,
          quantity: ev.freeLine.quantity.toFixed(3),
          image: fp.image,
          valuePaise: money(fp.pricePaise * ev.freeLine.quantity),
        };
      }
    }
    if (c)
      coupon = {
        code: c.code,
        type: c.type,
        label: c.label || couponDiscountText(c),
        discountPaise: money(discount),
        ...(couponError ? { error: couponError } : {}),
      };
  }
  const delivery = DELIVERY_CHARGE_PAISE;
  const total = Math.max(0, subtotal - discount + delivery);
  return {
    items,
    subtotalPaise: money(subtotal),
    couponDiscountPaise: money(discount),
    // The mock shop runs no launch offer, sets no fee but delivery, and charges no tax — but the
    // fields are all here, in the server's shapes, so a screen that reads them is exercised.
    offer: null,
    deliveryChargePaise: money(delivery),
    chargeLines:
      delivery > 0 ? [{ id: 'delivery', label: 'Delivery fee', amountPaise: money(delivery) }] : [],
    chargesTotalPaise: money(delivery),
    taxLabel: 'GST',
    taxPaise: money(0),
    taxRates: null,
    totalPaise: money(total),
    minOrderValuePaise: money(MIN_ORDER_VALUE_PAISE),
    meetsMinimum: subtotal >= MIN_ORDER_VALUE_PAISE || mgAddOnWaiver(),
    addOnWaiver: mgAddOnWaiver(),
    coupon,
    couponError,
    freeItem,
    walletBalancePaise: money(state.wallet.balancePaise),
  };
}

function couponDiscount(c, subtotal) {
  if (c.type === 'PERCENT') return Math.round((subtotal * c.valueBp) / 10000);
  if (c.type === 'FLAT') return Math.min(subtotal, c.valuePaise);
  // A free item is a gift line on the order, not money off the bill (server: evaluateCoupon).
  return 0;
}

/** "10% off", "₹100 off", "Free Coriander" — apps/api serialize.js couponDiscountText. */
function couponDiscountText(c) {
  if (c.type === 'PERCENT') return `${Math.round(c.valueBp / 100)}% off`;
  if (c.type === 'FLAT') return `₹${Math.round(c.valuePaise / 100).toLocaleString('en-IN')} off`;
  if (c.type === 'FREE_ITEM')
    return `Free ${PRODUCTS.find((x) => x.id === c.freeProductId)?.name || 'item'}`;
  return c.label || 'Discount';
}

/**
 * What a code gives on this basket, or the error checkout would refuse it with — the server's
 * evaluateCoupon. The basket preview and the order use this one function, as they do there.
 * @returns {{ status?: number, body?: any, coupon?: any, discountPaise?: number, freeLine?: any }}
 */
function evaluateCoupon(code, subtotal) {
  const r = validateCoupon(code, subtotal);
  if (r.status) return r;
  const c = r.coupon;
  if (c.type === 'FREE_ITEM') {
    // `any`: no mock product is switched off or sold out today, but the rule is the server's.
    const fp = /** @type {any} */ (PRODUCTS.find((x) => x.id === c.freeProductId));
    if (!fp || fp.isActive === false || (fp.availability && fp.availability !== 'AVAILABLE'))
      return err(
        409,
        'COUPON_ITEM_UNAVAILABLE',
        'The free item on this code is not available right now. Remove the code to continue.',
      );
    const quantity = Number(fp.increment) > 0 ? Number(fp.increment) : 1;
    return { coupon: c, discountPaise: 0, freeLine: { productId: fp.id, quantity, name: fp.name } };
  }
  return { coupon: c, discountPaise: couponDiscount(c, subtotal), freeLine: null };
}

/**
 * Either the coupon, or the error response to send back as it is — callers branch on `status`.
 * @returns {{ status?: number, body?: any, coupon?: any }}
 */
function validateCoupon(code, subtotal) {
  const c = COUPONS.find((x) => x.code.toLowerCase() === String(code).trim().toLowerCase());
  if (!c)
    return err(
      404,
      'COUPON_NOT_FOUND',
      'We could not find that code. Check the brochure and try again.',
    );
  if (!c.isActive) return err(404, 'COUPON_NOT_FOUND', 'That code is no longer active.');
  if (new Date(c.expiresAt).getTime() < Date.now())
    return err(410, 'COUPON_EXPIRED', 'That code has expired.');
  if (state.redemptions.has(c.code))
    return err(409, 'COUPON_ALREADY_USED', 'This code has already been used on your account.');
  if (c.globalCap && c.redeemedCount >= c.globalCap)
    return err(
      409,
      'COUPON_CAP_REACHED',
      'All of these have been claimed. Sorry, you just missed it.',
    );
  if (subtotal < c.minOrderPaise) {
    return err(
      422,
      'MIN_ORDER_NOT_MET',
      `Add ₹${Math.ceil((c.minOrderPaise - subtotal) / 100)} more to use this code.`,
      {
        minOrderPaise: money(c.minOrderPaise),
      },
    );
  }
  return { coupon: c };
}

const IST_OFFSET_MIN = 5 * 60 + 30;
/** Mirrors apps/api/src/lib/dates.js istInstantMs — the real UTC instant for `hhmm` IST on `iso`. */
function istInstantMs(iso, hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const midnightIstUtcMs = Date.parse(`${iso}T00:00:00Z`) - IST_OFFSET_MIN * 60 * 1000;
  return midnightIstUtcMs + (h * 60 + m) * 60 * 1000;
}

/**
 * Mirrors apps/api/src/lib/windows.js: a window closes at its community's same-day cut-off clock
 * time, not at a booking count. `booked` is informational only. See that file for the full rationale.
 */
function windowsFor(communityId, date) {
  const com = COMMUNITIES.find((c) => c.id === communityId) || COMMUNITIES[0];
  const out = [];
  const warningMs = 15 * 60 * 1000;
  // Whatever windows this community defines. Falls back to the pair the mock data used to hold in
  // two fields, so a fixture written before windows were a list keeps working.
  const defs = com.windows?.length
    ? com.windows
    : [
        {
          key: 'MORNING',
          label: 'Morning',
          cutoff: com.morningCutoff,
          start: '06:00',
          end: '12:00',
        },
        {
          key: 'EVENING',
          label: 'Evening',
          cutoff: com.eveningCutoff,
          start: '17:00',
          end: '21:00',
        },
      ];
  for (let i = 0; i < 14; i += 1) {
    const d = addDaysISO(date, i);
    if (!com.deliveryDays.includes(weekdayOf(d))) continue;
    for (const def of defs) {
      const booked = state.windows.get(`${com.id}|${d}|${def.key}`) || 0;
      const cutoffAtMs = istInstantMs(d, def.cutoff);
      const msLeft = cutoffAtMs - Date.now();
      const isOpen = msLeft > 0;
      out.push({
        id: `win_${com.id}_${d}_${def.key}`,
        date: d,
        window: def.key,
        label: def.label,
        hours: def.hours,
        start: def.start,
        end: def.end,
        booked,
        isOpen,
        cutoffAt: new Date(cutoffAtMs).toISOString(),
        secondsUntilCutoff: isOpen ? Math.round(msLeft / 1000) : 0,
        showCountdown: isOpen,
        isUrgent: isOpen && msLeft <= warningMs,
      });
    }
  }
  return out;
}

function ledgerPush(direction, amount, source, ref, note) {
  const before = state.wallet.balancePaise;
  const after = direction === 'CREDIT' ? before + amount : before - amount;
  state.wallet.balancePaise = after;
  state.wallet.ledger.unshift({
    id: `led_${shortId(10)}`,
    direction,
    amountPaise: money(amount),
    balanceAfterPaise: money(after),
    source,
    reference: ref,
    note,
    createdAt: new Date().toISOString(),
  });
}

function serialiseOrder(o) {
  return {
    id: o.id,
    orderNumber: o.orderNumber,
    status: o.status,
    items: o.items,
    subtotalPaise: money(o.subtotal),
    couponDiscountPaise: money(o.discount),
    deliveryChargePaise: money(o.delivery),
    // Same shape the server sends: delivery is one of the fee lines when it was charged. The mock
    // shop sets no other fee and no tax.
    chargeLines:
      o.delivery > 0 ? [{ id: 'l0', label: 'Delivery fee', amountPaise: money(o.delivery) }] : [],
    taxLabel: 'GST',
    taxPaise: money(0),
    taxRates: null,
    totalPaise: money(o.total),
    walletAppliedPaise: money(o.walletApplied),
    gatewayAmountPaise: money(o.gatewayAmount),
    paymentMethod: o.paymentMethod || 'PREPAID',
    couponCode: o.couponCode,
    deliveryDate: o.deliveryDate,
    window: o.window,
    deliveryNote: o.deliveryNote || null,
    address: o.address,
    createdAt: o.createdAt,
    timeline: o.timeline,
    // Everything below is what the real order carries and the mock used to leave out (apps/api
    // serialize.js orderCustomer). Without them a cash order read "Pay at the door ₹0" here, and
    // the add-items, cancel-request and reported-problem parts of the order screen never appeared.
    cancelRequested: !!o.cancelRequested,
    cancelReason: o.cancelReason || null,
    // What is still owed at the door: the whole order until the cash has been collected.
    codDuePaise: money(
      o.paymentMethod === 'COD' ? Math.max(0, o.total - (o.codCollected || 0)) : 0,
    ),
    deliveryOtp: o.status === 'OUT_FOR_DELIVERY' ? o.deliveryOtp || null : null,
    deliveredAt: o.deliveredAt || null,
    issues: (o.issues || []).map((i) => ({
      id: i.id,
      reason: i.reason,
      note: i.note || null,
      photos: i.photos || [],
      status: i.status,
      createdAt: i.createdAt,
      resolution: i.resolution || null,
    })),
    canCancel:
      !['DELIVERED', 'CANCELLED', 'PACKING', 'OUT_FOR_DELIVERY', 'PAYMENT_FAILED'].includes(
        o.status,
      ) && !o.cancelRequested,
    canRequestCancel: ['PACKING', 'OUT_FOR_DELIVERY'].includes(o.status) && !o.cancelRequested,
    canAddItems: o.status === 'CONFIRMED',
    canRemoveItems: o.status === 'CONFIRMED',
    editableUntil: null,
    handover: o.handover || 'HAND',
    leftAtDoor: false,
    doorPhoto: null,
    complaintWindowHours: 3,
    photoRequired: true,
    reportUntil: null,
    canReport: o.status === 'DELIVERED',
  };
}

/** One entry in the notification centre, in the server's shape (customer-store.js addNotification). */
function notify(type, title, body, data = {}) {
  state.notifications.push({
    id: `ntf_${shortId(10)}`,
    customerId: state.customer?.id || null,
    type,
    title,
    body,
    data,
    readAt: null,
    createdAt: new Date().toISOString(),
  });
  if (state.notifications.length > 100) state.notifications.splice(0, 1);
}

/** Attach added lines to an order and grow its bill by what they cost (server: applyOrderAddition). */
function applyAddition(o, lines, gatewayPaid) {
  const delta = lines.reduce((sum, l) => sum + Number(l.lineTotalPaise), 0);
  o.items = [...o.items, ...lines];
  o.subtotal += delta;
  o.total += delta;
  o.gatewayAmount += gatewayPaid;
  o.pendingAddition = null;
  notify('ORDER_UPDATED', 'Items added', `${lines.length} item(s) added to ${o.orderNumber}.`, {
    orderId: o.id,
    orderNumber: o.orderNumber,
    action: 'track',
  });
}

/** The server's ORDER_PLACED entry (lib/notify.js COPY), written when an order becomes confirmed. */
function notifyPlaced(o) {
  notify(
    'ORDER_PLACED',
    'Order placed 🌱',
    `${o.orderNumber} is confirmed. Tap to track your order.`,
    { orderId: o.id, orderNumber: o.orderNumber, action: 'track' },
  );
}

function requireAuth(headers) {
  const auth = headers?.Authorization || headers?.authorization;
  if (!auth || !auth.startsWith('Bearer ') || !state.customer) {
    return err(401, 'UNAUTHENTICATED', 'Please sign in again.');
  }
  return null;
}

/**
 * @param {string} method
 * @param {string} path   e.g. "/catalog/search?q=tam"
 * @param {object|undefined} body
 * @param {Record<string,string>} headers
 */
// ---------- MICROGREENS SUBSCRIPTIONS (phase 1 mock; mirrors apps/api/src/routes/subscriptions.js) ----------
const MG_SETTINGS = {
  boxesTotal: 4,
  cadenceDays: 7,
  leadDays: 10,
  noticeDays: 10,
  maxSkipsPerMonth: 2,
  capNewPerDay: 10,
  capActive: 100,
};
const MG_NUTRITION = {
  whatTheyDo: [
    { nutrient: 'Vitamin C', text: 'Supports normal immune function.', where: 'All twelve greens' },
    {
      nutrient: 'Vitamin K',
      text: 'Helps blood clot normally.',
      where: 'Broccoli, radish, amaranth and more',
    },
  ],
  alsoInside: [
    { nutrient: 'Protein', amount: '1.4–4.4 g' },
    { nutrient: 'Fibre', amount: '0.5–3.6 g' },
  ],
  note: "100 g is one person's box for a week.",
  fssai: 'A food, not a treatment.',
};
const MG_STORAGE = [
  { label: 'Keep', text: 'In the closed box, in the fridge.' },
  { label: 'Best within', text: '5 to 7 days of delivery.' },
  { label: 'Wash', text: 'Only what you are about to eat.' },
  { label: 'Use', text: 'Add last, off the heat.' },
];
const MG_MEDICINE =
  'On a blood-thinning medicine such as warfarin? These greens contain vitamin K. Keep the amount you eat steady, and ask your doctor first.';
const mgGreen = (key, name, te, hi, hook, taste, uses) => ({
  key,
  name,
  names: { te, hi },
  hook,
  taste,
  goodFor: [{ v: 'Vitamin C', d: 'supports normal immune function' }],
  uses,
});

// MicroVibe green catalogue + per-pack composition — mirrors apps/api/src/data/microgreens-packs.js
// (brand update, 31 Dec 2026). Each plan lists its core greens plus "and more seasonal microgreens".
const MG_GREEN_DEFS = {
  broccoli: mgGreen('broccoli', 'Broccoli greens', 'బ్రోకలీ', 'ब्रोकली', 'The gentle one. Start here if microgreens are new.', 'Mild · tender', ['Poha', 'Veg sandwich', 'Curd rice']),
  sunflower: mgGreen('sunflower', 'Sunflower greens', 'పొద్దుతిరుగుడు', 'सूरजमुखी', 'The crunchy one. A snack after a rinse.', 'Nutty · crunchy', ['Salad', 'Chapati roll', 'Straight, as a snack']),
  'white-radish': mgGreen('white-radish', 'White radish greens', 'తెల్ల ముల్లంగి', 'सफ़ेद मूली', 'All the bite of mullangi, in a handful.', 'Peppery · crunchy', ['Curd rice', 'Sandwich', 'Raita']),
  'red-radish': mgGreen('red-radish', 'Red Radish greens', 'ఎర్ర ముల్లంగి', 'लाल मूली', 'Peppery shoots with bright red stems.', 'Peppery · crisp', ['Dosa', 'Sandwich', 'Curd rice']),
  mustard: mgGreen('mustard', 'Mustard greens', 'ఆవ ఆకులు', 'सरसों', 'The sharp one. A little wakes up pappu.', 'Sharp · tender', ['Pappu annam', 'Boiled eggs', 'Aloo chaat']),
  fenugreek: mgGreen('fenugreek', 'Fenugreek greens', 'మెంతికూర', 'मेथी', 'Menthikura, harvested young and gently bitter.', 'Lightly bitter · nutty', ['Dal', 'Chapati roll', 'Khichdi']),
  coriander: mgGreen('coriander', 'Coriander greens', 'కొత్తిమీర', 'धनिया', 'Kothimeera as microgreens — all the aroma, in a handful.', 'Citrusy · tender', ['Dal', 'Chaat', 'Curd rice']),
  'green-amaranth': mgGreen('green-amaranth', 'Green Amaranth greens', 'తోటకూర', 'हरी चौलाई', 'Thotakura, harvested young and tender.', 'Mild, earthy · delicate', ['Pesara pappu', 'Lemon rice', 'Salad']),
  'red-amaranth': mgGreen('red-amaranth', 'Red Amaranth greens', 'ఎర్ర తోటకూర', 'लाल चौलाई', 'Deep red leaves, a jewel on the plate.', 'Mild, earthy · delicate', ['Lemon rice', 'Salad', 'Stir-fry']),
};
const MG_PACK_GREENS = {
  'daily-wellness': ['sunflower', 'broccoli', 'green-amaranth', 'red-amaranth', 'white-radish', 'red-radish', 'coriander', 'mustard'],
  'immunity-antioxidant': ['broccoli', 'red-amaranth', 'red-radish', 'white-radish', 'mustard', 'coriander', 'fenugreek', 'green-amaranth'],
  'diabetic-wellness': ['broccoli', 'fenugreek', 'white-radish', 'green-amaranth', 'coriander', 'mustard', 'sunflower', 'red-radish'],
  'ultimate-wellness': ['broccoli', 'red-amaranth', 'green-amaranth', 'sunflower', 'fenugreek', 'white-radish', 'red-radish', 'coriander', 'mustard'],
};
// Fresh green objects per plan (the image loop below mutates each green's `image`).
const mgGreensFor = (id) => MG_PACK_GREENS[id].map((k) => ({ ...MG_GREEN_DEFS[k] }));
const MG_BENEFITS = {
  'daily-wellness': ['Everyday nutrition', 'Energy support', 'Supports digestion', 'General immunity', 'Bone health', 'Heart health', 'Healthy skin & hair'],
  'immunity-antioxidant': ['Rich in antioxidants', 'Supports immune function', 'Helps reduce oxidative stress', 'Supports healthy aging', 'Supports skin health', 'Supports cellular protection'],
  'diabetic-wellness': ['Supports healthy blood sugar management*', 'High fibre', 'Supports metabolism', 'Heart-friendly nutrition', 'Rich in vitamins and minerals', 'Helps maintain energy'],
  'ultimate-wellness': ['Maximum nutritional diversity', 'Rich in Vitamins A, C, E & K', 'Protein and minerals', 'Antioxidants', 'Supports heart health', 'Supports immunity', 'Supports digestion', 'Bone health', 'Healthy skin', 'Energy support'],
};
const MG_PLANS = [
  {
    id: 'daily-wellness',
    name: 'Daily Wellness Pack',
    summary: 'An easy mix for every day. Add a handful to whatever is already on the plate.',
    taxRatePct: 0,
    sizes: [
      { key: 'single', label: 'Single', gramsPerWeek: 100, servingsPerWeek: 7, pricePaise: 120000 },
      {
        key: 'couple',
        label: 'Couple',
        gramsPerWeek: 200,
        servingsPerWeek: 14,
        pricePaise: 240000,
      },
      {
        key: 'family',
        label: 'Family',
        gramsPerWeek: 400,
        servingsPerWeek: 28,
        pricePaise: 480000,
      },
    ],
    greens: mgGreensFor('daily-wellness'),
    seasonal: true,
    benefits: MG_BENEFITS['daily-wellness'],
  },
  {
    id: 'immunity-antioxidant',
    name: 'Immunity & Antioxidant Pack',
    summary:
      'Greens with vitamin C, which supports normal immune function. Add them raw, at the end.',
    taxRatePct: 0,
    sizes: [
      { key: 'single', label: 'Single', gramsPerWeek: 100, servingsPerWeek: 7, pricePaise: 130000 },
      {
        key: 'couple',
        label: 'Couple',
        gramsPerWeek: 200,
        servingsPerWeek: 14,
        pricePaise: 260000,
      },
      {
        key: 'family',
        label: 'Family',
        gramsPerWeek: 400,
        servingsPerWeek: 28,
        pricePaise: 520000,
      },
    ],
    greens: mgGreensFor('immunity-antioxidant'),
    seasonal: true,
    benefits: MG_BENEFITS['immunity-antioxidant'],
  },
  {
    id: 'diabetic-wellness',
    name: 'Diabetic Wellness Pack',
    summary:
      "Fresh greens to add to everyday meals. A food, not a treatment: keep following your doctor's advice.",
    taxRatePct: 0,
    sizes: [
      { key: 'single', label: 'Single', gramsPerWeek: 100, servingsPerWeek: 7, pricePaise: 140000 },
      {
        key: 'couple',
        label: 'Couple',
        gramsPerWeek: 200,
        servingsPerWeek: 14,
        pricePaise: 280000,
      },
      {
        key: 'family',
        label: 'Family',
        gramsPerWeek: 400,
        servingsPerWeek: 28,
        pricePaise: 560000,
      },
    ],
    greens: mgGreensFor('diabetic-wellness'),
    seasonal: true,
    benefits: MG_BENEFITS['diabetic-wellness'],
    benefitsNote: '*A food, not a treatment. Keep following your doctor’s advice.',
  },
  {
    id: 'ultimate-wellness',
    name: 'Ultimate Wellness Box',
    summary: 'The changing box. A wider mix, with different greens through the month.',
    taxRatePct: 0,
    sizes: [
      { key: 'single', label: 'Single', gramsPerWeek: 100, servingsPerWeek: 7, pricePaise: 160000 },
      {
        key: 'couple',
        label: 'Couple',
        gramsPerWeek: 200,
        servingsPerWeek: 14,
        pricePaise: 320000,
      },
      {
        key: 'family',
        label: 'Family',
        gramsPerWeek: 400,
        servingsPerWeek: 28,
        pricePaise: 640000,
      },
    ],
    greens: mgGreensFor('ultimate-wellness'),
    seasonal: true,
    benefits: MG_BENEFITS['ultimate-wellness'],
  },
];
// Dev-only demo photography so the subscription screens show real photos against mocks. In
// production these come from the owner's uploads (admin → Microgreens → photos); here we point at a
// few leafy-greens stock images already used by the mock catalogue, so the layout is exercised with
// pictures as well as with the designed leaf fallback.
const MG_PACK_IMG = {
  'daily-wellness':
    'https://images.pexels.com/photos/4506881/pexels-photo-4506881.jpeg?auto=compress&w=800',
  'immunity-antioxidant':
    'https://images.unsplash.com/photo-1535189487909-a262ad10c165?auto=format&fit=crop&w=800&q=75',
  'diabetic-wellness':
    'https://images.unsplash.com/photo-1645712429486-9ace28487d1c?auto=format&fit=crop&w=800&q=75',
  'ultimate-wellness':
    'https://images.pexels.com/photos/4974688/pexels-photo-4974688.jpeg?auto=compress&w=800',
};
// Five photos per pack, in the owner-requested order: 1 product, 2 packing, 3 dish, then two more
// (another dish + another product). These are LICENSED STOCK PLACEHOLDERS (Pexels/Unsplash, free to
// use) so the rotation is exercised against mocks; in production the owner uploads the real product,
// packing and dish photos per pack via admin → Microgreens. Prod seed has no placeholders.
const px = (id) => `https://images.pexels.com/photos/${id}/pexels-photo-${id}.jpeg?auto=compress&w=800`;
const un = (slug) => `https://images.unsplash.com/photo-${slug}?auto=format&fit=crop&w=800&q=75`;
const MG_PACK_IMAGES = {
  // product, packing, sandwich, salad, product
  'daily-wellness': [
    px(4506881),
    px(15874882),
    px(1600711),
    px(4198015),
    px(32286724),
  ],
  // product, packing, feta salad, grain bowl, product
  'immunity-antioxidant': [
    un('1535189487909-a262ad10c165'),
    px(3296644),
    px(1211887),
    px(3872373),
    px(7214623),
  ],
  // product, packing, salad, veggie bowl, product
  'diabetic-wellness': [
    un('1645712429486-9ace28487d1c'),
    px(5794767),
    'https://images.pexels.com/photos/5938/food-salad-healthy-lunch.jpg?auto=compress&w=800',
    px(1640777),
    px(4506881),
  ],
  // product, packing, grain bowl, sandwich, product
  'ultimate-wellness': [
    px(4974688),
    px(15874882),
    px(3872373),
    px(1600711),
    px(37215213),
  ],
};
const MG_GREEN_IMG = {
  broccoli:
    'https://images.unsplash.com/photo-1645712429486-9ace28487d1c?auto=format&fit=crop&w=800&q=75',
  'pink-radish':
    'https://images.pexels.com/photos/7214623/pexels-photo-7214623.jpeg?auto=compress&w=800',
  'pea-shoots':
    'https://images.pexels.com/photos/32286724/pexels-photo-32286724.jpeg?auto=compress&w=800',
  'red-turnip':
    'https://images.pexels.com/photos/4506881/pexels-photo-4506881.jpeg?auto=compress&w=800',
  sunflower:
    'https://images.pexels.com/photos/37215213/pexels-photo-37215213.jpeg?auto=compress&w=800',
  fenugreek:
    'https://images.unsplash.com/photo-1535189487909-a262ad10c165?auto=format&fit=crop&w=800&q=75',
  // kale left without a photo on purpose, to show the designed leaf fallback alongside the photos.
  beetroot:
    'https://images.pexels.com/photos/32286724/pexels-photo-32286724.jpeg?auto=compress&w=800',
  mustard: 'https://images.pexels.com/photos/4974688/pexels-photo-4974688.jpeg?auto=compress&w=800',
};
for (const p of MG_PLANS) {
  p.image = MG_PACK_IMG[p.id] || null;
  p.images = MG_PACK_IMAGES[p.id] || (p.image ? [p.image] : []);
  for (const g of p.greens) g.image = MG_GREEN_IMG[g.key] || null;
}

const mgPlanView = (p) => ({
  ...p,
  greensProvisional: false,
  nutrition: MG_NUTRITION,
  storage: MG_STORAGE,
  medicineLine: MG_MEDICINE,
});
const MG_DAY = 86400000;
const mgAddDays = (iso, n) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + n * MG_DAY).toISOString().slice(0, 10);
const mgDaysBetween = (from, to) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / MG_DAY);
const mgToday = () => new Date().toISOString().slice(0, 10);
const mgLocked = (d) => mgDaysBetween(mgToday(), d) < MG_SETTINGS.noticeDays;
const mgPerBox = (paise) => Math.round(paise / MG_SETTINGS.boxesTotal);
const mgSchedule = (start) =>
  Array.from({ length: MG_SETTINGS.boxesTotal }, (_, i) => ({
    boxNumber: i + 1,
    deliveryDate: mgAddDays(mgAddDays(start, MG_SETTINGS.leadDays), i * MG_SETTINGS.cadenceDays),
    stage: 'Scheduled',
    orderId: null,
  }));
const PENDING = new Set(['Scheduled', 'Sown', 'Harvested', 'OnWay']);
// R15/M11: minimum waived when a box is delivered today and the add-on switch is on (mock ignores
// the 9 PM cut-off). Mirrors apps/api/src/subscription-store.js addOnWindowOpen.
const mgAddOnWaiver = () =>
  MG_SETTINGS.addOnNoMinimum !== false &&
  (state.subscriptions || []).some(
    (s) =>
      s.status === 'Active' &&
      s.boxes.some((b) => PENDING.has(b.stage) && b.deliveryDate === mgToday()),
  );
const mgStageLabel = (stage) =>
  stage === 'Sown' ? 'Growing' : stage === 'OnWay' ? 'On its way' : stage;
const mgLastDelivery = (s) =>
  s.boxes.length
    ? s.boxes.reduce(
        (mx, b) => (b.deliveryDate > mx ? b.deliveryDate : mx),
        s.boxes[0].deliveryDate,
      )
    : null;
const mgRenewBy = (s) => {
  const last = mgLastDelivery(s);
  return last ? mgAddDays(last, MG_SETTINGS.cadenceDays - MG_SETTINGS.noticeDays) : null;
};
const mgView = (s) => {
  const renewBy = mgRenewBy(s);
  return {
    id: s.id,
    planId: s.planId,
    planName: s.planName,
    sizeKey: s.sizeKey,
    status: s.status,
    pricePaise: s.pricePaise,
    taxRatePct: 0,
    boxesTotal: MG_SETTINGS.boxesTotal,
    boxesLeft: s.boxes.filter((b) => PENDING.has(b.stage)).length,
    nextDeliveryDate:
      s.boxes
        .filter((b) => PENDING.has(b.stage))
        .map((b) => b.deliveryDate)
        .sort()[0] || null,
    renewable: s.status === 'Active' && !!renewBy && mgToday() >= renewBy,
    renewByDate: renewBy,
    skipsUsed: s.skipsUsed,
    pausedAt: s.pausedAt || null,
    feedback: s.feedback ? { rating: s.feedback.rating, at: s.feedback.at } : null,
    boxes: s.boxes.map((b) => ({
      boxNumber: b.boxNumber,
      deliveryDate: b.deliveryDate,
      stage: b.stage,
      stageLabel: mgStageLabel(b.stage),
      orderId: b.orderId,
    })),
    thisWeeksGreens: MG_PLANS.find((p) => p.id === s.planId)?.greens || [],
    greensProvisional: false,
  };
};
let mgSeq = 0;

export async function handle(method, path, body, headers = {}) {
  const res = await route(method, path, body, headers);
  if (method !== 'GET') persist();
  return res;
}

async function route(method, path, body, headers = {}) {
  const [rawPath, qs = ''] = path.split('?');
  const query = Object.fromEntries(new URLSearchParams(qs));
  const p = rawPath.replace(/\/$/, '');
  await new Promise((r) =>
    setTimeout(r, LATENCY_MS[0] + Math.random() * (LATENCY_MS[1] - LATENCY_MS[0])),
  );

  // ---------- AUTH ----------
  if (method === 'POST' && p === '/auth/otp/request') {
    const mobile = String(body?.mobile || '');
    if (!/^[6-9]\d{9}$/.test(mobile))
      return err(422, 'VALIDATION', 'Enter a valid 10-digit Indian mobile number.');
    state.otp = { mobile, attempts: 0, expiresAt: Date.now() + 5 * 60 * 1000 };
    return ok({ ok: true, expiresInSeconds: 300, devOtp: DEV_OTP });
  }
  if (method === 'POST' && p === '/auth/otp/verify') {
    const { mobile, otp } = body || {};
    if (!state.otp || state.otp.mobile !== mobile || Date.now() > state.otp.expiresAt) {
      return err(401, 'OTP_INVALID', 'That code has expired. Request a new one.');
    }
    if (otp !== DEV_OTP) {
      state.otp.attempts += 1;
      if (state.otp.attempts >= 3)
        return err(423, 'OTP_LOCKED', 'Too many attempts. Wait a few minutes and try again.');
      return err(
        401,
        'OTP_INVALID',
        `That code is not right. ${3 - state.otp.attempts} attempts left.`,
      );
    }
    const isNew = !state.customer;
    state.customer = state.customer || {
      id: `cus_${shortId(8)}`,
      mobile,
      name: null,
      createdAt: new Date().toISOString(),
    };
    state.otp = null;
    return ok({
      accessToken: `mock_access_${shortId(12)}`,
      refreshToken: `mock_refresh_${shortId(24)}`,
      customer: { ...state.customer, isNew, hasAddress: state.addresses.length > 0 },
    });
  }
  if (method === 'POST' && p === '/auth/refresh') {
    if (!state.customer || !String(body?.refreshToken || '').startsWith('mock_refresh_')) {
      return err(401, 'REFRESH_INVALID', 'Session expired.');
    }
    return ok({
      accessToken: `mock_access_${shortId(12)}`,
      refreshToken: `mock_refresh_${shortId(24)}`,
      customer: { ...state.customer, hasAddress: state.addresses.length > 0 },
    });
  }
  if (method === 'POST' && p === '/auth/logout') {
    resetMockState();
    return ok({ ok: true });
  }

  // ---------- PUBLIC ----------
  if (method === 'GET' && p === '/communities') {
    return ok({
      communities: COMMUNITIES.map((c) => ({
        id: c.id,
        name: c.name,
        area: c.area,
        blocks: c.blocks,
        deliveryDays: c.deliveryDays,
        // Gate coordinates + radius, for the on-phone "am I in one of these?" check.
        geo: mockGeo(c),
      })),
    });
  }
  if (method === 'GET' && p === '/catalog') {
    return ok({
      categories: CATEGORIES.map(({ id, name, tint, order }) => ({ id, name, tint, order })),
      products: PRODUCTS.map(serialiseProduct),
      generatedAt: new Date().toISOString(),
    });
  }
  if (method === 'GET' && p === '/catalog/search') return ok({ products: searchProducts(query.q) });
  if (method === 'GET' && p.startsWith('/catalog/') && p.endsWith('/knowledge')) {
    const id = p.slice('/catalog/'.length, -'/knowledge'.length);
    if (!PRODUCTS.find((x) => x.id === id)) return err(404, 'NOT_FOUND', 'Product not found');
    return ok({ productId: id, knowledge: MOCK_KNOWLEDGE[id] || null });
  }
  if (method === 'GET' && p.startsWith('/catalog/')) {
    const prod = PRODUCTS.find((x) => x.id === p.slice('/catalog/'.length));
    if (!prod) return err(404, 'NOT_FOUND', 'Product not found');
    return ok({ product: serialiseProduct(prod) });
  }

  // What the app shows for support, whether cash is on offer and up to what order value, and the
  // Home nudges (apps/api routes/support.js). This route did not exist here, so cash on delivery —
  // which the mock's own POST /orders handles — could never be chosen on the checkout screen.
  if (method === 'GET' && p === '/support')
    return ok({
      support: { email: 'support@fooducia.health', phone: null },
      payment: { codEnabled: true, codMaxOrderPaise: money(300000) },
      features: { nudges: { countdown: true, countdownHours: 12, repeatBasket: true } },
    });
  // The offers a shopper can see, with the terms spelled out (apps/api routes/coupons.js and
  // serialize.js couponPublic). Without it the coupon screen listed nothing and the basket's
  // "add ₹X more to qualify" line never appeared.
  if (method === 'GET' && p === '/coupons') {
    const subtotal = Number(query.subtotal) || 0;
    const scope = query.scope === 'SUBSCRIPTION' ? 'SUBSCRIPTION' : 'ORDER';
    const rupees = (n) => `₹${Math.round(n / 100).toLocaleString('en-IN')}`;
    const coupons = COUPONS.filter((c) => (c.appliesTo || 'ORDER') === scope)
      .filter((c) => c.isActive !== false)
      .filter((c) => new Date(c.expiresAt).getTime() > Date.now())
      .filter((c) => !(c.globalCap && c.redeemedCount >= c.globalCap))
      .map((c) => {
        const min = Number(c.minOrderPaise || 0);
        const met = subtotal >= min;
        return {
          code: c.code,
          label: c.label || couponDiscountText(c),
          type: c.type,
          discountText: couponDiscountText(c),
          minOrderPaise: money(min),
          minOrderText: min > 0 ? `Spend ${rupees(min)} to unlock` : 'No minimum',
          unlockText: !met && min > 0 ? `Add ${rupees(min - subtotal)} more to unlock` : null,
          meetsMinimum: met,
          expiresAt: c.expiresAt,
          alreadyUsed: state.redemptions.has(c.code),
        };
      })
      .sort(
        (a, b) =>
          Number(a.alreadyUsed) - Number(b.alreadyUsed) ||
          Number(b.meetsMinimum) - Number(a.meetsMinimum),
      );
    return ok({ coupons });
  }

  // ---------- AUTHENTICATED ----------
  const unauth = requireAuth(headers);
  if (unauth) return unauth;

  // The notification centre (apps/api routes/notifications.js): newest first, at most 50.
  if (p.startsWith('/notifications')) {
    const unread = () => state.notifications.filter((n) => !n.readAt).length;
    const now = new Date().toISOString();
    if (method === 'GET' && p === '/notifications')
      return ok({ notifications: state.notifications.slice(-50).reverse(), unread: unread() });
    if (method === 'GET' && p === '/notifications/unread-count') return ok({ count: unread() });
    if (method === 'POST' && p === '/notifications/read-all') {
      const fresh = state.notifications.filter((n) => !n.readAt);
      fresh.forEach((n) => (n.readAt = now));
      return ok({ ok: true, updated: fresh.length });
    }
    const one = p.match(/^\/notifications\/([^/]+)\/read$/);
    if (method === 'POST' && one) {
      const n = state.notifications.find((x) => x.id === one[1]) || null;
      if (n && !n.readAt) n.readAt = now;
      return ok({ ok: true, notification: n });
    }
  }

  // DPDP consent (21 Nov 2026): the mock customer has already agreed unless MOCK_CONSENT_PENDING.
  if (method === 'GET' && p === '/me/consent') {
    return ok({ required: !!state.consentPending, version: 'privacy-2026-11-21', accepted: null });
  }
  if (method === 'POST' && p === '/me/consent') {
    if (!body?.adult) return err(422, 'ADULT_REQUIRED', 'Fooducia is for people aged 18 or older.');
    state.consentPending = false;
    return ok({ ok: true, required: false });
  }
  // Build List row 2: notification permission + WhatsApp consent (apps/api routes/me.js).
  if (method === 'GET' && p === '/me/contact-prefs') return ok({ prefs: contactView() });
  if (method === 'PUT' && p === '/me/contact-prefs') {
    const NOTIF = ['granted', 'denied', 'not_now'];
    const b = body || {};
    const bad =
      !['signup', 'profile', 'sync'].includes(b.via) ||
      (b.whatsappOptIn !== undefined && typeof b.whatsappOptIn !== 'boolean') ||
      (b.notifications !== undefined && !NOTIF.includes(b.notifications)) ||
      (b.whatsappOptIn === undefined && b.notifications === undefined);
    if (bad) return err(422, 'VALIDATION', 'Nothing to save.');
    const now = new Date().toISOString();
    const o = state.onboarding;
    if (typeof b.whatsappOptIn === 'boolean' && b.whatsappOptIn !== o.whatsappOptIn)
      Object.assign(o, { whatsappOptIn: b.whatsappOptIn, whatsappAt: now });
    if (b.notifications && b.notifications !== o.notifications)
      Object.assign(o, { notifications: b.notifications, notificationsAt: now });
    return ok({ prefs: contactView() });
  }
  // Build List row 25: "Where do you buy vegetables today?", asked once after joining a community.
  if (method === 'GET' && p === '/me/current-source') {
    const cs = state.onboarding.currentSource;
    return ok({
      ask: state.addresses.length > 0 && cs === undefined,
      options: MOCK_CURRENT_SOURCE,
      answer: cs || null,
    });
  }
  if (method === 'POST' && p === '/me/current-source') {
    const a = body?.answer ?? null;
    if (a !== null && !MOCK_CURRENT_SOURCE.some((o) => o.key === a))
      return err(422, 'VALIDATION', 'Please pick one of the answers shown.');
    if (!(state.onboarding.currentSource && a === null)) state.onboarding.currentSource = a;
    if (a === 'OTHER') state.onboarding.currentSourceText = body?.otherText || null;
    return ok({ ok: true, ask: false, answer: state.onboarding.currentSource || null });
  }
  if (method === 'GET' && p === '/me') {
    return ok({
      customer: { ...state.customer, hasAddress: state.addresses.length > 0 },
      walletBalancePaise: money(state.wallet.balancePaise),
      defaultAddress: state.addresses.find((a) => a.isDefault) || null,
      cartCount: state.cart.items.length,
    });
  }
  if (method === 'PATCH' && p === '/me') {
    state.customer = {
      ...state.customer,
      name: body?.name ?? state.customer.name,
      email: body?.email ?? state.customer.email ?? null,
    };
    return ok({ customer: { ...state.customer, hasAddress: state.addresses.length > 0 } });
  }
  if (method === 'GET' && p === '/addresses') return ok({ addresses: state.addresses });
  if (method === 'POST' && p === '/addresses') {
    const { communityId, block, flat, floor, landmark, recipientName, contactNumber, lat, lng } =
      body || {};
    let community = COMMUNITIES.find((c) => c.id === communityId);
    if (!community && typeof lat === 'number' && typeof lng === 'number') {
      community = COMMUNITIES.find((c) => Math.hypot(c.lat - lat, c.lng - lng) < 0.02);
      if (!community)
        return err(422, 'ADDRESS_NOT_SERVICEABLE', "We don't deliver to this location yet.");
    }
    if (!community) return err(422, 'VALIDATION', 'Choose your community.');
    if (!community.blocks.includes(block))
      return err(422, 'VALIDATION', 'Choose your block from the list.');
    if (!flat || String(flat).trim().length < 1)
      return err(422, 'VALIDATION', 'Enter your flat number.');
    const address = {
      id: `adr_${shortId(8)}`,
      communityId: community.id,
      communityName: community.name,
      area: community.area,
      block,
      flat: String(flat).trim(),
      floor: floor || null,
      landmark: landmark || null,
      recipientName: recipientName || state.customer.name || null,
      contactNumber: contactNumber || state.customer.mobile,
      isDefault: state.addresses.length === 0 || !!body?.isDefault,
    };
    if (address.isDefault) state.addresses.forEach((a) => (a.isDefault = false));
    state.addresses.push(address);
    if (recipientName && !state.customer.name) state.customer.name = recipientName;
    return ok({ address }, 201);
  }
  if (method === 'POST' && /^\/addresses\/[^/]+\/default$/.test(p)) {
    const id = p.split('/')[2];
    state.addresses.forEach((a) => (a.isDefault = a.id === id));
    return ok({ addresses: state.addresses });
  }
  // Editing / removing an address, and the "come and deliver here" routes.
  const places = handlePlaces(method, p, body, {
    addresses: state.addresses,
    customer: state.customer,
    communities: COMMUNITIES,
  });
  if (places) return places;

  // ---------- STANDING ORDER ----------
  if (p === '/standing-orders' || p.startsWith('/standing-orders/')) {
    const soView = (so) => {
      if (!so) return { standingOrder: null };
      // Price the standing-order lines without disturbing the real basket (same trick as /quote).
      const kept = state.cart.items;
      let c;
      try {
        state.cart.items = so.items.map((l, i) => ({ id: `so_${i}`, ...l }));
        c = priceCart();
      } finally {
        state.cart.items = kept;
      }
      const today = todayISO();
      const applies = (iso) =>
        so.active !== false &&
        !(so.pausedUntil && iso <= so.pausedUntil) &&
        so.days.includes(weekdayOf(iso));
      let next = null;
      for (let i = 0; i < 14; i += 1) {
        const iso = addDaysISO(today, i);
        if (applies(iso)) {
          next = iso;
          break;
        }
      }
      return {
        standingOrder: {
          items: so.items,
          days: so.days,
          active: so.active !== false,
          pausedUntil: so.pausedUntil || null,
          addressId: so.addressId || null,
          updatedAt: so.updatedAt || null,
        },
        preview: {
          items: c.items.map((x) => ({
            productId: x.productId,
            name: x.name,
            quantity: x.quantity,
            unitPricePaise: x.unitPricePaise,
            lineTotalPaise: x.lineTotalPaise,
          })),
          subtotalPaise: c.subtotalPaise,
          totalPaise: c.totalPaise,
          missing: so.items
            .filter((l) => !c.items.some((x) => x.productId === l.productId))
            .map((l) => l.productId),
        },
        appliesTomorrow: applies(addDaysISO(today, 1)),
        nextDate: next,
      };
    };
    if (method === 'GET' && p === '/standing-orders') return ok(soView(state.standingOrder));
    if (method === 'PUT' && p === '/standing-orders') {
      const items = body?.items || [];
      if (!items.some((l) => PRODUCTS.some((x) => x.id === l.productId)))
        return err(422, 'NO_VALID_ITEMS', 'None of these products are available right now.');
      const prev = state.standingOrder || {};
      const now = new Date().toISOString();
      state.standingOrder = {
        items,
        days: [...new Set(body?.days || [])].sort((a, b) => a - b),
        addressId: body?.addressId ?? prev.addressId ?? null,
        active: true,
        pausedUntil: null,
        createdAt: prev.createdAt || now,
        updatedAt: now,
      };
      return ok(soView(state.standingOrder));
    }
    if (method === 'POST' && p === '/standing-orders/pause') {
      if (!state.standingOrder) return err(404, 'NOT_FOUND', 'There is no standing order to pause.');
      state.standingOrder = {
        ...state.standingOrder,
        active: body?.until ? true : false,
        pausedUntil: body?.until || null,
        updatedAt: new Date().toISOString(),
      };
      return ok(soView(state.standingOrder));
    }
    if (method === 'POST' && p === '/standing-orders/resume') {
      if (!state.standingOrder)
        return err(404, 'NOT_FOUND', 'There is no standing order to resume.');
      state.standingOrder = {
        ...state.standingOrder,
        active: true,
        pausedUntil: null,
        updatedAt: new Date().toISOString(),
      };
      return ok(soView(state.standingOrder));
    }
    if (method === 'DELETE' && p === '/standing-orders') {
      state.standingOrder = null;
      return ok({ standingOrder: null });
    }
  }

  // ---------- CART ----------
  if (method === 'GET' && p === '/cart') {
    // Mock-only aid for looking at a big basket: EXPO_PUBLIC_MOCK_BASKET=55 refills an empty basket
    // with 55 lines.
    const want = Number(process.env.EXPO_PUBLIC_MOCK_BASKET) || 0;
    if (want > 0 && state.cart.items.length === 0) {
      state.cart.items = PRODUCTS.slice(0, want).map((x, i) => ({
        id: `ci_seed_${i}`,
        productId: x.id,
        quantity: Number(x.increment),
        note: null,
      }));
    }
    return ok({ cart: priceCart() });
  }
  if (method === 'POST' && p === '/cart/quote') {
    // As the real API: price these lines, leave the basket alone.
    const kept = state.cart.items;
    let c;
    try {
      state.cart.items = (body?.items || []).map((l, i) => ({ id: `quote_${i}`, ...l }));
      c = priceCart();
    } finally {
      state.cart.items = kept;
    }
    return ok({
      quote: {
        itemCount: c.items.length,
        missing: [],
        subtotalPaise: c.subtotalPaise,
        discountPaise: c.couponDiscountPaise,
        chargesTotalPaise: c.chargesTotalPaise,
        taxPaise: c.taxPaise,
        totalPaise: c.totalPaise,
        minOrderValuePaise: c.minOrderValuePaise,
        meetsMinimum: c.meetsMinimum,
        addOnWaiver: c.addOnWaiver,
        couponError: c.couponError,
        walletBalancePaise: c.walletBalancePaise,
        codAllowed: Number(c.totalPaise) <= 300000,
      },
    });
  }
  if (method === 'PUT' && p === '/cart/items') {
    const { productId, quantity, note } = body || {};
    const prod = PRODUCTS.find((x) => x.id === productId);
    if (!prod) return err(404, 'NOT_FOUND', 'Product not found');
    const qty = Number(quantity);
    const inc = Number(prod.increment);
    if (!(qty >= 0) || Math.abs(Math.round(qty / inc) * inc - qty) > 1e-6) {
      return err(422, 'VALIDATION', `Quantity must be in steps of ${prod.increment}`);
    }
    if (qty > prod.dailyCap)
      return err(
        422,
        'CAP_EXCEEDED',
        `Only ${prod.dailyCap} ${prod.unit.toLowerCase()} available today.`,
      );
    const existing = state.cart.items.find((i) => i.productId === productId);
    if (qty === 0) {
      state.cart.items = state.cart.items.filter((i) => i.productId !== productId);
    } else if (existing) {
      existing.quantity = qty;
      if (note !== undefined) existing.note = note;
    } else {
      state.cart.items.push({
        id: `ci_${shortId(8)}`,
        productId,
        quantity: qty,
        note: note || null,
      });
    }
    return ok({ cart: priceCart() });
  }
  if (method === 'DELETE' && p.startsWith('/cart/items/')) {
    const id = p.slice('/cart/items/'.length);
    state.cart.items = state.cart.items.filter((i) => i.id !== id && i.productId !== id);
    return ok({ cart: priceCart() });
  }
  if (method === 'POST' && p === '/cart/coupon') {
    const cart = priceCart();
    const res = validateCoupon(body?.code, Number(cart.subtotalPaise));
    if (res.status) return res;
    state.cart.couponCode = res.coupon.code;
    return ok({ cart: priceCart() });
  }
  if (method === 'DELETE' && p === '/cart/coupon') {
    state.cart.couponCode = null;
    return ok({ cart: priceCart() });
  }

  // ---------- WINDOWS ----------
  if (method === 'GET' && p === '/delivery-windows') {
    const addr =
      state.addresses.find((a) => a.id === query.addressId) ||
      state.addresses.find((a) => a.isDefault);
    const from = query.date || todayISO();
    return ok({ windows: windowsFor(addr?.communityId, from) });
  }

  // ---------- ORDERS ----------
  if (method === 'POST' && p === '/orders') {
    const { addressId, deliveryDate, window, couponCode, useWallet, deliveryNote } = body || {};
    const cod = body?.paymentMethod === 'COD';
    const cart = priceCart();
    if (cart.items.length === 0) return err(422, 'CART_EMPTY', 'Your basket is empty.');
    if (!cart.meetsMinimum)
      return err(422, 'MIN_ORDER_NOT_MET', 'Minimum order value is ₹500.', {
        minOrderPaise: money(MIN_ORDER_VALUE_PAISE),
      });
    const address = state.addresses.find((a) => a.id === addressId);
    if (!address) return err(422, 'VALIDATION', 'Choose a delivery address.');
    const win = windowsFor(address.communityId, todayISO()).find(
      (w) => w.date === deliveryDate && w.window === window,
    );
    if (!win) return err(422, 'VALIDATION', 'Choose a delivery window.');
    if (!win.isOpen) {
      const next = windowsFor(address.communityId, todayISO()).find((w) => w.isOpen);
      return err(409, 'ORDER_CUTOFF_PASSED', 'Orders for that window have closed.', {
        nextAvailable: next || null,
      });
    }
    const subtotal = Number(cart.subtotalPaise);
    let discount = 0;
    const code = couponCode || state.cart.couponCode;
    // A free-item code adds its gift to the order as a ₹0 line marked `free`, as the server does —
    // it is packed and delivered, and a reorder must not charge for it.
    let freeLine = null;
    if (code) {
      const res = evaluateCoupon(code, subtotal);
      if (res.status) return res;
      discount = res.discountPaise;
      freeLine = res.freeLine;
      state.redemptions.add(res.coupon.code);
      res.coupon.redeemedCount += 1;
    }
    const gift = freeLine && PRODUCTS.find((x) => x.id === freeLine.productId);
    const orderItems = gift
      ? [
          ...cart.items,
          pricedLine(gift, freeLine.quantity, { note: `Free with ${code}`, free: true }),
        ]
      : cart.items;
    const key = `${address.communityId}|${deliveryDate}|${window}`;
    state.windows.set(key, (state.windows.get(key) || 0) + 1);
    const delivery = DELIVERY_CHARGE_PAISE;
    const payable = Math.max(0, subtotal - discount + delivery);
    let walletApplied = 0;
    const id = `ord_${shortId(10)}`;
    const orderNumber = `F2F-${shortId(6)}`;
    if (!cod && useWallet && state.wallet.balancePaise > 0) {
      walletApplied = Math.min(state.wallet.balancePaise, payable);
      if (walletApplied > 0)
        ledgerPush('DEBIT', walletApplied, 'ORDER', orderNumber, `Order ${orderNumber}`);
    }
    const gatewayAmount = cod ? 0 : payable - walletApplied;
    const now = new Date().toISOString();
    const order = {
      id,
      orderNumber,
      status: gatewayAmount > 0 ? 'PENDING_PAYMENT' : 'CONFIRMED',
      items: orderItems,
      subtotal,
      discount,
      delivery,
      total: payable,
      walletApplied,
      gatewayAmount,
      paymentMethod: cod ? 'COD' : 'PREPAID',
      couponCode: code || null,
      deliveryDate,
      window,
      deliveryNote: deliveryNote || null,
      handover: body?.handover === 'DOOR' && body?.paymentMethod !== 'COD' ? 'DOOR' : 'HAND',
      address,
      createdAt: now,
      timeline: [{ status: gatewayAmount > 0 ? 'PENDING_PAYMENT' : 'CONFIRMED', at: now }],
    };
    state.orders.unshift(order);
    state.cart = { items: [], couponCode: null };
    if (order.status === 'CONFIRMED') notifyPlaced(order);
    let paymentIntent = null;
    if (gatewayAmount > 0) {
      const payId = `pay_${shortId(10)}`;
      order.paymentId = payId;
      state.payments[payId] = {
        id: payId,
        purpose: 'ORDER',
        orderId: id,
        amountPaise: gatewayAmount,
        status: 'CREATED',
        razorpayOrderId: `order_${shortId(14)}`,
      };
      paymentIntent = {
        paymentId: payId,
        razorpayOrderId: state.payments[payId].razorpayOrderId,
        amountPaise: money(gatewayAmount),
        description: `Order ${orderNumber}`,
      };
    }
    return ok({ order: serialiseOrder(order), paymentIntent }, 201);
  }
  if (method === 'GET' && p === '/orders')
    // PAYMENT_FAILED is left out, exactly as the real API does (apps/api/src/routes/customer-orders.js).
    // The mock exists so the app behaves identically offline; a mock that shows an order the server
    // hides is worse than no mock, because the bug it invents gets reported against the real thing.
    return ok({
      orders: state.orders.filter((o) => o.status !== 'PAYMENT_FAILED').map(serialiseOrder),
      nextCursor: null,
    });
  if (method === 'GET' && /^\/orders\/[^/]+$/.test(p)) {
    const o = state.orders.find((x) => x.id === p.split('/')[2]);
    if (!o) return err(404, 'NOT_FOUND', 'Order not found');
    return ok({ order: serialiseOrder(o) });
  }
  // Items added to an order that is still CONFIRMED (apps/api routes/customer-orders.js). A cash
  // order just grows; a prepaid one hands back a payment for the difference, and the lines attach
  // when that payment is captured — or, if the order has moved on by then, the money goes to the
  // wallet (see /payments/verify). The order now says `canAddItems`, so the route has to exist.
  if (method === 'POST' && /^\/orders\/[^/]+\/add-items$/.test(p)) {
    const o = state.orders.find((x) => x.id === p.split('/')[2]);
    if (!o) return err(404, 'NOT_FOUND', 'Order not found');
    if (o.status !== 'CONFIRMED')
      return err(409, 'NOT_EDITABLE', 'This order is already being prepared and can’t be edited.');
    const lines = (body?.items || []).map((l) => {
      const prod = PRODUCTS.find((x) => x.id === l.productId);
      return prod && Number(l.quantity) > 0 ? pricedLine(prod, l.quantity) : null;
    });
    if (lines.includes(null))
      return err(409, 'UNAVAILABLE', 'One of those items is no longer available.');
    const delta = lines.reduce((sum, l) => sum + Number(l.lineTotalPaise), 0);
    if (delta <= 0) return err(422, 'NOTHING_TO_ADD', 'Add at least one item.');
    if (o.paymentMethod === 'COD') {
      applyAddition(o, lines, 0);
      return ok({ order: serialiseOrder(o), addedPaise: money(delta), paymentIntent: null });
    }
    const payId = `pay_${shortId(10)}`;
    state.payments[payId] = {
      id: payId,
      purpose: 'ORDER_ADDITION',
      orderId: o.id,
      amountPaise: delta,
      status: 'CREATED',
      razorpayOrderId: `order_${shortId(14)}`,
    };
    o.pendingAddition = { paymentId: payId, lines };
    return ok({
      order: serialiseOrder(o),
      addedPaise: money(delta),
      paymentIntent: {
        paymentId: payId,
        razorpayOrderId: state.payments[payId].razorpayOrderId,
        amountPaise: money(delta),
        description: `Add to ${o.orderNumber}`,
      },
    });
  }
  // WP-2: take items off before the cut-off (apps/api routes/customer-orders.js /remove-items).
  // The mock keeps it to cash orders; the server also refunds wallet-paid ones.
  if (method === 'POST' && /^\/orders\/[^/]+\/remove-items$/.test(p)) {
    const o = state.orders.find((x) => x.id === p.split('/')[2]);
    if (!o) return err(404, 'NOT_FOUND', 'Order not found');
    if (o.status !== 'CONFIRMED')
      return err(409, 'NOT_EDITABLE', 'This order is already being prepared and can’t be changed.');
    const drop = new Set(
      (body?.items || []).filter((l) => !(Number(l.quantity) > 0)).map((l) => l.productId),
    );
    const keep = o.items.filter((l) => !drop.has(l.productId));
    if (!keep.length)
      return err(422, 'WOULD_EMPTY', 'That would leave nothing in the order — cancel it instead.');
    const delta = o.items
      .filter((l) => drop.has(l.productId))
      .reduce((sum, l) => sum + Number(l.lineTotalPaise), 0);
    if (delta <= 0) return err(422, 'NOTHING_TO_REMOVE', 'Choose an item to remove.');
    if (o.paymentMethod !== 'COD')
      return err(
        409,
        'CANCEL_AND_REORDER',
        'This order was paid online, so items can’t be taken off it. Cancel it and order again — both are free until the cut-off.',
      );
    o.items = keep;
    o.subtotal -= delta;
    o.total -= delta;
    return ok({ order: serialiseOrder(o), removedPaise: money(delta), refundedPaise: '0' });
  }
  if (method === 'POST' && /^\/orders\/[^/]+\/cancel$/.test(p)) {
    const o = state.orders.find((x) => x.id === p.split('/')[2]);
    if (!o) return err(404, 'NOT_FOUND', 'Order not found');
    // The server's answer says which of the two happened (apps/api routes/customer-orders.js):
    // cancelled outright, or — from the packing bench on — a REQUEST the team has to approve.
    if (['PACKING', 'OUT_FOR_DELIVERY'].includes(o.status)) {
      if (!o.cancelRequested) {
        o.cancelRequested = true;
        o.cancelReason = body?.reason || null;
        o.timeline.push({ status: 'CANCEL_REQUESTED', at: new Date().toISOString() });
      }
      return ok({ order: serialiseOrder(o), cancelled: false, requested: true });
    }
    if (!['CONFIRMED', 'PENDING_PAYMENT'].includes(o.status))
      return err(409, 'CANNOT_CANCEL', 'This order can no longer be cancelled.');
    const paid = state.payments[o.paymentId]?.status === 'CAPTURED' ? o.gatewayAmount : 0;
    o.status = 'CANCELLED';
    o.timeline.push({ status: 'CANCELLED', at: new Date().toISOString() });
    if (o.walletApplied > 0)
      ledgerPush('CREDIT', o.walletApplied, 'REFUND', o.orderNumber, `Refund for ${o.orderNumber}`);
    if (o.couponCode) state.redemptions.delete(o.couponCode);
    const refundPaise = o.walletApplied + paid;
    notify(
      'ORDER_CANCELLED',
      'Order cancelled',
      `${o.orderNumber} was cancelled before packing.${
        refundPaise ? ` ₹${Math.round(refundPaise / 100)} will be refunded.` : ''
      }`,
      { orderId: o.id, orderNumber: o.orderNumber, refundPaise },
    );
    return ok({ order: serialiseOrder(o), cancelled: true, requested: false });
  }

  // ---------- WALLET ----------
  if (method === 'GET' && p === '/wallet') {
    return ok({
      balancePaise: money(state.wallet.balancePaise),
      ledger: state.wallet.ledger,
      nextCursor: null,
      denominationsPaise: TOPUP_DENOMINATIONS_PAISE.map(money),
    });
  }
  if (method === 'POST' && p === '/wallet/topup') {
    const amount = Number(body?.amountPaise);
    if (!TOPUP_DENOMINATIONS_PAISE.includes(amount))
      return err(422, 'VALIDATION', 'Choose one of the top-up amounts.');
    const payId = `pay_${shortId(10)}`;
    state.payments[payId] = {
      id: payId,
      purpose: 'TOPUP',
      amountPaise: amount,
      status: 'CREATED',
      razorpayOrderId: `order_${shortId(14)}`,
    };
    return ok(
      {
        paymentIntent: {
          paymentId: payId,
          razorpayOrderId: state.payments[payId].razorpayOrderId,
          amountPaise: money(amount),
          description: 'Wallet top-up',
        },
      },
      201,
    );
  }
  // Like the server's /payments/release with no gateway: nothing can have been paid, so release.
  if (method === 'POST' && p === '/payments/release') {
    const pay = state.payments[body?.paymentId];
    if (!pay) return err(404, 'NOT_FOUND', 'Payment not found');
    if (pay.status === 'CAPTURED') return ok({ released: false, status: 'CAPTURED' });
    if (pay.status !== 'FAILED') {
      pay.status = 'FAILED';
      const o = pay.purpose === 'ORDER' ? state.orders.find((x) => x.id === pay.orderId) : null;
      if (o && o.status === 'PENDING_PAYMENT') {
        o.status = 'PAYMENT_FAILED';
        o.timeline.push({ status: 'PAYMENT_FAILED', at: new Date().toISOString() });
        if (o.walletApplied > 0)
          ledgerPush(
            'CREDIT',
            o.walletApplied,
            'REFUND',
            o.orderNumber,
            'Payment abandoned, wallet returned',
          );
        if (o.couponCode) state.redemptions.delete(o.couponCode);
      }
    }
    return ok({
      released: true,
      status: 'FAILED',
      walletBalancePaise: money(state.wallet.balancePaise),
    });
  }
  if (method === 'POST' && p === '/payments/verify') {
    // Advisory in production. In the mock it also plays the role of the webhook so the flow completes.
    const { paymentId, razorpayPaymentId, success } = body || {};
    const pay = state.payments[paymentId];
    if (!pay) return err(404, 'NOT_FOUND', 'Payment not found');
    // Like the server (apps/api routes/wallet.js alreadyCaptured): a repeat says everything the
    // first answer did — the balance for a top-up, the order for an order's payment, and for money
    // that arrived too late `orphaned` with the balance — so the app never has to guess.
    if (pay.status === 'CAPTURED') {
      const paidFor = state.orders.find((x) => x.id === pay.orderId);
      return ok({
        status: 'CAPTURED',
        duplicate: true,
        ...(paidFor ? { order: serialiseOrder(paidFor) } : {}),
        ...(pay.orphan ? { orphaned: true } : {}),
        ...(pay.purpose === 'TOPUP' || pay.orphan
          ? { walletBalancePaise: money(state.wallet.balancePaise) }
          : {}),
      });
    }
    if (success === false) {
      pay.status = 'FAILED';
      if (pay.purpose === 'ORDER') {
        const o = state.orders.find((x) => x.id === pay.orderId);
        if (o && o.status === 'PENDING_PAYMENT') {
          o.status = 'PAYMENT_FAILED';
          o.timeline.push({ status: 'PAYMENT_FAILED', at: new Date().toISOString() });
          if (o.walletApplied > 0)
            ledgerPush(
              'CREDIT',
              o.walletApplied,
              'REFUND',
              o.orderNumber,
              'Payment abandoned, wallet returned',
            );
          if (o.couponCode) state.redemptions.delete(o.couponCode);
        }
      }
      return ok({ status: 'FAILED' });
    }
    pay.status = 'CAPTURED';
    pay.razorpayPaymentId = razorpayPaymentId || `pay_rzp_${shortId(10)}`;
    if (pay.purpose === 'TOPUP') {
      ledgerPush('CREDIT', pay.amountPaise, 'TOPUP', pay.razorpayPaymentId, 'Wallet top-up');
      return ok({ status: 'CAPTURED', walletBalancePaise: money(state.wallet.balancePaise) });
    }
    if (pay.purpose === 'SUBSCRIPTION') {
      const meta = pay.meta || {};
      // A size UPGRADE applies the new size now the difference is paid (R7). Mirrors capture.js.
      if (meta.changeSizeSubscriptionId) {
        const sub = (state.subscriptions || []).find((x) => x.id === meta.changeSizeSubscriptionId);
        if (!sub) {
          pay.orphan = true;
          ledgerPush(
            'CREDIT',
            pay.amountPaise,
            'REFUND',
            `subscription:${pay.id}`,
            'Microgreens size change could not be applied — returned to your wallet',
          );
          return ok({
            status: 'CAPTURED',
            orphaned: true,
            walletBalancePaise: money(state.wallet.balancePaise),
          });
        }
        const plan = MG_PLANS.find((x) => x.id === sub.planId);
        const size = plan?.sizes.find((s) => s.key === meta.sizeKey);
        if (size) {
          sub.sizeKey = size.key;
          sub.pricePaise = size.pricePaise;
        }
        pay.subscriptionId = sub.id;
        return ok({ status: 'CAPTURED', subscription: mgView(sub) });
      }
      // A renewal payment EXTENDS the existing subscription with next month's boxes (M9); a first
      // payment creates one. Mirrors apps/api/src/lib/capture.js.
      if (meta.renewSubscriptionId) {
        const sub = (state.subscriptions || []).find((x) => x.id === meta.renewSubscriptionId);
        if (!sub) {
          pay.orphan = true;
          ledgerPush(
            'CREDIT',
            pay.amountPaise,
            'REFUND',
            `subscription:${pay.id}`,
            'Microgreens renewal could not be applied — returned to your wallet',
          );
          return ok({
            status: 'CAPTURED',
            orphaned: true,
            walletBalancePaise: money(state.wallet.balancePaise),
          });
        }
        const last = mgLastDelivery(sub);
        const continuity = mgAddDays(last, MG_SETTINGS.cadenceDays);
        const grown = mgAddDays(mgToday(), MG_SETTINGS.leadDays);
        const start = continuity >= grown ? continuity : grown;
        const lastNo = sub.boxes.reduce((mx, b) => Math.max(mx, b.boxNumber), 0);
        for (let i = 0; i < MG_SETTINGS.boxesTotal; i += 1)
          sub.boxes.push({
            boxNumber: lastNo + 1 + i,
            deliveryDate: mgAddDays(start, i * MG_SETTINGS.cadenceDays),
            stage: 'Scheduled',
            orderId: null,
          });
        sub.status = 'Active';
        pay.subscriptionId = sub.id;
        return ok({ status: 'CAPTURED', subscription: mgView(sub) });
      }
      const plan = MG_PLANS.find((x) => x.id === meta.planId);
      const size = plan?.sizes.find((s) => s.key === meta.sizeKey);
      if (!plan || !size) {
        // Enrolment detail lost — keep the money safe in the wallet, like the server's orphan path.
        pay.orphan = true;
        ledgerPush(
          'CREDIT',
          pay.amountPaise,
          'REFUND',
          `subscription:${pay.id}`,
          'Microgreens payment could not start the subscription — returned to your wallet',
        );
        return ok({
          status: 'CAPTURED',
          orphaned: true,
          walletBalancePaise: money(state.wallet.balancePaise),
        });
      }
      const sub = {
        id: `sub_mock_${++mgSeq}`,
        planId: plan.id,
        planName: plan.name,
        sizeKey: size.key,
        pricePaise: size.pricePaise,
        paidPaise: pay.amountPaise, // the first month as charged — less any R16 coupon
        status: 'Active',
        skipsUsed: 0,
        pausedAt: null,
        boxes: mgSchedule(mgToday()),
        feedback: null,
      };
      // R16: a used subscription coupon can't be used again (mirrors redeemCoupon on capture).
      if (meta.couponCode) state.redemptions.add(meta.couponCode);
      (state.subscriptions ||= []).unshift(sub);
      pay.subscriptionId = sub.id;
      return ok({ status: 'CAPTURED', subscription: mgView(sub) });
    }
    const o = state.orders.find((x) => x.id === pay.orderId);
    // Money that can no longer buy what it was paid for. The server never swallows it: the capture
    // is recorded as orphaned, the amount goes to the wallet, and the answer says so (apps/api
    // lib/capture.js). The mock used to answer "CAPTURED" with the dead order and nothing else,
    // which the app showed as "Order confirmed".
    const orphan = (ref, note) => {
      pay.orphan = true;
      ledgerPush('CREDIT', pay.amountPaise, 'REFUND', ref, note);
      return ok({
        status: 'CAPTURED',
        orphaned: true,
        order: o ? serialiseOrder(o) : null,
        walletBalancePaise: money(state.wallet.balancePaise),
      });
    };
    if (pay.purpose === 'ORDER_ADDITION') {
      // The lines attach only if the order can still take them and this is the addition it is
      // waiting for — otherwise it was cancelled or packed while the payment sheet was open.
      const pend = o?.pendingAddition;
      const ref = o?.orderNumber || pay.orderId;
      if (!o || o.status !== 'CONFIRMED' || !pend || pend.paymentId !== pay.id)
        return orphan(
          `${ref}:addition:${pay.id}`,
          `Payment for items added to ${ref} could not be applied — returned to wallet`,
        );
      applyAddition(o, pend.lines, pay.amountPaise);
      return ok({ status: 'CAPTURED', order: serialiseOrder(o) });
    }
    if (o && o.status !== 'PENDING_PAYMENT')
      return orphan(
        `${o.orderNumber}:gateway`,
        `Payment received after ${o.orderNumber} was ${o.status.toLowerCase().replace('_', ' ')} — returned to wallet`,
      );
    if (o) {
      o.status = 'CONFIRMED';
      o.timeline.push({ status: 'CONFIRMED', at: new Date().toISOString() });
      notifyPlaced(o);
    }
    return ok({ status: 'CAPTURED', order: o ? serialiseOrder(o) : null });
  }
  if (method === 'POST' && p === '/devices') return ok({ ok: true });

  // growth (17 Nov 2026 review) — invites, codes, waitlist, ratings. In-memory only.
  const growth = handleGrowth(method, p, query, body);
  if (growth) return growth;

  // community leaderboard — its own file too
  const board = handleLeaderboard(method, p, body, state);
  if (board) return board;
  // Rapture7 rows 9, 10, 22: second-order offer, reminder mute, tomorrow's basket
  const nudges = handleNudges(method, p, query, body, state);
  if (nudges) return nudges;

  // meal tracking — its own file, it is a small world of its own
  const meals = handleMeals(method, p, query, body);
  if (meals) return meals;

  return err(404, 'NOT_FOUND', `No mock route for ${method} ${p}`);
}

const growthState = {
  inviteCode: 'NBDEMO42',
  waitlist: [
    { id: 'wl_demo1', name: 'Honer Aquantis', area: 'Nallagandla', waiting: 6 },
    { id: 'wl_demo2', name: 'Vivantis', area: 'Nallagandla', waiting: 11 },
    { id: 'wl_demo3', name: 'Muppa Melody', area: 'Nallagandla', waiting: 3 },
  ],
  joined: new Set(),
  reviews: {},
};
const HEARD = [
  ['COUNTER', 'A Fooducia stall in my community'],
  ['WHATSAPP', 'The Fooducia WhatsApp channel'],
  ['NEIGHBOUR', 'A neighbour or friend'],
  ['RESIDENT_GROUP', 'My residents’ group'],
  ['SOCIAL_AD', 'An Instagram or Facebook ad'],
  ['OTHER', 'Somewhere else'],
];
const REVIEW_TAGS = [
  'Fresh',
  'On time',
  'Well packed',
  'Good value',
  'Not fresh',
  'Late',
  'Missing item',
  'Damaged',
];

function handleGrowth(method, p, query, body) {
  const wl = (w) => ({
    ...w,
    waiting: w.waiting + (growthState.joined.has(w.id) ? 1 : 0),
    joined: growthState.joined.has(w.id),
    threshold: 20,
    status: w.status || 'WAITLIST',
    mine: !!w.mine,
  });
  // account deletion with a 60-day grace period (mirrors apps/api/src/routes/me.js)
  if (p === '/me/deletion' && method === 'GET') {
    const busy = state.orders.filter((o) =>
      ['PENDING_PAYMENT', 'CONFIRMED', 'PACKING', 'OUT_FOR_DELIVERY'].includes(o.status),
    );
    return ok({
      graceDays: 60,
      canDelete: busy.length === 0,
      ordersInProgress: busy.map((o) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        status: o.status,
        cashDue: false,
      })),
      walletBalancePaise: money(state.wallet.balancePaise),
      scheduled: null,
    });
  }
  if (p === '/me/deletion/request' && method === 'POST') {
    const busy = state.orders.some((o) =>
      ['PENDING_PAYMENT', 'CONFIRMED', 'PACKING', 'OUT_FOR_DELIVERY'].includes(o.status),
    );
    if (busy)
      return err(
        409,
        'ORDERS_IN_PROGRESS',
        'An order is still in progress. You can delete your account once it is delivered (or cancelled).',
      );
    return ok({ ok: true, expiresInSeconds: 300, devOtp: DEV_OTP });
  }
  if (p === '/me/deletion/confirm' && method === 'POST') {
    if (String(body?.otp) !== DEV_OTP) return err(401, 'OTP_INVALID', 'That code is not right.');
    return ok({
      ok: true,
      graceDays: 60,
      scheduled: true,
      deleteAfter: new Date(Date.now() + 60 * 864e5).toISOString(),
      deletedNow: false,
      walletBalancePaise: '0',
    });
  }
  if (method === 'GET' && p === '/growth/invite') {
    const code = growthState.inviteCode;
    const link = `https://fooducia.health/join?code=${code}`;
    return ok({
      enabled: true,
      code,
      link,
      rewardPaise: '3000',
      welcomePaise: '0',
      joined: 0,
      rewarded: 0,
      earnedPaise: '0',
      shareText: `I order my vegetables from Fooducia. Use my code ${code} on your first order. ${link}`,
      howItWorks:
        'Share your code. When a neighbour’s first order is delivered, ₹30 lands in your Fooducia wallet.',
    });
  }
  // Tracking brief: install referrer and client events are accepted and dropped in mock mode.
  if (method === 'POST' && p === '/growth/install-source') return ok({ ok: true, recorded: true });
  if (method === 'POST' && p === '/events') return ok({ ok: true });
  if (method === 'POST' && p === '/growth/check-code') {
    const code = String(body?.code || '')
      .trim()
      .toUpperCase();
    if (!code) return ok({ ok: true, kind: null, message: null });
    if (code === growthState.inviteCode)
      return err(
        422,
        'BAD_CODE',
        'That’s your own invite code — share it with a neighbour instead.',
      );
    // A neighbour's mobile number (iPhone has no install referrer): always the same neutral answer.
    if (/^[6-9]\d{9}$/.test(code))
      return ok({
        ok: true,
        neutral: true,
        kind: 'NEIGHBOUR_NUMBER',
        message:
          'Thanks — if your neighbour is on Fooducia, they will be thanked once your first order arrives.',
      });
    if (/^NB[A-Z0-9]{6}$/.test(code))
      return ok({
        ok: true,
        kind: 'INVITE',
        message:
          'Invite code added — your neighbour will be thanked once your first order arrives.',
      });
    if (/^[A-Z0-9]{3,12}$/.test(code))
      return ok({
        ok: true,
        kind: 'PROMOTER',
        message: 'Thanks! The stall will be credited for helping you.',
      });
    return err(422, 'BAD_CODE', 'That code isn’t recognised. Check it, or leave it empty.');
  }
  if (method === 'GET' && p === '/growth/first-order') {
    const first = state.orders.length === 0;
    return ok({
      isFirstOrder: first,
      askHeardFrom: first,
      required: true,
      options: HEARD.filter(([key]) => key !== 'SOCIAL').map(([key, label]) => ({ key, label })),
    });
  }
  if (method === 'GET' && p === '/growth/waitlist') {
    const q = String(query.q || '').toLowerCase();
    return ok({
      waitlist: growthState.waitlist
        .filter((w) => !q || `${w.name} ${w.area}`.toLowerCase().includes(q))
        .map(wl),
      threshold: 20,
      message:
        'When 20 households from a community are waiting, we plan our next opening there. Invite your neighbours to get there sooner.',
    });
  }
  let m = p.match(/^\/growth\/waitlist\/([^/]+)\/join$/);
  if (m && (method === 'POST' || method === 'DELETE')) {
    const w = growthState.waitlist.find((x) => x.id === m[1]);
    if (!w) return err(404, 'NOT_FOUND', 'That community isn’t on our list.');
    if (method === 'POST') growthState.joined.add(w.id);
    else growthState.joined.delete(w.id);
    return ok({ community: wl(w) });
  }
  if (method === 'POST' && p === '/growth/community-requests') {
    const name = String(body?.name || '').trim();
    if (name.length < 3) return err(422, 'VALIDATION', 'Enter the community’s name.');
    const w = {
      id: `wl_${shortId(6)}`,
      name,
      area: body?.area || null,
      waiting: 0,
      status: 'REQUESTED',
      mine: true,
    };
    growthState.waitlist.unshift(w);
    growthState.joined.add(w.id);
    return ok({ community: wl(w), existing: false });
  }
  m = p.match(/^\/orders\/([^/]+)\/review$/);
  if (m) {
    const o = state.orders.find((x) => x.id === m[1]);
    if (!o) return err(404, 'NOT_FOUND', 'Order not found');
    if (method === 'GET')
      return ok({
        review: growthState.reviews[o.id] || null,
        canReview: o.status === 'DELIVERED',
        tags: REVIEW_TAGS,
      });
    if (method === 'PUT') {
      if (o.status !== 'DELIVERED')
        return err(409, 'NOT_DELIVERED', 'You can rate an order once it has been delivered.');
      growthState.reviews[o.id] = {
        rating: body.rating,
        comment: body.comment || null,
        tags: body.tags || [],
        at: new Date().toISOString(),
        reply: null,
        repliedAt: null,
      };
      return ok({ review: growthState.reviews[o.id] });
    }
  }

  // ---------- MICROGREENS SUBSCRIPTIONS ----------
  const subsAll = (state.subscriptions ||= []);
  // R20 capacity: closed when the active-subscription cap is reached (daily cap not modelled in the mock).
  const mgCapacityOpen = () =>
    !(
      MG_SETTINGS.capActive > 0 &&
      subsAll.filter((s) => s.status === 'Active').length >= MG_SETTINGS.capActive
    );
  if (method === 'GET' && p === '/subscriptions/plans')
    return ok({ plans: MG_PLANS.map(mgPlanView), capacity: { open: mgCapacityOpen() } });
  m = p.match(/^\/subscriptions\/plans\/([^/]+)$/);
  if (method === 'GET' && m) {
    const plan = MG_PLANS.find((x) => x.id === m[1]);
    if (!plan) return err(404, 'NOT_FOUND', 'Pack not found.');
    // M5: mirror the real API's schedule preview so Review can state the dates before payment.
    const schedBoxes = mgSchedule(mgToday());
    const schedule = {
      leadDays: MG_SETTINGS.leadDays,
      cadenceDays: MG_SETTINGS.cadenceDays,
      boxes: MG_SETTINGS.boxesTotal,
      firstDate: schedBoxes[0].deliveryDate,
      dates: schedBoxes.map((b) => b.deliveryDate),
    };
    return ok({ plan: { ...mgPlanView(plan), schedule } });
  }
  const subs = subsAll;
  if (method === 'GET' && p === '/subscriptions/mine')
    return ok({ subscriptions: subs.map(mgView) });
  if (method === 'POST' && p === '/subscriptions') {
    const plan = MG_PLANS.find((x) => x.id === body?.planId);
    if (!plan) return err(422, 'PLAN_NOT_FOUND', 'Unknown pack.');
    const size = plan.sizes.find((s) => s.key === body?.sizeKey);
    if (!size) return err(422, 'SIZE_NOT_FOUND', 'Choose a size.');
    // R20: at capacity, record interest instead of taking money.
    if (!mgCapacityOpen()) return ok({ waitlisted: true, reason: 'ACTIVE_FULL' });
    // R16: an optional subscription-only coupon comes off the first month. Refuse a cart-scope code,
    // a free month, or anything validateCoupon rejects — the mirror of the server's enrol.
    let amountPaise = size.pricePaise;
    let couponCode = null;
    if (body?.couponCode) {
      const vc = validateCoupon(body.couponCode, amountPaise);
      if (vc.status) return { status: vc.status, body: vc.body };
      if ((vc.coupon.appliesTo || 'ORDER') !== 'SUBSCRIPTION')
        return err(422, 'COUPON_WRONG_SCOPE', 'This code is only for a microgreens subscription.');
      const disc = couponDiscount(vc.coupon, amountPaise);
      if (disc >= amountPaise)
        return err(
          422,
          'COUPON_FREE_UNSUPPORTED',
          'A free month isn’t supported yet — try a different code.',
        );
      amountPaise -= disc;
      couponCode = vc.coupon.code;
    }
    // Mirrors the server (apps/api/src/routes/subscriptions.js): enrol mints a payment intent and
    // creates NOTHING — the subscription is created only when the money is captured, by
    // /payments/verify below (which also plays the webhook here).
    const payId = `pay_${shortId(10)}`;
    state.payments[payId] = {
      id: payId,
      purpose: 'SUBSCRIPTION',
      amountPaise,
      status: 'CREATED',
      razorpayOrderId: `order_${shortId(14)}`,
      meta: { planId: plan.id, sizeKey: size.key, ...(couponCode ? { couponCode } : {}) },
    };
    return ok(
      {
        paymentIntent: {
          paymentId: payId,
          razorpayOrderId: state.payments[payId].razorpayOrderId,
          amountPaise: money(amountPaise),
          description: `${plan.name} — first month`,
        },
      },
      201,
    );
  }
  m = p.match(/^\/subscriptions\/([^/]+)\/renew$/);
  if (method === 'POST' && m) {
    const sub = subs.find((x) => x.id === m[1]);
    if (!sub) return err(404, 'NOT_FOUND', 'Subscription not found.');
    if (sub.status !== 'Active' || !mgView(sub).renewable)
      return err(409, 'NOT_RENEWABLE', 'This subscription is not ready to renew yet.');
    const plan = MG_PLANS.find((x) => x.id === sub.planId);
    const size = plan?.sizes.find((s) => s.key === sub.sizeKey);
    if (!plan || !size)
      return err(422, 'PLAN_NOT_FOUND', 'That pack is no longer available to renew.');
    const payId = `pay_${shortId(10)}`;
    state.payments[payId] = {
      id: payId,
      purpose: 'SUBSCRIPTION',
      amountPaise: size.pricePaise,
      status: 'CREATED',
      razorpayOrderId: `order_${shortId(14)}`,
      meta: { renewSubscriptionId: sub.id, planId: plan.id, sizeKey: size.key },
    };
    return ok(
      {
        paymentIntent: {
          paymentId: payId,
          razorpayOrderId: state.payments[payId].razorpayOrderId,
          amountPaise: money(size.pricePaise),
          description: `${plan.name} — renew monthly microgreens`,
        },
      },
      201,
    );
  }
  m = p.match(/^\/subscriptions\/([^/]+)$/);
  if (m && (method === 'PATCH' || method === 'DELETE')) {
    const sub = subs.find((x) => x.id === m[1]);
    if (!sub) return err(404, 'NOT_FOUND', 'Subscription not found.');
    if (method === 'DELETE') {
      if (sub.status === 'Cancelled' || sub.status === 'Ended')
        return err(409, 'ALREADY_ENDED', 'This subscription has already ended.');
      const open = sub.boxes.filter((b) => b.stage === 'Scheduled' && !mgLocked(b.deliveryDate));
      open.forEach((b) => {
        b.stage = 'Refunded';
      });
      sub.status = 'Cancelled';
      const refundPaise = open.length * mgPerBox(sub.pricePaise);
      // Parity with the server route: the un-sown boxes come back to the wallet as store credit.
      if (refundPaise > 0)
        ledgerPush(
          'CREDIT',
          refundPaise,
          'REFUND',
          `subscription:${sub.id}`,
          'Microgreens subscription cancelled — un-sown boxes refunded to your wallet',
        );
      return ok({
        subscription: mgView(sub),
        refundPaise,
        delivering: sub.boxes.filter((b) => b.stage === 'Scheduled' && mgLocked(b.deliveryDate))
          .length,
      });
    }
    // PATCH
    const action = body?.action;
    if (action === 'skip') {
      if (sub.status !== 'Active')
        return err(409, 'NOT_ACTIVE', 'This subscription is not active.');
      const box = sub.boxes.find((b) => b.boxNumber === body?.boxNumber);
      if (!box || box.stage !== 'Scheduled')
        return err(409, 'BOX_NOT_OPEN', 'That box can no longer change.');
      if (mgLocked(box.deliveryDate)) return err(409, 'INSIDE_NOTICE', 'This box is on its way.');
      if (sub.skipsUsed >= MG_SETTINGS.maxSkipsPerMonth)
        return err(409, 'SKIP_LIMIT', 'You can skip up to 2 boxes a month.');
      const last = sub.boxes.reduce(
        (mx, b) => (b.deliveryDate > mx ? b.deliveryDate : mx),
        sub.boxes[0].deliveryDate,
      );
      box.deliveryDate = mgAddDays(last, MG_SETTINGS.cadenceDays);
      sub.boxes.sort((a, b) =>
        a.deliveryDate < b.deliveryDate
          ? -1
          : a.deliveryDate > b.deliveryDate
            ? 1
            : a.boxNumber - b.boxNumber,
      );
      sub.skipsUsed += 1;
      return ok({ subscription: mgView(sub) });
    }
    if (action === 'pause') {
      if (sub.status !== 'Active')
        return err(409, 'NOT_ACTIVE', 'This subscription is not active.');
      sub.status = 'Paused';
      sub.pausedAt = mgToday();
      return ok({ subscription: mgView(sub) });
    }
    if (action === 'resume') {
      if (sub.status !== 'Paused')
        return err(409, 'NOT_PAUSED', 'This subscription is not paused.');
      const scheduled = sub.boxes
        .filter((b) => b.stage === 'Scheduled')
        .sort((a, b) => a.boxNumber - b.boxNumber);
      const first = mgAddDays(body?.resumeDate || mgToday(), MG_SETTINGS.leadDays);
      scheduled.forEach((b, i) => {
        b.deliveryDate = mgAddDays(first, i * MG_SETTINGS.cadenceDays);
      });
      sub.status = 'Active';
      sub.pausedAt = null;
      return ok({ subscription: mgView(sub) });
    }
    if (action === 'changeSize') {
      if (sub.status !== 'Active')
        return err(409, 'NOT_ACTIVE', 'This subscription is not active.');
      const plan = MG_PLANS.find((x) => x.id === sub.planId);
      const size = plan?.sizes.find((s) => s.key === body?.sizeKey);
      if (!size) return err(422, 'SIZE_NOT_FOUND', 'Choose a size.');
      const openCount = sub.boxes.filter(
        (b) => b.stage === 'Scheduled' && !mgLocked(b.deliveryDate),
      ).length;
      const diff =
        size.key === sub.sizeKey
          ? 0
          : (mgPerBox(size.pricePaise) - mgPerBox(sub.pricePaise)) * openCount;
      // R7: a larger size is charged the pro-rata difference first (applied on capture); a smaller
      // size applies now and credits the difference to the wallet.
      if (diff > 0) {
        const payId = `pay_${shortId(10)}`;
        state.payments[payId] = {
          id: payId,
          purpose: 'SUBSCRIPTION',
          amountPaise: diff,
          status: 'CREATED',
          razorpayOrderId: `order_${shortId(14)}`,
          meta: { changeSizeSubscriptionId: sub.id, sizeKey: size.key },
        };
        return ok(
          {
            priceDiffPaise: diff,
            paymentIntent: {
              paymentId: payId,
              razorpayOrderId: state.payments[payId].razorpayOrderId,
              amountPaise: money(diff),
              description: 'Microgreens — larger box, pro-rated difference',
            },
          },
          201,
        );
      }
      sub.sizeKey = size.key;
      sub.pricePaise = size.pricePaise;
      if (diff < 0)
        ledgerPush(
          'CREDIT',
          -diff,
          'REFUND',
          `subscription:${sub.id}`,
          'Microgreens size changed — difference returned to your wallet',
        );
      return ok({ subscription: mgView(sub), priceDiffPaise: diff });
    }
    return err(422, 'VALIDATION', 'Unknown action.');
  }
  m = p.match(/^\/subscriptions\/([^/]+)\/feedback$/);
  if (method === 'POST' && m) {
    const sub = subs.find((x) => x.id === m[1]);
    if (!sub) return err(404, 'NOT_FOUND', 'Subscription not found.');
    sub.feedback = {
      rating: body?.rating,
      comment: body?.comment || null,
      at: new Date().toISOString(),
    };
    return ok({ ok: true });
  }

  return null;
}

/** Exposed for the dev drawer / tests */
export const mockState = state;
