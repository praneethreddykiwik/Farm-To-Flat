/**
 * In-memory datastore. This is the seam the Prisma build replaces: every route reads and writes
 * through this module, never through globals, so swapping to a real database is a matter of giving
 * these same functions a Postgres-backed implementation. State resets when the process restarts.
 *
 * Money is integer paise throughout. Order lines record BOTH price and cost at capture time
 * (unitPricePaise / unitCostPaise), so revenue and margin analytics stay correct even after a
 * product is later repriced or removed. Serialisation (and the customer/operator field split)
 * lives in serialize.js.
 */
import {
  CATEGORIES,
  COMMUNITIES,
  COUPONS,
  DELIVERY_CHARGE_PAISE,
  MIN_ORDER_VALUE_PAISE,
  PRODUCTS,
  SEED_ORDERS,
  TOPUP_DENOMINATIONS_PAISE,
} from './data/seed.js';
import { randomInt } from 'node:crypto';
import { addDaysISO, todayISO } from './lib/dates.js';
import { keyFromLabel } from './lib/windows.js';
import { IS_PROD } from './lib/env.js';
import { id } from './lib/ids.js';
import { wasPlaced } from './lib/customer-history.js';
import { persist, persistEnabled } from './persistence.js';
import { prisma } from './db.js';
import { getOps, listOps, opsSizes, putOpsSoft } from './ops-store.js';
import { breakdownSnapshot, priceBreakdown, reconstructSnapshot } from './lib/charges.js';

const clone = (v) => JSON.parse(JSON.stringify(v));

const db = {
  categories: clone(CATEGORIES),
  products: clone(PRODUCTS),
  communities: clone(COMMUNITIES),
  coupons: clone(COUPONS),
  /** @type {any[]} */
  orders: [],
  /** actual-cost records from procurement, key `${dateKey}|${productId}` -> record. Resets on restart. */
  constants: {
    minOrderValuePaise: MIN_ORDER_VALUE_PAISE,
    deliveryChargePaise: DELIVERY_CHARGE_PAISE,
    topupDenominationsPaise: TOPUP_DENOMINATIONS_PAISE,
    // Procurement cost-variance buffer. If the price actually paid is within ±costBufferPct of the
    // estimate, the buy is auto-approved; otherwise it waits for admin approval. Admin editable.
    procurement: { costBufferPct: 2, autoApprove: true },
    // Cash on delivery. Off until the operator turns it on: an unpaid order costs a real packed
    // bag if nobody answers the door, so it must be a deliberate decision, and the cap keeps a
    // large amount of cash off a rider's person.
    cod: { enabled: false, maxOrderPaise: 300000 },
    // Proof of hand-over: the customer reads a one-time code to the delivery person at the door.
    // For a cash order it is also the proof the money changed hands.
    deliveryOtp: { enabled: true },
    // Extra fee lines on every bill — a platform fee, a packaging charge, whatever the operator
    // needs. Editable from the admin console and reflected in the app on the next basket, so a fee
    // can be introduced or withdrawn without a release. Empty by default: a bill with no surprises
    // on it is the correct starting point.
    charges: [],
    // Tax. TWO rates, deliberately — see lib/charges.js. Fresh unbranded produce is nil-rated
    // under Indian GST, so goods default to 0; a platform or delivery fee is a service at 18%.
    // A single flat rate would overcharge a basket of vegetables.
    // OFF until the operator turns it on. Shipping this with tax enabled would make GST appear on
    // every bill the moment the code deployed — a change to what customers are charged, decided by
    // a release rather than by a person. The rates are pre-filled with the right answers so turning
    // it on is one toggle, not a research project.
    tax: { enabled: false, label: 'GST', goodsRateBps: 0, feeRateBps: 1800 },
    // Support contact shown in the app. Each channel is shown to customers only when its toggle is on.
    support: {
      email: 'support@fooducia.health',
      phone: '',
      showEmail: true,
      showPhone: false,
    },
  },
};

let seq = 4210;
// Orders persist only after boot (the import-time seed loop below must NOT write). Declared here so
// createOrder (called during seeding) can read it without a temporal-dead-zone error.
let orderPersist = false;

/**
 * The next order number, as "F2F-<n>". When a database is configured the number comes from a single
 * Postgres sequence (order_number_seq) via nextval() — atomic, so two API instances can never hand
 * out the same number (the point of slice 1 of the multi-server move). Without a database (local or
 * tests), or if the sequence can't be read, it falls back to the in-process counter, which is correct
 * on a single server; the fallback is logged loudly so a missing `db:order-seq` migration can't stay
 * silent. Keeps the in-memory `seq` in step with the DB value so the fallback never goes backwards.
 * @returns {Promise<string>}
 */
export async function nextOrderNumber() {
  if (persistEnabled) {
    try {
      const rows = /** @type {Array<{ n: bigint }>} */ (
        await prisma.$queryRaw`SELECT nextval('order_number_seq') AS n`
      );
      const n = Number(rows?.[0]?.n);
      if (Number.isFinite(n) && n > 0) {
        if (n > seq) seq = n;
        return `F2F-${n}`;
      }
    } catch (err) {
      console.error(
        '[orders] nextval(order_number_seq) failed — falling back to the in-memory counter (run db:order-seq):',
        err?.message || err,
      );
    }
  }
  seq += 1;
  return `F2F-${seq}`;
}

/**
 * Build one order line, capturing price AND cost at this moment. Unknown product ids are dropped.
 *
 * `free` is a FREE_ITEM coupon's gift (review #6, 21 Nov 2026): a real line — packed, procured,
 * printed on the invoice at ₹0 — so the customer actually receives it. The price is 0; the COST is
 * kept, because the farm still has to grow it and the margin should say so.
 */
function makeLine(productId, qty, note = null, free = false) {
  const p = db.products.find((x) => x.id === productId);
  if (!p) return null;
  const quantity = Number(qty);
  if (free)
    return {
      ...makeLine(productId, qty, note),
      unitPricePaise: 0,
      lineTotalPaise: 0,
      free: true,
    };
  return {
    id: id('ci', 8),
    productId: p.id,
    name: p.name,
    unit: p.unit,
    increment: p.increment,
    image: p.image,
    tint: db.categories.find((c) => c.id === p.category)?.tint,
    variableWeight: !!p.variableWeight,
    categoryId: p.category,
    quantity: quantity.toFixed(3),
    unitPricePaise: p.pricePaise,
    unitCostPaise: p.costPaise ?? 0,
    lineTotalPaise: Math.round(p.pricePaise * quantity),
    lineCostPaise: Math.round((p.costPaise ?? 0) * quantity),
    note: note || null,
  };
}

/**
 * A line that is NOT a catalogue product. The shop's lines all resolve through `makeLine`, which
 * looks the product up in `db.products` and drops anything it cannot find — so a thing that must
 * never appear in the catalogue, search or basket (a microgreens subscription box) could not be an
 * order line at all. This builds a line from its own name and price instead, same shape as a real
 * one, with `custom: true` and no `productId`. The box→order generator (lib/subscription-cycle.js)
 * is the only caller today.
 * @param {{name?:string, unit?:string|null, quantity?:number, pricePaise?:number, unitPricePaise?:number, costPaise?:number, unitCostPaise?:number, image?:string|null, tint?:string|null, categoryId?:string|null, note?:string|null}} l
 */
function makeCustomLine(l) {
  const quantity = Number(l.quantity ?? 1) || 1;
  const unitPricePaise = Math.max(0, Math.round(Number(l.pricePaise ?? l.unitPricePaise ?? 0)));
  const unitCostPaise = Math.max(0, Math.round(Number(l.costPaise ?? l.unitCostPaise ?? 0)));
  return {
    id: id('ci', 8),
    productId: null,
    custom: true,
    name: String(l.name || 'Item'),
    unit: l.unit || null,
    increment: null,
    image: l.image || null,
    tint: l.tint || null,
    variableWeight: false,
    categoryId: l.categoryId || null,
    quantity: quantity.toFixed(3),
    unitPricePaise,
    unitCostPaise,
    lineTotalPaise: Math.round(unitPricePaise * quantity),
    lineCostPaise: Math.round(unitCostPaise * quantity),
    note: l.note || null,
  };
}

/**
 * Listeners run when an order reaches DELIVERED. Kept as a registry, not a direct import, because
 * subscription-store → microgreens-admin-store → store.js already forms a chain, so store.js must
 * not import subscription-store back (that would be a cycle). index.js wires the box→delivered sync
 * here at boot. Listeners are called with a CLONE of the order and must never throw.
 * @type {Array<(order:any)=>void>}
 */
const orderDeliveredListeners = [];
/** Register a callback fired (with an order clone) each time an order is completed as DELIVERED. */
export function onOrderDelivered(fn) {
  if (typeof fn === 'function') orderDeliveredListeners.push(fn);
}

/**
 * Create + store an order. Used by the seed, the "incoming order" simulator, and the real customer
 * order transaction (POST /orders). Lines may be `[productId, qty]` pairs or
 * `{ productId, quantity, note }` objects; a line with `custom: true` carries its own name/price
 * (microgreens subscription boxes). Money fields default sensibly when omitted.
 * @param {any} input
 */
export function createOrder(input) {
  const community = db.communities.find((c) => c.id === input.communityId);
  const items = (input.lines || [])
    .map((l) =>
      Array.isArray(l)
        ? makeLine(l[0], l[1])
        : l.custom
          ? makeCustomLine(l)
          : makeLine(l.productId, l.quantity, l.note, l.free === true),
    )
    .filter(Boolean);
  const subtotal = items.reduce((s, l) => s + l.lineTotalPaise, 0);
  const cost = items.reduce((s, l) => s + l.lineCostPaise, 0);
  const delivery = input.deliveryChargePaise ?? db.constants.deliveryChargePaise;
  const discount = input.couponDiscountPaise ?? 0;
  // The customer path passes the bill it already quoted, so the order stores the exact figure the
  // customer agreed to rather than a recomputation that could differ if a fee changed in between.
  // Seeded and operator-created orders have no such quote, so they get today's settings.
  const bill =
    input.bill ||
    priceBreakdown({
      subtotalPaise: subtotal,
      discountPaise: discount,
      deliveryChargePaise: delivery,
      charges: db.constants.charges,
      tax: db.constants.tax,
    });
  const total = bill.totalPaise;
  const walletApplied = input.walletAppliedPaise ?? 0;
  const gateway = input.gatewayAmountPaise ?? total - walletApplied;
  const createdAt = input.createdAt || new Date().toISOString();
  const status = input.status || 'CONFIRMED';
  // The order number comes from nextOrderNumber() (the DB sequence) when a caller pre-assigns it via
  // input.orderNumber; seeds and any direct caller fall back to the in-process counter. Exactly one
  // of the two paths increments `seq`, so a number is never skipped or reused.
  let orderNumber = input.orderNumber;
  if (!orderNumber) {
    seq += 1;
    orderNumber = `F2F-${seq}`;
  }
  // First-time customer? True when neither this customer id nor this mobile already has an earlier
  // order. Computed at placement and frozen on the order, so the "new customer" signal (used to hand
  // out welcome goodies) stays stable for delivery, the console and procurement.
  //
  // Only orders that were really PLACED count (wasPlaced — the helper checkout's own first-order
  // test, the launch offer and the admin badge already use). Review #56 (21 Nov 2026): an abandoned
  // checkout (PENDING_PAYMENT / PAYMENT_FAILED) counted here, so a customer whose first payment
  // failed and who then paid was frozen as NOT new — checkout had accepted their invite code
  // (it uses wasPlaced), then recordOrderSource silently dropped the referral and the attribution.
  // The mobile half stays: it is what stops an erased-and-re-signed-up number counting as new.
  const isFirstOrder = !db.orders.some(
    (o) =>
      wasPlaced(o) &&
      ((input.customerId && o.customerId === input.customerId) ||
        (input.mobile && o.mobile === input.mobile)),
  );
  const order = {
    id: id('ord', 10),
    orderNumber,
    status,
    isFirstOrder,
    customerId: input.customerId || null,
    customerName: input.customerName,
    mobile: input.mobile,
    items,
    subtotalPaise: subtotal,
    costPaise: cost,
    couponDiscountPaise: discount,
    deliveryChargePaise: delivery,
    // A snapshot, not a reference. Fees change; a receipt reprinted next year must show the bill
    // this customer agreed to, not today's settings applied to last year's basket.
    chargeBreakdown: breakdownSnapshot(bill),
    taxPaise: bill.taxPaise,
    totalPaise: total,
    walletAppliedPaise: walletApplied,
    gatewayAmountPaise: gateway,
    couponCode: input.couponCode || null,
    deliveryDate: input.deliveryDate,
    window: input.window,
    deliveryNote: input.deliveryNote || null,
    address: input.address || {
      communityId: community?.id,
      communityName: community?.name,
      area: community?.area,
      block: input.block,
      flat: input.flat,
    },
    paymentMethod: input.paymentMethod === 'COD' ? 'COD' : 'PREPAID',
    // What the person at the door has to take. Zero on a prepaid order, and zero again once a cash
    // order has been settled — the figure is the OUTSTANDING amount, not the order value.
    codCollectedPaise: 0,
    codCollectedAt: null,
    deliveryOtp: null,
    deliveryOtpIssuedAt: null,
    deliveredAt: null,
    // Set only on a microgreens subscription box order (lib/subscription-cycle.js): which
    // subscription and box this delivery is for, so completing the delivery can mark the box
    // Delivered on the tracker without staff re-entering it.
    subscriptionId: input.subscriptionId || null,
    boxId: input.boxId || null,
    boxNumber: input.boxNumber ?? null,
    issues: [],
    createdAt,
    timeline: [{ status, at: createdAt }],
  };
  db.orders.unshift(order);
  if (orderPersist) persist.orderUpsert(order);
  return clone(order);
}

// seed the initial orders
for (const spec of SEED_ORDERS) {
  createOrder({
    ...spec,
    deliveryDate: addDaysISO(todayISO(), spec.dayOffset),
    createdAt: new Date(Date.now() + (spec.dayOffset - 1) * 864e5).toISOString(),
  });
}
db.orders.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));

/**
 * Replace the seeded master data with what was loaded from Supabase at boot (persistence.loadAll).
 * Orders stay in-memory (stage 2). Called once, before the server accepts requests.
 */
export function hydrate(data) {
  if (data.categories?.length) db.categories = data.categories;
  if (data.products) db.products = data.products;
  if (data.communities) db.communities = data.communities;
  if (data.coupons) db.coupons = data.coupons;
  const cfg = data.config;
  if (cfg) {
    db.constants.minOrderValuePaise = cfg.minOrderValuePaise ?? db.constants.minOrderValuePaise;
    db.constants.deliveryChargePaise = cfg.deliveryChargePaise ?? db.constants.deliveryChargePaise;
    db.constants.procurement = {
      costBufferPct: cfg.procurementCostBufferPct ?? db.constants.procurement.costBufferPct,
      autoApprove: cfg.procurementAutoApprove ?? db.constants.procurement.autoApprove,
    };
    db.constants.cod = {
      enabled: cfg.codEnabled ?? db.constants.cod.enabled,
      maxOrderPaise: cfg.codMaxOrderPaise ?? db.constants.cod.maxOrderPaise,
    };
    db.constants.deliveryOtp = {
      enabled: cfg.deliveryOtpEnabled ?? db.constants.deliveryOtp.enabled,
    };
    if (Array.isArray(cfg.adminEmails)) db.constants.adminEmails = cfg.adminEmails;
    if (Array.isArray(cfg.charges)) db.constants.charges = cfg.charges;
    if (cfg.tax && typeof cfg.tax === 'object')
      db.constants.tax = { ...db.constants.tax, ...cfg.tax };
    db.constants.support = {
      email: cfg.supportEmail ?? '',
      phone: cfg.supportPhone ?? '',
      showEmail: cfg.supportShowEmail ?? true,
      showPhone: cfg.supportShowPhone ?? false,
    };
  }
}

// boot() calls this after hydration so real orders (not the import-time seed) write through.
export const enableOrderPersistence = () => {
  orderPersist = true;
};

/**
 * Load orders from Supabase into the cache. On the very first boot (empty orders table) the seeded
 * demo orders are pushed up once so the admin has example data; thereafter they load from the DB.
 */
export function hydrateOrders(rows) {
  if (rows?.length) {
    db.orders = rows
      .map((r) => ({
        ...r,
        items: r.items || [],
        timeline: r.timeline || [],
        address: r.address || null,
        issues: r.issues || [],
      }))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    // Orders saved before the fee lines were written to the database. Where the saved settings
    // still reproduce the order's total exactly, put the lines back and keep them this time.
    for (const o of db.orders) {
      const snap = reconstructSnapshot(o, db.constants);
      if (!snap) continue;
      o.chargeBreakdown = snap;
      o.taxPaise = snap.taxPaise;
      persist.orderUpsert(o);
    }
  } else if (IS_PROD) {
    // Production must start clean — never push the fake demo orders (Imran Khan, Anjali, …) into a
    // real database. Only dev/local gets example data. (IS_PROD also covers a Render service that was
    // created by hand without NODE_ENV — that gap is how the demo orders got re-seeded once.)
    db.orders = [];
  } else {
    for (const o of db.orders) persist.orderUpsert(o); // one-time seed of demo orders (dev only)
  }
  // Continue numbering AFTER the highest order that already exists, so a newly placed order can never
  // reuse a number a stored order already holds. Without this, `seq` reset to its base on every boot
  // and real orders collided with earlier ones (the same F2F-#### showing two different orders).
  syncOrderSeq();
}

/** Advance the order counter past the largest existing F2F-<n>. Safe to call repeatedly. */
export function syncOrderSeq() {
  let max = 0;
  for (const o of db.orders) {
    const m = /^F2F-(\d+)$/.exec(o.orderNumber || '');
    if (m) max = Math.max(max, Number(m[1]));
  }
  if (max > seq) seq = max;
}

// ── reads ────────────────────────────────────────────────────────────────
export const listCategories = () =>
  clone(db.categories).sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
/** The live list, uncopied — for a lookup by id that must see a category the moment it changes. */
export const rawCategories = () => db.categories;

/** Categories (admin → Catalog → Categories). A category with products cannot be deleted. */
export function createCategory({ id, name, tint, order }) {
  const cid =
    id ||
    `cat_${String(name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 24)}`;
  if (db.categories.some((c) => c.id === cid))
    return {
      error: { status: 409, code: 'EXISTS', message: 'A category with that name already exists.' },
    };
  const c = { id: cid, name, tint: tint || null, order: order ?? db.categories.length + 1 };
  db.categories.push(c);
  persist.categoryUpsert(c);
  return { category: clone(c) };
}
export function updateCategory(id, patch) {
  const c = db.categories.find((x) => x.id === id);
  if (!c) return { error: { status: 404, code: 'NOT_FOUND', message: 'No such category.' } };
  for (const k of ['name', 'tint', 'order']) if (patch[k] !== undefined) c[k] = patch[k];
  persist.categoryUpsert(c);
  return { category: clone(c) };
}
export function deleteCategory(id) {
  const c = db.categories.find((x) => x.id === id);
  if (!c) return { error: { status: 404, code: 'NOT_FOUND', message: 'No such category.' } };
  const n = db.products.filter((p) => p.category === id).length;
  if (n)
    return {
      error: {
        status: 409,
        code: 'IN_USE',
        message: `${n} product(s) are in this category. Move them first.`,
      },
    };
  db.categories = db.categories.filter((x) => x.id !== id);
  persist.categoryDelete(id);
  return { ok: true };
}
export const listProducts = () => clone(db.products);
export const getProduct = (pid) => {
  const p = db.products.find((x) => x.id === pid);
  return p ? clone(p) : null;
};
export const listCommunities = () => clone(db.communities);
export const getCommunity = (cid) => {
  const c = db.communities.find((x) => x.id === cid);
  return c ? clone(c) : null;
};
export const listCoupons = () => clone(db.coupons);
export const listOrders = () => clone(db.orders);
/** How many records this store holds in memory — counts only, no copies (review #16). */
export const storeSizes = () => ({
  products: db.products.length,
  communities: db.communities.length,
  orders: db.orders.length,
  procurementRecords: opsSizes().procurementCost ?? 0,
});
export const getOrder = (oid) => {
  const o = db.orders.find((x) => x.id === oid);
  return o ? clone(o) : null;
};
/** Orders belonging to one customer, newest first (customer-facing /orders). */
export const listOrdersForCustomer = (customerId) =>
  clone(db.orders.filter((o) => o.customerId === customerId));
export const getOrderForCustomer = (oid, customerId) => {
  const o = db.orders.find((x) => x.id === oid && x.customerId === customerId);
  return o ? clone(o) : null;
};
/** Mutate an order in place by id (used by the order transaction for cancel / status). */
export function patchOrder(oid, fn) {
  const o = db.orders.find((x) => x.id === oid);
  if (!o) return null;
  fn(o);
  if (orderPersist) persist.orderUpsert(o);
  return clone(o);
}

/**
 * Price a set of items being ADDED to an existing order, WITHOUT mutating it — the dry run the
 * add-items endpoint uses to show the delta and (for COD) check the cash ceiling before committing.
 *
 * Existing lines keep the price they were captured at; new lines are priced at today's prices and
 * APPENDED. Appending (rather than merging into a matching line) is deliberate: it means nothing the
 * customer already agreed to is ever silently re-priced, and procurement still sums by product.
 */
export function projectOrderAddition(order, lineInputs) {
  const added = (lineInputs || [])
    .map((l) => makeLine(l.productId, l.quantity, l.note || null))
    .filter(Boolean);
  const items = [...order.items, ...added];
  const subtotal = items.reduce((s, l) => s + l.lineTotalPaise, 0);
  const cost = items.reduce((s, l) => s + l.lineCostPaise, 0);
  const bill = priceBreakdown({
    subtotalPaise: subtotal,
    discountPaise: order.couponDiscountPaise || 0,
    deliveryChargePaise: order.deliveryChargePaise ?? db.constants.deliveryChargePaise,
    charges: db.constants.charges,
    tax: db.constants.tax,
  });
  return {
    added,
    items,
    subtotalPaise: subtotal,
    costPaise: cost,
    bill,
    deltaPaise: bill.totalPaise - order.totalPaise,
  };
}

/**
 * Commit an addition: append the new lines and move the order's totals to the projected bill.
 * `gatewayPaid` is the delta the customer just paid online (prepaid); 0 for COD, where the extra is
 * collected at the door. Records an audit entry under `additions`.
 */
export function applyOrderAddition(orderId, lineInputs, { gatewayPaid = 0 } = {}) {
  const base = db.orders.find((x) => x.id === orderId);
  if (!base) return null;
  const proj = projectOrderAddition(base, lineInputs);
  if (!proj.added.length) return clone(base);
  return patchOrder(orderId, (ord) => {
    ord.items = proj.items;
    ord.subtotalPaise = proj.subtotalPaise;
    ord.costPaise = proj.costPaise;
    ord.chargeBreakdown = breakdownSnapshot(proj.bill);
    ord.taxPaise = proj.bill.taxPaise;
    ord.totalPaise = proj.bill.totalPaise;
    ord.gatewayAmountPaise = (ord.gatewayAmountPaise || 0) + gatewayPaid;
    ord.pendingAddition = null;
    (ord.additions ||= []).push({
      at: new Date().toISOString(),
      addedPaise: proj.deltaPaise,
      paidOnline: gatewayPaid,
      lines: proj.added.map((l) => ({
        productId: l.productId,
        name: l.name,
        quantity: l.quantity,
        lineTotalPaise: l.lineTotalPaise,
      })),
    });
    ord.timeline.push({ status: ord.status, at: new Date().toISOString(), note: 'items added' });
  });
}

/**
 * Price taking items OFF an order before the cut-off (Rapture7 WP-2, row 13), without mutating it.
 * `changes` is [{ productId, quantity }] where quantity is the NEW total for that product (0 = remove).
 * Lines keep the unit price they were bought at; a reduced line is scaled, never re-priced. The coupon
 * discount stays as it was, capped at the new subtotal.
 */
export function projectOrderRemoval(order, changes) {
  const want = new Map((changes || []).map((c) => [c.productId, Math.max(0, Number(c.quantity))]));
  const removed = [];
  const items = [];
  // Oldest lines are kept first, so a reduction comes off the most recently added quantity.
  const remaining = new Map(want);
  for (const l of order.items) {
    if (!want.has(l.productId) || l.free) {
      items.push(l);
      continue;
    }
    const qty = Number(l.quantity);
    const keep = Math.max(0, Math.min(qty, remaining.get(l.productId)));
    remaining.set(l.productId, remaining.get(l.productId) - keep);
    if (keep >= qty - 1e-9) {
      items.push(l);
      continue;
    }
    const unit = qty > 0 ? l.lineTotalPaise / qty : 0;
    const unitCost = qty > 0 ? (l.lineCostPaise || 0) / qty : 0;
    const keptPaise = Math.round(unit * keep);
    removed.push({
      productId: l.productId,
      name: l.name,
      quantity: (qty - keep).toFixed(3),
      lineTotalPaise: l.lineTotalPaise - keptPaise,
    });
    if (keep > 1e-9)
      items.push({
        ...l,
        quantity: keep.toFixed(3),
        lineTotalPaise: keptPaise,
        lineCostPaise: Math.round(unitCost * keep),
      });
  }
  const subtotal = items.reduce((s, l) => s + l.lineTotalPaise, 0);
  const cost = items.reduce((s, l) => s + (l.lineCostPaise || 0), 0);
  const bill = priceBreakdown({
    subtotalPaise: subtotal,
    discountPaise: Math.min(order.couponDiscountPaise || 0, subtotal),
    deliveryChargePaise: order.deliveryChargePaise ?? db.constants.deliveryChargePaise,
    charges: db.constants.charges,
    tax: db.constants.tax,
  });
  return {
    removed,
    items,
    subtotalPaise: subtotal,
    costPaise: cost,
    bill,
    deltaPaise: order.totalPaise - bill.totalPaise,
  };
}

/** Commit a removal: move the order to the projected lines and totals, and record it. */
export function applyOrderRemoval(orderId, changes, { refundedPaise = 0 } = {}) {
  const base = db.orders.find((x) => x.id === orderId);
  if (!base) return null;
  const proj = projectOrderRemoval(base, changes);
  if (!proj.removed.length) return clone(base);
  return patchOrder(orderId, (ord) => {
    ord.items = proj.items;
    ord.subtotalPaise = proj.subtotalPaise;
    ord.costPaise = proj.costPaise;
    ord.couponDiscountPaise = Math.min(ord.couponDiscountPaise || 0, proj.subtotalPaise);
    ord.chargeBreakdown = breakdownSnapshot(proj.bill);
    ord.taxPaise = proj.bill.taxPaise;
    ord.totalPaise = proj.bill.totalPaise;
    (ord.removals ||= []).push({
      at: new Date().toISOString(),
      removedPaise: proj.deltaPaise,
      refundedPaise,
      lines: proj.removed,
    });
    ord.timeline.push({ status: ord.status, at: new Date().toISOString(), note: 'items removed' });
  });
}

export const constants = () => clone(db.constants);
export const rawProducts = () => db.products;

// ── product writes (admin) ─────────────────────────────────────────────────
export function createProduct(data) {
  const product = {
    id: id('p', 8),
    createdAt: new Date().toISOString(),
    blurhash: null,
    isActive: true,
    availability: 'AVAILABLE',
    bufferPct: 10,
    ...data,
    aliases: data.aliases || [],
  };
  db.products.push(product);
  persist.productUpsert(product);
  return clone(product);
}
export function updateProduct(pid, patch) {
  const p = db.products.find((x) => x.id === pid);
  if (!p) return null;
  Object.assign(p, patch);
  persist.productUpsert(p);
  return clone(p);
}
export function deleteProduct(pid) {
  const i = db.products.findIndex((x) => x.id === pid);
  if (i === -1) return false;
  db.products.splice(i, 1);
  persist.productDelete(pid);
  return true;
}

// ── support contact ──────────────────────────────────────────────────────────
export const getSupport = () => clone(db.constants.support);
/**
 * Await a config write to the database before returning.
 *
 * The persist layer is write-behind: persist.configUpdate queues the DB write and returns
 * immediately, which is right for hot paths where the in-memory cache is already correct. It is
 * WRONG for operator settings. An operator changes what customers are charged, sees "saved", and
 * the 200 means only that memory was updated — if the instance then sleeps or redeploys before the
 * queued write flushes (which a free-tier instance does constantly), the row never reaches the
 * database and the next boot hydrates the old value. The change vanishes with no error.
 *
 * These settings are rare, operator-initiated, and about money. One awaited round-trip is a price
 * worth paying to guarantee the thing the operator was told was saved actually was.
 */
async function persistConfigDurably(patch) {
  await Promise.resolve(persist.configUpdate(patch));
}

export async function updateSupport(patch) {
  const s = db.constants.support;
  if (patch.email !== undefined) s.email = String(patch.email).trim();
  if (patch.phone !== undefined) s.phone = String(patch.phone).trim();
  if (patch.showEmail !== undefined) s.showEmail = !!patch.showEmail;
  if (patch.showPhone !== undefined) s.showPhone = !!patch.showPhone;
  await persistConfigDurably({
    supportEmail: s.email,
    supportPhone: s.phone,
    supportShowEmail: s.showEmail,
    supportShowPhone: s.showPhone,
  });
  return clone(s);
}
// ── who may open the operator panel with Google (managed from the console) ────────────────────
// The env ADMIN_GOOGLE_EMAILS is the lockout-proof failsafe (and the only source of SUPER_ADMIN);
// this list is the part an owner edits from the "Who can access admin" panel, no redeploy. Entries
// resolve to ADMIN, or to VIEWER when added as View only — see lib/admin-directory.js.
export const listAdminEmails = () => listManagedAccess().map((e) => e.email);

/**
 * The managed list with each address's role. Stored in the same `adminEmails` column so no database
 * change is needed: an admin is a plain lowercased string (as it always was), a View only address is
 * `{ email, role: 'VIEWER' }`. Older code that only understands strings simply ignores the objects,
 * so rolling back never turns a viewer into an admin.
 * @returns {{ email: string, role: 'ADMIN' | 'VIEWER' }[]}
 */
export function listManagedAccess() {
  const raw = Array.isArray(db.constants.adminEmails) ? db.constants.adminEmails : [];
  /** @type {{ email: string, role: 'ADMIN' | 'VIEWER' }[]} */
  const out = [];
  for (const entry of raw) {
    if (typeof entry === 'string' && entry) out.push({ email: entry, role: 'ADMIN' });
    else if (entry && typeof entry === 'object' && typeof entry.email === 'string')
      out.push({ email: entry.email, role: entry.role === 'VIEWER' ? 'VIEWER' : 'ADMIN' });
  }
  return out;
}

const toStored = (list) => list.map((e) => (e.role === 'VIEWER' ? { ...e } : e.email));

/** @param {string} email @param {'ADMIN'|'VIEWER'} [role] */
export async function addAdminEmail(email, role = 'ADMIN') {
  const e = String(email || '')
    .trim()
    .toLowerCase();
  const list = listManagedAccess();
  if (e && !list.some((x) => x.email === e))
    list.push({ email: e, role: role === 'VIEWER' ? 'VIEWER' : 'ADMIN' });
  db.constants.adminEmails = toStored(list);
  await persistConfigDurably({ adminEmails: db.constants.adminEmails });
  return list;
}

export async function removeAdminEmail(email) {
  const e = String(email || '')
    .trim()
    .toLowerCase();
  const list = listManagedAccess().filter((x) => x.email !== e);
  db.constants.adminEmails = toStored(list);
  await persistConfigDurably({ adminEmails: db.constants.adminEmails });
  return list;
}

/**
 * The fee lines and tax on every bill.
 *
 * Replaces the whole set rather than patching one line, because the operator edits them as a list
 * — reordering and deleting are as normal as editing, and a PATCH-one-field API cannot express
 * either. The caller sends what the bill should look like from now on.
 *
 * Validation is strict and the errors are returned, not thrown: these numbers go straight onto a
 * customer's bill, and a typo in a percentage is a charge nobody authorised.
 */
export async function updateCharges({ charges, tax }) {
  const asItWas = JSON.stringify({ charges: db.constants.charges, tax: db.constants.tax });
  if (charges !== undefined) {
    if (!Array.isArray(charges)) return { error: 'charges must be a list' };
    if (charges.length > 12) return { error: 'That is too many fees for one bill (max 12).' };
    const seen = new Set();
    const cleaned = [];
    for (const c of charges) {
      const label = String(c?.label ?? '').trim();
      if (!label) return { error: 'Every fee needs a name.' };
      if (label.length > 48) return { error: `"${label}" is too long for a bill line.` };
      const kind = c?.kind === 'PERCENT' ? 'PERCENT' : 'FLAT';
      const rule = {
        id: String(c?.id || label.toLowerCase().replace(/[^a-z0-9]+/g, '-')).slice(0, 48),
        label,
        kind,
        taxable: c?.taxable !== false,
        enabled: c?.enabled !== false,
        note: c?.note ? String(c.note).slice(0, 120) : null,
      };
      if (seen.has(rule.id)) return { error: `Two fees share the name "${label}".` };
      seen.add(rule.id);
      if (kind === 'PERCENT') {
        const bps = Math.round(Number(c?.valueBps));
        // 100% of the basket as a "fee" is not a fee. A cap here is the difference between a
        // mistyped percentage being rejected and it being charged to every customer.
        if (!Number.isFinite(bps) || bps < 0 || bps > 5000)
          return { error: `"${label}" must be between 0% and 50%.` };
        rule.valueBps = bps;
      } else {
        const paise = Math.round(Number(c?.valuePaise));
        if (!Number.isFinite(paise) || paise < 0 || paise > 10000000)
          return { error: `"${label}" must be between ₹0 and ₹1,00,000.` };
        rule.valuePaise = paise;
      }
      cleaned.push(rule);
    }
    db.constants.charges = cleaned;
  }
  if (tax !== undefined) {
    const t = { ...db.constants.tax };
    if (tax.enabled !== undefined) t.enabled = !!tax.enabled;
    if (tax.label !== undefined) t.label = String(tax.label).trim().slice(0, 24) || 'GST';
    for (const key of ['goodsRateBps', 'feeRateBps']) {
      if (tax[key] === undefined) continue;
      const bps = Math.round(Number(tax[key]));
      if (!Number.isFinite(bps) || bps < 0 || bps > 5000)
        return { error: 'A tax rate must be between 0% and 50%.' };
      t[key] = bps;
    }
    db.constants.tax = t;
  }
  // Saved exactly as it already stood: nothing to write, and the caller is told so it does not
  // record a change to what customers are charged when there was none.
  if (JSON.stringify({ charges: db.constants.charges, tax: db.constants.tax }) === asItWas)
    return {
      charges: clone(db.constants.charges),
      tax: clone(db.constants.tax),
      unchanged: true,
    };
  await persistConfigDurably({ charges: db.constants.charges, tax: db.constants.tax });
  return { charges: clone(db.constants.charges), tax: clone(db.constants.tax) };
}

/** What the operator is editing. */
export const chargesConfig = () => ({
  charges: clone(db.constants.charges),
  tax: clone(db.constants.tax),
  deliveryChargePaise: db.constants.deliveryChargePaise,
  minOrderValuePaise: db.constants.minOrderValuePaise,
});

/**
 * The minimum basket a customer must reach to check out. Operator-editable from the console; the
 * customer app reads it live (cart.minOrderValuePaise), so a change takes effect on the next basket
 * without a release. Clamped to ₹0–₹10,000; persisted so it survives a restart.
 */
export async function updateMinOrderValue(paise) {
  const v = Math.round(Number(paise));
  if (!Number.isFinite(v) || v < 0 || v > 1000000)
    return { error: 'The minimum basket must be between ₹0 and ₹10,000.' };
  db.constants.minOrderValuePaise = v;
  await persistConfigDurably({ minOrderValuePaise: v });
  return { minOrderValuePaise: v };
}

/** Customer-facing: each channel only when its toggle is on. */
export function publicSupport() {
  const s = db.constants.support;
  return {
    email: s.showEmail && s.email ? s.email : null,
    phone: s.showPhone && s.phone ? s.phone : null,
  };
}

// ── cash on delivery + proof of hand-over ───────────────────────────────────
/** Full settings, for the operator. */
export const getPaymentSettings = () => ({
  cod: clone(db.constants.cod),
  deliveryOtp: clone(db.constants.deliveryOtp),
});
export async function updatePaymentSettings(patch) {
  const c = db.constants.cod;
  const d = db.constants.deliveryOtp;
  if (patch.codEnabled !== undefined) c.enabled = !!patch.codEnabled;
  if (patch.codMaxOrderPaise != null) c.maxOrderPaise = Math.max(0, Number(patch.codMaxOrderPaise));
  if (patch.deliveryOtpEnabled !== undefined) d.enabled = !!patch.deliveryOtpEnabled;
  await persistConfigDurably({
    codEnabled: c.enabled,
    codMaxOrderPaise: c.maxOrderPaise,
    deliveryOtpEnabled: d.enabled,
  });
  return getPaymentSettings();
}
/**
 * What the shopping app is allowed to know: whether it may offer to pay in cash, and up to what
 * order value. The cap is public on purpose — the app has to explain WHY the option disappeared on
 * a large basket rather than silently hiding it.
 */
export const publicPaymentOptions = () => ({
  codEnabled: !!db.constants.cod.enabled,
  codMaxOrderPaise: String(db.constants.cod.maxOrderPaise),
});

// ── procurement cost-buffer approval ────────────────────────────────────────
export const getProcurementSettings = () => clone(db.constants.procurement);
export async function updateProcurementSettings(patch) {
  const s = db.constants.procurement;
  if (patch.costBufferPct != null)
    s.costBufferPct = Math.max(0, Math.min(100, Number(patch.costBufferPct)));
  if (patch.autoApprove != null) s.autoApprove = !!patch.autoApprove;
  await persistConfigDurably({
    procurementCostBufferPct: s.costBufferPct,
    procurementAutoApprove: s.autoApprove,
  });
  return clone(s);
}

/** Decide a buy's status from how far the paid price strayed from the estimate. */
function decideStatus(estCostPaise, actualCostPaise, settings) {
  const est = Number(estCostPaise);
  if (!est || est <= 0) return { status: 'NEEDS_APPROVAL', variancePct: null };
  const variancePct = ((Number(actualCostPaise) - est) / est) * 100;
  const within = Math.abs(variancePct) <= Number(settings.costBufferPct || 0);
  return {
    status: settings.autoApprove && within ? 'AUTO_APPROVED' : 'NEEDS_APPROVAL',
    variancePct: Math.round(variancePct * 10) / 10,
  };
}

/** Procurement submits what they actually paid for a line. Returns the decided record. */
export function submitProcurementCost({ productId, dateKey, estCostPaise, actualCostPaise }) {
  const settings = db.constants.procurement;
  const { status, variancePct } = decideStatus(estCostPaise, actualCostPaise, settings);
  const record = {
    productId,
    dateKey: dateKey || 'all',
    estCostPaise: Number(estCostPaise),
    actualCostPaise: Number(actualCostPaise),
    variancePct,
    bufferPctAtSubmit: settings.costBufferPct,
    status,
    submittedAt: new Date().toISOString(),
    decidedAt: status === 'AUTO_APPROVED' ? new Date().toISOString() : null,
  };
  // Kept in the ops table, not a Map: a deploy between the buyer entering a price and the admin
  // approving it used to empty the approval queue.
  putOpsSoft('procurementCost', `${record.dateKey}|${productId}`, record);
  return clone(record);
}

/** Admin approves or rejects a line that fell outside the buffer. */
export function decideProcurementCost({ productId, dateKey, decision }) {
  const key = `${dateKey || 'all'}|${productId}`;
  const r = getOps('procurementCost', key);
  if (!r) return null;
  r.status = decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
  r.decidedAt = new Date().toISOString();
  const { id: _id, ...record } = putOpsSoft('procurementCost', key, r);
  return record;
}

/** The stored record without the ops table's own id field, as callers have always received it. */
const costRecord = (r) => {
  if (!r) return null;
  const { id: _id, ...record } = r;
  return record;
};
export const getProcurementRecord = (productId, dateKey) =>
  costRecord(getOps('procurementCost', `${dateKey || 'all'}|${productId}`));
export const listProcurementRecords = (dateKey) =>
  listOps('procurementCost')
    .filter((r) => !dateKey || r.dateKey === dateKey || r.dateKey === 'all')
    .map(costRecord);

/** The buyer's "already bought" tick for one product on one run. Survives a restart. */
export const isProcured = (dateKey, productId) =>
  getOps('procuredMark', `${dateKey || 'all'}|${productId}`)?.procured === true;
export function setProcured(dateKey, productId, procured) {
  putOpsSoft('procuredMark', `${dateKey || 'all'}|${productId}`, {
    procured: !!procured,
    at: new Date().toISOString(),
  });
}

// ── coupon writes (admin) ───────────────────────────────────────────────────
export const getCoupon = (code) => {
  const c = db.coupons.find((x) => x.code.toLowerCase() === String(code).toLowerCase());
  return c ? clone(c) : null;
};
export function createCoupon(data) {
  const coupon = {
    batchId: 'batch_admin',
    expiresAt: '2030-12-31T23:59:59+05:30',
    globalCap: null,
    redeemedCount: 0,
    isActive: true,
    // R16: a coupon applies to one world or the other. The cart/launch coupons are 'ORDER' (the
    // default, so every existing coupon stays cart-only); a 'SUBSCRIPTION' coupon applies only to a
    // microgreens enrolment and never to the basket, and vice versa.
    appliesTo: 'ORDER',
    ...data,
    code: String(data.code).toUpperCase(),
  };
  db.coupons.push(coupon);
  persist.couponUpsert(coupon);
  return clone(coupon);
}
export function updateCoupon(code, patch) {
  const c = db.coupons.find((x) => x.code.toLowerCase() === String(code).toLowerCase());
  if (!c) return null;
  Object.assign(c, patch);
  persist.couponUpsert(c);
  return clone(c);
}
/**
 * Move a coupon's redemption counter by ±1 on the LIVE record (never below 0) and persist it. The
 * old code did `listCoupons().find(...).redeemedCount += 1` — listCoupons() returns a deep clone,
 * so the counter never moved and `globalCap` was never enforced (a cap-1 coupon was unlimited).
 */
export function adjustCouponRedemption(code, delta) {
  const c = db.coupons.find((x) => x.code.toLowerCase() === String(code).toLowerCase());
  if (!c) return null;
  c.redeemedCount = Math.max(0, (c.redeemedCount || 0) + delta);
  persist.couponUpsert(c);
  return clone(c);
}
export function deleteCoupon(code) {
  const i = db.coupons.findIndex((x) => x.code.toLowerCase() === String(code).toLowerCase());
  if (i === -1) return false;
  const [removed] = db.coupons.splice(i, 1);
  persist.couponDelete(removed.code);
  return true;
}

// ── community writes (admin) ────────────────────────────────────────────────
/**
 * Lay each community's saved location over it. Locations are stored in a table of their own
 * (CommunityGeo — see demand-db.js), so the community rows arrive from the database without one;
 * this is called after every hydration to put them back. A community with no row keeps whatever it
 * had: on a database that is nothing, in the in-memory seed it is the seeded pin.
 * @param {{ communityId: string, lat: number, lng: number, radiusM?: number }[]} rows
 */
export function applyCommunityGeo(rows) {
  const byId = new Map((rows || []).map((r) => [r.communityId, r]));
  for (const c of db.communities) {
    const g = byId.get(c.id);
    if (!g) continue;
    c.lat = g.lat;
    c.lng = g.lng;
    c.radiusM = g.radiusM;
  }
}

export function updateCommunity(cid, patch) {
  const c = db.communities.find((x) => x.id === cid);
  if (!c) return null;
  Object.assign(c, patch);
  if (patch.windows) c.windows = normalizeWindowList(patch.windows);
  syncLegacyCutoffs(c);
  persist.communityUpsert(c);
  return clone(c);
}

/**
 * Accept the admin's window list and settle each entry's immutable key.
 *
 * An entry the admin is EDITING arrives with the key it already had, and keeps it — that key is
 * written on every order ever placed into the window, so renaming "Evening" to "Sundown" must not
 * orphan them. An entry being ADDED has no key yet and gets one derived from its label, made unique
 * against the rest of the list.
 * @param {any[]} list
 * @returns {any[]}
 */
function normalizeWindowList(list) {
  /** @type {string[]} */
  const taken = [];
  return list.map((/** @type {any} */ w) => {
    const key = w.key && String(w.key).trim() ? String(w.key).trim() : keyFromLabel(w.label, taken);
    taken.push(key);
    return {
      key,
      label: String(w.label || key).slice(0, 40),
      cutoff: w.cutoff,
      start: w.start,
      end: w.end,
    };
  });
}

/**
 * Keep the pre-list `morningCutoff` / `eveningCutoff` columns pointing at the MORNING and EVENING
 * windows while those still exist.
 *
 * Nothing in the API reads them any more — `communityWindows()` prefers the list. They are written
 * so that rolling this deploy BACK leaves a coherent record rather than a community whose cut-offs
 * silently revert to whatever they were before the operator last edited them.
 * @param {any} c
 */
function syncLegacyCutoffs(c) {
  if (!Array.isArray(c.windows)) return;
  const at = (/** @type {string} */ k) =>
    c.windows.find((/** @type {any} */ w) => w.key === k)?.cutoff;
  if (at('MORNING')) c.morningCutoff = at('MORNING');
  if (at('EVENING')) c.eveningCutoff = at('EVENING');
}
/** The one delivery run a new community gets unless told otherwise (17 Nov 2026 decision). */
export const STANDARD_WINDOW = {
  key: 'MORNING',
  label: 'Morning',
  cutoff: '17:30',
  start: '06:00',
  end: '10:00',
};

export function createCommunity(data) {
  const community = {
    id: id('com', 8),
    isActive: true,
    ...data,
    blocks: data.blocks || [],
    // New communities deliver every day by default (so windows appear immediately); the admin can
    // then narrow the days per community. Capacity + cutoff get sensible defaults too.
    deliveryDays: data.deliveryDays?.length ? data.deliveryDays : [0, 1, 2, 3, 4, 5, 6],
    // Same-day IST clock cut-offs, not a capacity count — see lib/windows.js. Defaults give the
    // farm real lead time: orders for the morning run close pre-dawn, evening orders close mid-
    // afternoon. Admin-editable per community.
    morningCutoff: data.morningCutoff ?? '03:45',
    orderLeadDays: data.orderLeadDays ?? 1,
    eveningCutoff: data.eveningCutoff ?? '15:00',
    cutoffWarningMinutes: data.cutoffWarningMinutes ?? 15,
  };
  // Windows are a list the admin edits freely. A create that names none gets the standard single
  // run agreed on 17 Nov 2026 — orders close 17:30, delivered 06:00–10:00 next morning — so a
  // brand-new community is orderable the moment it exists.
  community.windows = normalizeWindowList(data.windows?.length ? data.windows : [STANDARD_WINDOW]);
  syncLegacyCutoffs(community);
  db.communities.push(community);
  persist.communityUpsert(community);
  return clone(community);
}

// ── order writes (admin) ────────────────────────────────────────────────────
/**
 * Does this order need a code read out at the door?
 *
 * The operator can switch door codes off for the whole shop, and that is a reasonable call for
 * prepaid orders: the money is already collected and the code is only proof of hand-over.
 *
 * It is NOT a reasonable call for cash. A COD order is the one case where something of value moves
 * at the door in both directions, and "delivered, ₹700 collected" with no proof is the reconciliation
 * problem the code exists to prevent — a tester marked one delivered without entering anything and
 * rightly called it a big issue. So cash always requires a code, whatever the global setting says.
 */
export function doorCodeRequired(o) {
  return db.constants.deliveryOtp.enabled || o.paymentMethod === 'COD';
}

export function updateOrderStatus(oid, status) {
  const o = db.orders.find((x) => x.id === oid);
  if (!o) return null;
  o.status = status;
  o.timeline.push({ status, at: new Date().toISOString() });
  // Going out for delivery mints the code the customer reads to the person at the door. Issued
  // here rather than at the door so it reaches them over push/WhatsApp while the rider is still
  // travelling, and re-issued on every dispatch so a code from a failed first attempt is dead.
  if (status === 'OUT_FOR_DELIVERY' && doorCodeRequired(o)) {
    // CSPRNG, not Math.random: the door code is a proof-of-handover control, and Math.random's
    // state is recoverable from a few observed outputs — a rider who learns several codes could
    // predict others and mark orders delivered without reaching the customer. randomInt is uniform
    // over the full 4-digit range (1000–9999 inclusive).
    o.deliveryOtp = String(randomInt(1000, 10000));
    o.deliveryOtpIssuedAt = new Date().toISOString();
    // A fresh code starts a fresh count: the guesses spent on the old one say nothing about this one.
    o.deliveryOtpAttempts = 0;
    o.deliveryOtpLockedAt = null;
  }
  if (orderPersist) persist.orderUpsert(o);
  return clone(o);
}

/**
 * Wrong door codes allowed per issued code before the order locks (review #30, 21 Nov 2026).
 *
 * A 4-digit code is 9,000 possibilities. With no limit, anyone holding a delivery login could walk
 * the whole space from the staff app in minutes and mark an order delivered without ever reaching
 * the customer — the one thing the code exists to prove. Five is plenty for a customer misreading
 * their phone; after that the order refuses further codes until an admin unlocks it or the order is
 * sent out again (which mints a new code and tells the customer).
 *
 * The count lives on the order in memory, not in a column (there is none, and tables are created by
 * hand): a restart resets it. That is a deploy, not something a rider can trigger, so the bound
 * holds in practice; the lock itself is in the audit trail either way.
 */
export const DELIVERY_CODE_MAX_ATTEMPTS = 5;

const deliveryCodeLocked = () => ({
  status: 423,
  code: 'DELIVERY_CODE_LOCKED',
  message:
    'Too many wrong codes for this order. Ask an admin to unlock it, or send it out for delivery again to issue a new code.',
});

/** Count one wrong code; returns the error to send, and whether THIS attempt locked the order. */
function wrongDeliveryCode(o) {
  o.deliveryOtpAttempts = Number(o.deliveryOtpAttempts || 0) + 1;
  if (o.deliveryOtpAttempts >= DELIVERY_CODE_MAX_ATTEMPTS) {
    o.deliveryOtpLockedAt = new Date().toISOString();
    return { error: deliveryCodeLocked(), locked: true, attempts: o.deliveryOtpAttempts };
  }
  return {
    error: {
      status: 422,
      code: 'DELIVERY_OTP_INVALID',
      message: 'That code does not match. Ask the customer to read it again.',
      details: { attemptsLeft: DELIVERY_CODE_MAX_ATTEMPTS - o.deliveryOtpAttempts },
    },
  };
}

/** An admin lifts a delivery-code lock (the customer is on the phone and the rider at the door). */
export function unlockDeliveryCode(oid) {
  const o = db.orders.find((x) => x.id === oid);
  if (!o) return null;
  o.deliveryOtpAttempts = 0;
  o.deliveryOtpLockedAt = null;
  return { order: clone(o) };
}

/**
 * Hand-over at the door: the code the customer read out, and the cash taken.
 *
 * Both halves are checked before anything is written, so a wrong code cannot bank the money and a
 * short payment cannot mark the order delivered.
 * @param {string} oid
 * @param {{ otp?: string, collectedPaise?: number|string, doorPhoto?: string|null }} [proof]
 */
export function completeDelivery(oid, { otp, collectedPaise, doorPhoto } = {}) {
  const o = db.orders.find((x) => x.id === oid);
  if (!o) return { error: { status: 404, code: 'NOT_FOUND', message: 'Order not found' } };
  if (o.status === 'DELIVERED')
    return { error: { status: 409, code: 'ALREADY_DELIVERED', message: 'Already delivered.' } };
  if (o.status !== 'OUT_FOR_DELIVERY')
    return {
      error: {
        status: 409,
        code: 'NOT_OUT_FOR_DELIVERY',
        message: 'Send the order out for delivery before completing it.',
      },
    };
  // A code that EXISTS is always checked, whether or not one would be required today.
  //
  // These used to be the same question, and they are not. What makes the app ask for a code is
  // `deliveryOtpPending` (serialize.js) — "this order carries a code" — while the check here was
  // gated on `doorCodeRequired`, the global setting. Switch the setting off after an order has gone
  // out and the two disagree: the driver is still shown the four-digit box, types anything at all,
  // and the comparison is skipped entirely. A tester entered a wrong code and the order went to
  // DELIVERED. So the setting now decides only whether a MISSING code is fatal; a present one is
  // always verified.
  //
  // A locked order refuses every code, the right one included — otherwise the lock would only slow
  // a guesser down rather than stop them (review #30).
  // Rapture7 WP-3: the customer asked for it to be left at the door, so nobody is there to read a
  // code out. The photo of the bag at the door is the proof instead. Only when the driver sends a
  // photo and no code — a driver who did hand it over can still type the code as usual.
  const leftAtDoor = o.address?.handover === 'DOOR' && !!doorPhoto && !String(otp || '').trim();
  if (!leftAtDoor && o.deliveryOtp && o.deliveryOtpLockedAt) return { error: deliveryCodeLocked() };
  if (!leftAtDoor && o.deliveryOtp && String(otp || '').trim() !== o.deliveryOtp)
    return wrongDeliveryCode(o);
  if (!leftAtDoor && doorCodeRequired(o)) {
    // No code on the order means it was dispatched while codes were switched OFF, and the setting
    // has been turned on since. The old guard was `enabled && o.deliveryOtp`, so that order sailed
    // through with no proof at all — the one case where proof is demanded is exactly the case where
    // it silently was not. Fail closed and say how to fix it: re-dispatching mints a code and sends
    // it to the customer.
    if (!o.deliveryOtp)
      return {
        error: {
          status: 409,
          code: 'DELIVERY_OTP_MISSING',
          message:
            'This order went out before door codes were required, so it has none. Send it out for delivery again to issue one.',
        },
      };
    if (String(otp || '').trim() !== o.deliveryOtp) return wrongDeliveryCode(o);
  }
  const due =
    o.paymentMethod === 'COD'
      ? Math.max(0, Number(o.totalPaise) - Number(o.codCollectedPaise || 0))
      : 0;
  if (due > 0) {
    const taken = Math.round(Number(collectedPaise));
    if (!Number.isFinite(taken) || taken < 0)
      return {
        error: { status: 422, code: 'VALIDATION', message: 'Enter the cash you collected.' },
      };
    // Refuse a short payment outright rather than silently recording a shortfall nobody chases.
    if (taken < due)
      return {
        error: {
          status: 422,
          code: 'COD_SHORT_PAYMENT',
          message: 'That is less than the amount due. Collect the full amount or contact support.',
          details: { duePaise: String(due), collectedPaise: String(taken) },
        },
      };
    // Review #11 (21 Nov 2026): and refuse MORE than is due. An over-entry (₹5,000 for ₹500, or the
    // note handed over before change) was banked as collected cash, so the order read as paid
    // beyond its total and cash reconciliation was out by the difference with nothing to explain
    // it. The figure is the cash KEPT, after change.
    if (taken > due)
      return {
        error: {
          status: 422,
          code: 'COD_OVER_PAYMENT',
          message:
            'That is more than the amount due. Enter the cash kept for this order, after giving change.',
          details: { duePaise: String(due), collectedPaise: String(taken) },
        },
      };
    o.codCollectedPaise = Number(o.codCollectedPaise || 0) + taken;
    o.codCollectedAt = new Date().toISOString();
  }
  const at = new Date().toISOString();
  o.status = 'DELIVERED';
  o.deliveredAt = at;
  o.deliveryOtp = null; // spent
  // The door photo rides on the DELIVERED step: the timeline is saved with the order, so no new
  // database column is needed.
  o.timeline.push({
    status: 'DELIVERED',
    at,
    ...(leftAtDoor ? { leftAtDoor: true, doorPhoto: String(doorPhoto) } : {}),
  });
  if (orderPersist) persist.orderUpsert(o);
  const delivered = clone(o);
  // Sync the microgreens box tracker when this was a subscription box order. Listeners never throw.
  if (o.subscriptionId && o.boxId)
    for (const fn of orderDeliveredListeners) {
      try {
        fn(delivered);
      } catch {
        /* a tracker-sync failure must never fail the delivery itself */
      }
    }
  return { order: delivered };
}

/**
 * Attach a complaint to an order: what the customer said, and the photographs they sent.
 *
 * Only ever appends. A report is a record of something the customer told us at a moment in time —
 * editing or replacing one would destroy the only evidence there is.
 */
export function addOrderIssue(oid, { reason, note, photos }) {
  const o = db.orders.find((x) => x.id === oid);
  if (!o) return null;
  const issue = {
    id: id('iss', 8),
    reason: reason || 'OTHER',
    note: note || null,
    photos: Array.isArray(photos) ? photos.slice(0, 5) : [],
    status: 'OPEN',
    createdAt: new Date().toISOString(),
    resolvedAt: null,
    resolution: null,
  };
  o.issues = [...(o.issues || []), issue];
  if (orderPersist) persist.orderUpsert(o);
  return clone(issue);
}

/**
 * Every complaint across every order, newest first, with the delivery it is about.
 *
 * Complaints used to be reachable only from inside the order they sit on, which meant an operator
 * could only find one by already knowing which order to open, or by catching the push the moment it
 * arrived. A complaint nobody can find is a complaint nobody answers, so this flattens them into a
 * queue and carries just enough of the order to act on it — who, where, which delivery, how much.
 *
 * @param {{ status?: 'OPEN'|'RESOLVED'|'DECLINED', limit?: number }} [q]
 */
export function listOrderIssues({ status, limit = 200 } = {}) {
  const out = [];
  for (const o of db.orders) {
    for (const issue of o.issues || []) {
      if (status && issue.status !== status) continue;
      out.push({
        ...clone(issue),
        order: {
          id: o.id,
          orderNumber: o.orderNumber,
          customerName: o.customerName || null,
          mobile: o.mobile || null,
          totalPaise: o.totalPaise,
          deliveredAt: o.deliveredAt || null,
          deliveryDate: o.deliveryDate || null,
          window: o.window || null,
          community: o.address?.community || o.address?.communityName || null,
          block: o.address?.block || null,
          flat: o.address?.flat || null,
        },
      });
    }
  }
  // Newest first. An OPEN complaint is the only kind anyone is waiting on, so the caller filters
  // rather than this sorting by status and hiding the ordering it actually wants.
  out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return out.slice(0, Math.max(1, Math.min(500, Number(limit) || 200)));
}

/** How many complaints are still unanswered — for the badge on the operator's nav. */
export function openIssueCount() {
  let n = 0;
  for (const o of db.orders) for (const i of o.issues || []) if (i.status === 'OPEN') n += 1;
  return n;
}

/** The operator's answer. Also append-only in spirit: the report itself is never rewritten. */
export function resolveOrderIssue(oid, issueId, { status, resolution }) {
  const o = db.orders.find((x) => x.id === oid);
  if (!o) return null;
  const issue = (o.issues || []).find((i) => i.id === issueId);
  if (!issue) return null;
  issue.status = status;
  issue.resolution = resolution || null;
  issue.resolvedAt = new Date().toISOString();
  if (orderPersist) persist.orderUpsert(o);
  return clone(issue);
}

// ── window bookings ─────────────────────────────────────────────────────────
// Consumed capacity is DERIVED from the orders themselves, never kept as a separate counter. An
// order holds its slot while it's live and frees it the moment it's cancelled or its payment fails;
// and because orders are persisted, capacity is correct after a restart. (The old in-memory counter
// only ever went up — cancelled orders kept their slot — and reset to zero on every deploy, so the
// same window could be sold twice.)
const HOLDS_SLOT = new Set([
  'PENDING_PAYMENT',
  'CONFIRMED',
  'PACKING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
]);
/**
 * Quantity of one product already committed by live orders for a delivery date. dailyCap used to be
 * checked only per cart line ("no single line above the cap"), so five customers could each order the
 * whole cap for the same day and procurement saw 6× the farm's limit.
 */
export function orderedQtyFor(productId, deliveryDate) {
  let q = 0;
  for (const o of db.orders) {
    if (o.deliveryDate !== deliveryDate || !HOLDS_SLOT.has(o.status)) continue;
    for (const it of o.items) if (it.productId === productId) q += Number(it.quantity);
  }
  return q;
}
/**
 * Committed quantity per product for ONE delivery date, in a single pass.
 * Checkout validates every basket line against the farm's daily cap; calling orderedQtyFor per line
 * re-scanned the whole order book once per line (an 8-line basket = 8 full scans, during the
 * pre-cut-off rush). Build this once per checkout and look lines up in O(1).
 * @returns {Map<string, number>} productId -> quantity already committed
 */
export function orderedQtyIndex(deliveryDate) {
  const m = new Map();
  for (const o of db.orders) {
    if (o.deliveryDate !== deliveryDate || !HOLDS_SLOT.has(o.status)) continue;
    for (const it of o.items) m.set(it.productId, (m.get(it.productId) || 0) + Number(it.quantity));
  }
  return m;
}
export const bookedFor = (communityId, date, window) => {
  let n = 0;
  for (const o of db.orders) {
    if (
      o.deliveryDate === date &&
      o.window === window &&
      o.address?.communityId === communityId &&
      HOLDS_SLOT.has(o.status)
    )
      n += 1;
  }
  return n;
};
/**
 * One pass over the order book for ONE community, returning a bookedFor-shaped lookup.
 * generateWindows needs a count for each of its 28 windows; passing it `bookedFor` meant 28 full
 * scans of the whole order book on every app open. Scoping to the community lets the common case
 * (an order belonging to one of the other communities) bail out on a single property compare,
 * before any key is built.
 * @param {string} communityId
 * @returns {(communityId: string, date: string, window: string) => number}
 */
export function bookedIndex(communityId) {
  const m = new Map();
  for (const o of db.orders) {
    if (o.address?.communityId !== communityId) continue;
    if (!HOLDS_SLOT.has(o.status)) continue;
    const key = `${o.deliveryDate}|${o.window}`;
    m.set(key, (m.get(key) || 0) + 1);
  }
  return (_cid, date, window) => m.get(`${date}|${window}`) || 0;
}

/**
 * The live order array, NOT cloned — read-only, for internal scans that would otherwise pay to deep
 * clone the entire order book (listOrders does JSON round-trip). Never mutate the result; go through
 * patchOrder so the write reaches Postgres.
 */
export const rawOrders = () => db.orders;

export { db };
