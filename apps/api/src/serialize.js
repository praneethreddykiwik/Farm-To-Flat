/**
 * Serialisers — the ONLY place internal rows become wire JSON, and the place the customer/operator
 * field split is enforced.
 *
 * NON-NEGOTIABLE: the customer-facing serialiser never emits `costPaise`, `margin*`, or any
 * procurement figure. The admin serialiser is the operator panel and DOES expose cost + margin, so
 * Tharun can price. There is a test (serialize.test.js) that greps the public shape for leaks.
 */
import { gateTraits } from './lib/category-gates.js';
import { getCommunity, getProduct, rawCategories } from './store.js';
import { shortsOf, trackerFor } from './lib/tracker.js';
import { money } from './lib/money.js';
import { proxyImageUrl } from './lib/public-image.js';
import { orderBill, taxRatesOf } from './lib/charges.js';
import { categoryName, productName } from './lib/i18n.js';
import { badgesFor } from './lib/knowledge.js';
import { communityWindows, cutoffMsFor } from './lib/windows.js';
import { DEFAULT_RADIUS_M, communityGeo } from './lib/geo.js';
import { geoTableReady } from './demand-store.js';
import { todayISO } from './lib/dates.js';
import { getSettings } from './ops-store.js';

const rupees = (paise) => `₹${Math.round(Number(paise) / 100).toLocaleString('en-IN')}`;

/** Human "what you get" line for a coupon, e.g. "10% off", "₹100 off", "Free coriander". */
export function couponDiscountText(c) {
  if (c.type === 'PERCENT') return `${Math.round(c.valueBp / 100)}% off`;
  if (c.type === 'FLAT') return `${rupees(c.valuePaise)} off`;
  if (c.type === 'FREE_ITEM') return `Free ${getProduct(c.freeProductId)?.name || 'item'}`;
  return c.label || 'Discount';
}

/**
 * Customer-facing coupon — terms only, never internal caps. `unlockText` tells the shopper exactly
 * what's needed, e.g. "Spend ₹500 to unlock" or (when their basket already qualifies) null.
 */
export function couponPublic(c, subtotalPaise = 0) {
  const min = Number(c.minOrderPaise || 0);
  const met = Number(subtotalPaise) >= min;
  return {
    code: c.code,
    label: c.label || couponDiscountText(c),
    type: c.type,
    discountText: couponDiscountText(c),
    minOrderPaise: money(min),
    minOrderText: min > 0 ? `Spend ${rupees(min)} to unlock` : 'No minimum',
    unlockText:
      !met && min > 0 ? `Add ${rupees(min - Number(subtotalPaise))} more to unlock` : null,
    meetsMinimum: met,
    expiresAt: c.expiresAt,
  };
}

/** Operator coupon — the full row incl. caps and redemption count. */
export function couponAdmin(c) {
  return {
    code: c.code,
    label: c.label || couponDiscountText(c),
    type: c.type,
    valueBp: c.valueBp ?? null,
    valuePaise: c.valuePaise != null ? money(c.valuePaise) : null,
    freeProductId: c.freeProductId ?? null,
    discountText: couponDiscountText(c),
    minOrderPaise: money(c.minOrderPaise || 0),
    expiresAt: c.expiresAt,
    globalCap: c.globalCap ?? null,
    redeemedCount: c.redeemedCount ?? 0,
    isActive: c.isActive !== false,
    // R16: which world the code belongs to — 'ORDER' (cart/launch) or 'SUBSCRIPTION' (microgreens).
    appliesTo: c.appliesTo || 'ORDER',
  };
}

// Read from the live list on every call. This used to be a copy taken the first time anything was
// serialised and kept until the next deploy, so a category added, renamed or re-coloured in the
// console never reached the catalogue: its products went out with no category name and no tint
// (sweep 8 Dec 2026).
const cats = () => rawCategories();
const tintFor = (categoryId) => cats().find((c) => c.id === categoryId)?.tint;
const catName = (categoryId) => cats().find((c) => c.id === categoryId)?.name;

/** Customer-facing product. Must match apps/customer/src/api/mock/server.js serialiseProduct. */
export function productPublic(p) {
  return {
    id: p.id,
    name: p.name,
    // Every language ships with every product rather than the catalog being re-fetched per
    // language: switching is then instant and works offline on the cached catalog, and one shopper
    // changing language cannot evict another's cache. Omitted when it would just repeat `name`.
    names: {
      hi: productName(p, 'hi') === p.name ? undefined : productName(p, 'hi'),
      te: productName(p, 'te') === p.name ? undefined : productName(p, 'te'),
    },
    aliases: p.aliases,
    categoryId: p.category,
    categoryName: catName(p.category),
    categoryNames: {
      hi: categoryName(p.category, catName(p.category), 'hi'),
      te: categoryName(p.category, catName(p.category), 'te'),
    },
    tint: tintFor(p.category),
    unit: p.unit,
    increment: p.increment,
    pricePaise: money(p.pricePaise),
    dailyCap: p.dailyCap,
    farm: p.farm,
    // Proxied, never the raw Supabase URL — keeps the storage host out of this (unauthenticated) response.
    image: proxyImageUrl(p.image),
    blurhash: p.blurhash || null,
    variableWeight: !!p.variableWeight,
    diet: dietOf(p),
    isSeasonal: !!p.isSeasonal,
    isActive: p.isActive !== false,
    availability: p.availability || (p.isActive === false ? 'HIDDEN' : 'AVAILABLE'),
    // Dairy and meat (lib/category-gates.js): kept chilled, never "harvested", with their source.
    ...(gateTraits(p) || {}),
    // Up to two computed nutrition badges ("Naturally high in vitamin C") for tiles and the seasonal
    // rail. The full card — story, storage, recipe — is fetched per product from /catalog/:id/knowledge.
    goodToKnow: badgesFor(p),
  };
}

/** Veg / non-veg. Explicit p.diet wins; otherwise everything in Meat & fish is non-veg, rest veg. */
export function dietOf(p) {
  if (p.diet === 'VEG' || p.diet === 'NONVEG') return p.diet;
  return p.category === 'cat_meat' ? 'NONVEG' : 'VEG';
}

/** Operator product — everything the public shape has, PLUS cost and derived margin. */
export function productAdmin(p) {
  const price = Math.round(p.pricePaise);
  const cost = Math.round(p.costPaise ?? 0);
  const marginPaise = price - cost;
  const marginPct = price > 0 ? Math.round((marginPaise / price) * 1000) / 10 : 0;
  return {
    ...productPublic(p),
    costPaise: money(cost),
    marginPaise: money(marginPaise),
    marginPct,
    bufferPct: p.bufferPct ?? 10,
    createdAt: p.createdAt,
  };
}

export function categoryPublic(c) {
  return { id: c.id, name: c.name, tint: c.tint, order: c.order };
}

export function communityPublic(c) {
  return {
    id: c.id,
    name: c.name,
    area: c.area,
    blocks: c.blocks,
    deliveryDays: c.deliveryDays,
    // The windows this community actually runs, in the order of the day. Public because the app
    // names and describes them to the customer; a client that predates this ignores it and falls
    // back to the two it shipped with.
    windows: communityWindows(c).map((w) => ({
      key: w.key,
      label: w.label,
      hours: w.hours,
      start: w.start,
      end: w.end,
    })),
    // Where the community is: a pin and how far it reaches. Public on purpose — these are the
    // addresses of apartment complexes, and sending them lets the app answer "am I in one of
    // these?" ON THE PHONE, without the customer's location ever leaving it. Null until an
    // operator sets it, and then the app simply cannot recognise this community by location.
    geo: communityGeo(c),
  };
}

export function communityAdmin(c) {
  const geo = communityGeo(c);
  return {
    ...communityPublic(c),
    lat: geo ? geo.lat : null,
    lng: geo ? geo.lng : null,
    radiusM: geo ? geo.radiusM : DEFAULT_RADIUS_M,
    // False only when a database is connected and its CommunityGeo table has not been created:
    // the console says so instead of offering a Save that cannot stick.
    canSaveLocation: geoTableReady(),
    // Operator view carries the cut-off too — that is the field the admin edits.
    windows: communityWindows(c),
    orderLeadDays: c.orderLeadDays ?? 1,
    // Retained so a client built against the two-column shape keeps rendering. Both mirror the
    // MORNING / EVENING entries above while those exist.
    morningCutoff: c.morningCutoff,
    eveningCutoff: c.eveningCutoff,
    cutoffWarningMinutes: c.cutoffWarningMinutes,
    isActive: c.isActive !== false,
  };
}

function orderItems(items) {
  return items.map((it) => ({
    id: it.id,
    productId: it.productId,
    name: it.name,
    unit: it.unit,
    quantity: it.quantity,
    unitPricePaise: money(it.unitPricePaise),
    lineTotalPaise: money(it.lineTotalPaise),
    note: it.note || null,
    ...(it.free ? { free: true } : {}),
  }));
}

/**
 * Customer view of a customer (contract shape).
 * @param {any} c
 * @param {{ isNew?: boolean, hasAddress?: boolean }} [flags]
 */
export function customerPublic(c, { isNew, hasAddress } = {}) {
  return {
    id: c.id,
    mobile: c.mobile,
    name: c.name ?? null,
    email: c.email ?? null,
    hasAddress: !!hasAddress,
    ...(isNew !== undefined ? { isNew } : {}),
  };
}

/** Customer-facing order line — NEVER emits cost/margin. */
/**
 * Order lines snapshot the English name at the time of ordering, which is right for price and
 * quantity — those must never move after the fact — but wrong for the NAME, which is a label, not a
 * fact about the order. A shopper in Telugu placed an order and then found every line in the order
 * screen reading "Chicken curry cut", "Rohu Fish", "Banana" while the header above them was in
 * Telugu, because the translations only ever travelled with the catalog.
 *
 * So the lines carry them too, looked up by product. A product since delisted simply has no
 * translation to offer and falls back to the stored English, which is the same thing the catalog
 * does.
 */
function lineNames(productId) {
  const p = productId && getProduct(productId);
  if (!p) return undefined;
  const hi = productName(p, 'hi');
  const te = productName(p, 'te');
  return {
    hi: hi === p.name ? undefined : hi,
    te: te === p.name ? undefined : te,
  };
}

function orderItemsCustomer(items) {
  return items.map((it) => ({
    id: it.id,
    productId: it.productId,
    name: it.name,
    names: lineNames(it.productId),
    unit: it.unit,
    increment: it.increment,
    image: proxyImageUrl(it.image),
    blurhash: it.blurhash ?? null,
    tint: it.tint,
    variableWeight: !!it.variableWeight,
    quantity: it.quantity,
    unitPricePaise: money(it.unitPricePaise),
    lineTotalPaise: money(it.lineTotalPaise),
    note: it.note || null,
    // A coupon's gift, at ₹0. Said out loud so the app can leave it out of "order again": it came
    // with the coupon, not from the basket, and re-adding it would charge full price for it.
    ...(it.free ? { free: true } : {}),
  }));
}

/**
 * The fee lines and tax of an order, in the shape the basket already uses for a quote, so the app
 * prints a placed order's bill with the same rows it printed before the order was placed.
 * Delivery, when charged, is one of the lines.
 */
function billFields(o) {
  const b = orderBill(o);
  return {
    chargeLines: b.lines.map((l, i) => ({
      id: `l${i}`,
      label: l.label,
      amountPaise: money(l.amountPaise),
    })),
    taxLabel: b.taxLabel,
    taxPaise: money(b.taxPaise),
    // The rates the tax was worked out at, so the bill can say what the figure is a percentage of.
    taxRates: taxRatesOf(b.taxPaise, b.taxBreakdown),
  };
}

/** Customer-facing order (contract Order shape). No cost/margin fields. */
/** @param {any} o */
function windowInfoOf(o) {
  try {
    const cid = o.address?.communityId;
    const c = cid ? getCommunity(cid) : null;
    const w = c ? communityWindows(c).find((x) => x.key === o.window) : null;
    return w ? { label: w.label, hours: w.hours } : null;
  } catch {
    return null;
  }
}

export function orderCustomer(o) {
  return {
    id: o.id,
    orderNumber: o.orderNumber,
    status: o.status,
    items: orderItemsCustomer(o.items),
    subtotalPaise: money(o.subtotalPaise),
    couponDiscountPaise: money(o.couponDiscountPaise || 0),
    deliveryChargePaise: money(o.deliveryChargePaise || 0),
    ...billFields(o),
    totalPaise: money(o.totalPaise),
    walletAppliedPaise: money(o.walletAppliedPaise || 0),
    gatewayAmountPaise: money(o.gatewayAmountPaise || 0),
    couponCode: o.couponCode || null,
    deliveryDate: o.deliveryDate,
    window: o.window,
    // The window's name and hours as the community runs it now, so the order screen shows the
    // operator's real times (7 to 11), not the app's built-in fallback. Null when the window was
    // removed since; the app then shows no hours rather than guessing.
    windowInfo: windowInfoOf(o),
    deliveryNote: o.deliveryNote || null,
    address: o.address,
    createdAt: o.createdAt,
    // The door photo's storage path is turned into a short-lived link by linkOrderIssuePhotos;
    // the raw path is kept off the timeline that goes out.
    timeline: (o.timeline || []).map(({ doorPhoto: _p, ...t }) => t),
    ...handoverFields(o),
    // WP-13: the farm-to-door tracker (customer only).
    tracker: trackerFor(o, { pastCutoff: pastCutoff(o) }),
    cancelRequested: !!o.cancelRequested,
    cancelReason: o.cancelReason || null,
    paymentMethod: o.paymentMethod || 'PREPAID',
    codDuePaise: money(codDuePaise(o)),
    // The code the customer reads out at the door. Only ever on THEIR OWN order, and only while it
    // is actually on the way — there is nothing to prove before that and nothing after.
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
    // Mirrors the cancel route exactly: free until the packing bench, refused after. Kept in step
    // with it so the app never offers a button the server will reject.
    // WP-2 (row 13): free cancellation closes at the cut-off (9 PM by default), not at packing.
    canCancel:
      // A failed payment is already dead and already refunded: there is nothing left to cancel.
      !['DELIVERED', 'CANCELLED', 'PACKING', 'OUT_FOR_DELIVERY', 'PAYMENT_FAILED'].includes(
        o.status,
      ) &&
      !o.cancelRequested &&
      !(o.status === 'CONFIRMED' && pastCutoff(o)),
    // After the cut-off or from the packing bench the customer can still ASK. Separate flag so the
    // app can word the button honestly — "Request cancellation" — and stop offering it once asked.
    canRequestCancel:
      (['PACKING', 'OUT_FOR_DELIVERY'].includes(o.status) ||
        (o.status === 'CONFIRMED' && pastCutoff(o))) &&
      !o.cancelRequested,
    // The instant orders for this window were fixed; the app says "change until 9 PM".
    editableUntil: (() => {
      const ms = cutoffOf(o);
      return ms == null ? null : new Date(ms).toISOString();
    })(),
    canRemoveItems: o.status === 'CONFIRMED' && !pastCutoff(o),
    // Items can be ADDED only while the order sits CONFIRMED (before the packing bench). This is the
    // status half of the gate; the edit window's cut-off is re-checked authoritatively on submit, so
    // the app may still get an ORDER_CUTOFF_PASSED if the slot closed since the screen last loaded —
    // same contract as canCancel, where the server is the final word.
    canAddItems: o.status === 'CONFIRMED' && !pastCutoff(o),
    ...complaintFields(o),
  };
}

/** WP-3: until when a problem can be reported, and whether a photo is needed (Admin settings). */
function complaintFields(o) {
  const s = getSettings('complaints');
  const h = Number(s.windowHours) > 0 ? Number(s.windowHours) : 3;
  const at = Date.parse(o.deliveredAt || '');
  return {
    complaintWindowHours: h,
    photoRequired: s.photoRequired !== false,
    reportUntil:
      o.status === 'DELIVERED' && Number.isFinite(at)
        ? new Date(at + h * 3600 * 1000).toISOString()
        : null,
    // The server decides; the app only hides the form once the window has closed.
    canReport:
      o.status === 'DELIVERED' && (!Number.isFinite(at) || Date.now() < at + h * 3600 * 1000),
  };
}

/** WP-3: how the customer wanted it handed over, and the door photo if the bag was left. */
function handoverFields(o) {
  const step = (o.timeline || []).find((t) => t?.status === 'DELIVERED' && t.leftAtDoor);
  return {
    handover: o.address?.handover === 'DOOR' ? 'DOOR' : 'HAND',
    leftAtDoor: !!step,
    doorPhoto: step?.doorPhoto || null,
    // WP-13: the checkout choice for a short item (older orders: the money back).
    onShort: o.address?.onShort === 'REPLACE' ? 'REPLACE' : 'REFUND',
    shorts: shortsOf(o),
  };
}

const cutoffOf = (o) => cutoffMsFor(getCommunity(o.address?.communityId), o.deliveryDate, o.window);
/** True once the order's window has passed its cut-off. Unknown window → not past (server decides). */
const pastCutoff = (o) => {
  const ms = cutoffOf(o);
  return ms != null && Date.now() >= ms;
};

/**
 * Cash still owed at the door. Zero on a prepaid order, and zero again once a cash order has been
 * settled — always the OUTSTANDING amount, never the order value, so the person collecting cannot
 * read a settled order as still owing.
 */
export const codDuePaise = (o) =>
  o.paymentMethod === 'COD'
    ? Math.max(0, Number(o.totalPaise) - Number(o.codCollectedPaise || 0))
    : 0;

/** Operator order — used by the admin order list + fulfilment screens. */
/**
 * An order whose delivery date has passed while it was still open.
 *
 * These accumulate silently: nothing in the lifecycle retires a CONFIRMED or PACKING order the way
 * expirePendingOrders retires an abandoned checkout. On live data there were PACKING orders three
 * weeks old, two of them carrying cancellation requests nobody had answered.
 *
 * It is DERIVED, never stored, and nothing acts on it automatically. Closing one of these means
 * deciding whether a real customer was delivered to or owed a refund, and that is a judgement with
 * money attached — the board's job is to stop them being invisible, not to guess.
 */
export const orderIsStale = (o, today) =>
  ['CONFIRMED', 'PACKING', 'OUT_FOR_DELIVERY'].includes(o.status) && o.deliveryDate < today;

// "Today" is the IST business day, not the UTC date: between 00:00 and 05:30 IST the UTC date is
// still yesterday, so yesterday's open orders were not yet shown as past their day (review #19,
// 21 Nov 2026).
export function orderAdmin(o, today = todayISO()) {
  return {
    stale: orderIsStale(o, today),
    id: o.id,
    orderNumber: o.orderNumber,
    status: o.status,
    // First-ever order from this customer — surfaced as a "new customer" badge in the console, on the
    // delivery/fulfilment screens and in procurement so a welcome goodie can be added.
    firstOrder: !!o.isFirstOrder,
    customerName: o.customerName,
    mobile: o.mobile,
    items: orderItems(o.items),
    itemCount: o.items.length,
    subtotalPaise: money(o.subtotalPaise),
    couponDiscountPaise: money(o.couponDiscountPaise || 0),
    deliveryChargePaise: money(o.deliveryChargePaise || 0),
    ...billFields(o),
    totalPaise: money(o.totalPaise),
    couponCode: o.couponCode || null,
    deliveryDate: o.deliveryDate,
    window: o.window,
    deliveryNote: o.deliveryNote || null,
    address: o.address,
    createdAt: o.createdAt,
    // The door photo's storage path is turned into a short-lived link by linkOrderIssuePhotos;
    // the raw path is kept off the timeline that goes out.
    timeline: (o.timeline || []).map(({ doorPhoto: _p, ...t }) => t),
    ...handoverFields(o),
    cancelRequested: !!o.cancelRequested,
    cancelReason: o.cancelReason || null,
    cancelRequestedAt: o.cancelRequestedAt || null,
    paymentMethod: o.paymentMethod || 'PREPAID',
    // What to take at the door, and what has already been taken.
    codDuePaise: money(codDuePaise(o)),
    codCollectedPaise: money(o.codCollectedPaise || 0),
    codCollectedAt: o.codCollectedAt || null,
    // Whether a code is waiting to be read out — never the code itself. Handing the operator the
    // digits would defeat the point: it is proof the CUSTOMER was at the door.
    deliveryOtpPending: !!(o.status === 'OUT_FOR_DELIVERY' && o.deliveryOtp),
    // Too many wrong codes (review #30): the console can show why the hand-over is refused.
    deliveryCodeLocked: !!o.deliveryOtpLockedAt,
    deliveryCodeAttempts: Number(o.deliveryOtpAttempts || 0),
    deliveredAt: o.deliveredAt || null,
    issues: (o.issues || []).map(issueAdmin),
  };
}

/**
 * One complaint as the operator sees it.
 *
 * Whitelisted rather than passed through: the raw issue object used to go out verbatim, so every
 * field ever added to a complaint — including anything internal a later change puts there — shipped
 * to the panel by default. Listing the fields means adding one is a decision.
 */
export function issueAdmin(i) {
  return {
    id: i.id,
    reason: i.reason,
    note: i.note || null,
    photos: i.photos || [],
    status: i.status,
    createdAt: i.createdAt,
    resolvedAt: i.resolvedAt || null,
    resolution: i.resolution || null,
    // Present only on the cross-order queue, which attaches the delivery it is about.
    ...(i.order ? { order: i.order } : {}),
  };
}
