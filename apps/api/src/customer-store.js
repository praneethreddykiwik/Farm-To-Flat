/**
 * Customer-scoped in-memory state for the contract routes (auth, profile, addresses, cart, wallet).
 * Orders live in store.js (shared with admin). This is the seam Adnan's auth + wallet services and
 * the Prisma tables replace; the shapes and rules mirror apps/customer/src/api/mock/server.js so the
 * app runs against this API unchanged (EXPO_PUBLIC_USE_MOCKS=0). Money is integer paise.
 */
import { randomInt, createHash, timingSafeEqual } from 'node:crypto';
import {
  adjustCouponRedemption,
  constants,
  getProduct,
  listCommunities,
  listCoupons,
  rawCategories,
} from './store.js';
import { id, shortId } from './lib/ids.js';
import { channelStatus, deliverOtp, msg91Enabled } from './lib/msg91.js';
import { IS_PROD, IS_TEST } from './lib/env.js';
import { findStaffByMobile } from './access-store.js';
import {
  persist,
  drainChain,
  getOtpChallenge,
  getSession,
  getCart,
  peekRateBucket,
} from './persistence.js';
import { takeDaily } from './lib/spend-cap.js';
import { putOpsSoft, removeOps } from './ops-store.js';
import { deleteSubscriptionsForCustomer } from './demand-store.js';
import { servingCommunity } from './lib/geo.js';
import { reportError } from './lib/sentry.js';
import { maskMobileForLog } from './lib/log-mask.js';
import { parseOtpAllowlist } from './lib/validators.js';
import { priceBreakdown, taxRatesOf } from './lib/charges.js';
import { proxyImageUrl } from './lib/public-image.js';
import { productName } from './lib/i18n.js';
import { firstOrderFreeItem, launchOfferFor } from './lib/launch-offer.js';
import { couponDiscountText } from './serialize.js';
import { gateAllows } from './lib/category-gates.js';

const DEV_OTP = '123456';

const cs = {
  /** mobile -> { otp, attempts, expiresAt } */
  otp: new Map(),
  /** mobile -> [timestamps] — OTP request rate limiter */
  otpRate: new Map(),
  /** mobile -> timestamps of WRONG codes in the last hour (survives a fresh code request) */
  otpFails: new Map(),
  /** customerId -> customer */
  customers: new Map(),
  /** mobile -> customerId */
  byMobile: new Map(),
  /** accessToken -> { customerId, refreshToken } */
  sessions: new Map(),
  /** refreshToken -> customerId */
  refresh: new Map(),
  /** customerId -> Address[] */
  addresses: new Map(),
  /** customerId -> { items:[{id,productId,quantity,note}], couponCode } */
  carts: new Map(),
  /** customerId -> { balancePaise, ledger:[] } */
  wallets: new Map(),
  /** customerId -> Set(couponCode) */
  redemptions: new Map(),
  /** customerId -> Set(expoPushToken) */
  devices: new Map(),
  /** customerId -> Notification[] (oldest first; the feed reverses for display) */
  notifications: new Map(),
  /** customerId -> MealLog[] (meal-plan adherence check-ins) */
  mealLogs: new Map(),
  /** paymentId -> { purpose, orderId?, amountPaise, status, razorpayOrderId, customerId } */
  payments: new Map(),
};

/** How many entries each in-memory customer map holds — counts only, no copies (review #16). */
export function customerStoreSizes() {
  const out = {};
  for (const [name, v] of Object.entries(cs)) if (v instanceof Map) out[name] = v.size;
  return out;
}

const cart = (cid) =>
  cs.carts.get(cid) || cs.carts.set(cid, { items: [], couponCode: null }).get(cid);
/** Write the basket through to Supabase. Every mutation below ends with one of these. */
const saveCart = (cid) => persist.cartSave(cid, cart(cid));
/**
 * Pre-warm a customer's basket from the shared store (slice 5 of the single-server → multi-server
 * move). Call this before reading a cart in a request handler: an instance that booted before the
 * customer last changed their basket (on another server) has only an empty copy in memory and would
 * show an empty basket. We adopt the stored basket only when our local copy is empty/absent AND the
 * store has items — a non-empty local copy is always at least as fresh as the (write-behind) store,
 * so this never clobbers an unflushed local change. Residual, accepted: a basket EMPTIED on another
 * instance isn't seen here until the next local change (no cross-instance invalidation) — the known
 * last-mile limitation for carts. No-op without a database (single server, correct).
 * @param {string} cid
 */
export async function ensureCartLoaded(cid) {
  const local = cs.carts.get(cid);
  if (local && local.items.length) return;
  const row = await getCart(cid);
  if (row && row.items.length) cs.carts.set(cid, { items: row.items, couponCode: row.couponCode });
}
const wallet = (cid) =>
  cs.wallets.get(cid) || cs.wallets.set(cid, { balancePaise: 0, ledger: [] }).get(cid);
/**
 * Idempotency keys of every wallet movement already applied, per customer. The database refuses a
 * second row with the same key; this makes memory refuse it too, so the balance cannot rise for a
 * movement the ledger table will not record.
 */
const ledgerKeys = new Map();
const keysOf = (cid) => ledgerKeys.get(cid) || ledgerKeys.set(cid, new Set()).get(cid);
const defaultLedgerKey = (cid, source, direction, ref, amount) =>
  `${cid}:${source}:${direction}:${ref || 'none'}:${amount}`;
const redemptions = (cid) => cs.redemptions.get(cid) || cs.redemptions.set(cid, new Set()).get(cid);

/**
 * A wallet's history at boot: every row of the ledger table, plus any entry that exists only in the
 * old JSON copy (from before the table). Newest first. Also records each movement's idempotency key.
 */
function mergeLedger(cid, rows, legacy) {
  const keys = keysOf(cid);
  const out = [];
  const seen = new Set();
  for (const r of rows || []) {
    seen.add(r.id);
    keys.add(r.idempotencyKey);
    out.push({
      id: r.id,
      direction: r.direction,
      amountPaise: String(r.amountPaise),
      balanceAfterPaise: String(r.balanceAfterPaise),
      source: r.source,
      reference: r.reference ?? null,
      note: r.note ?? null,
      createdAt: r.createdAt?.toISOString?.() || r.createdAt,
    });
  }
  for (const e of Array.isArray(legacy) ? legacy : []) {
    if (!e || seen.has(e.id)) continue;
    keys.add(defaultLedgerKey(cid, e.source, e.direction, e.reference, Number(e.amountPaise)));
    out.push(e);
  }
  return out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

/**
 * Load customers, addresses, wallets, sessions, devices, redemptions, payments and BASKETS from
 * Supabase into the in-memory cache at boot. OTPs stay ephemeral (never persisted). Called once by
 * boot(). Baskets used to be ephemeral too, which meant every restart — and on the free plan every
 * overnight idle spin-down — silently emptied the basket of everyone mid-shop.
 */
export function hydrateCustomerData({
  customers,
  addresses,
  sessions,
  devices,
  redemptions,
  payments,
  carts,
  notifications,
  mealLogs,
  ledgerEntries,
}) {
  const communities = listCommunities();
  const comm = (cid) => communities.find((c) => c.id === cid);
  cs.carts = new Map(
    (carts || []).map((r) => [
      r.customerId,
      { items: Array.isArray(r.items) ? r.items : [], couponCode: r.couponCode || null },
    ]),
  );
  cs.customers = new Map();
  cs.byMobile = new Map();
  cs.wallets = new Map();
  cs.addresses = new Map();
  cs.refresh = new Map();
  cs.devices = new Map();
  cs.notifications = new Map();
  cs.mealLogs = new Map();
  cs.redemptions = new Map();
  cs.payments = new Map();
  ledgerKeys.clear();
  const rowsByCustomer = new Map();
  for (const r of ledgerEntries || []) {
    const list =
      rowsByCustomer.get(r.customerId) || rowsByCustomer.set(r.customerId, []).get(r.customerId);
    list.push(r);
  }
  for (const c of customers) {
    cs.customers.set(c.id, {
      id: c.id,
      mobile: c.mobile,
      name: c.name ?? null,
      email: c.email ?? null,
      createdAt: c.createdAt?.toISOString?.() || c.createdAt,
    });
    cs.byMobile.set(c.mobile, c.id);
    cs.wallets.set(c.id, {
      balancePaise: c.walletBalancePaise ?? 0,
      ledger: mergeLedger(c.id, rowsByCustomer.get(c.id), c.walletLedger),
    });
  }
  for (const a of addresses) {
    const co = comm(a.communityId);
    const list =
      cs.addresses.get(a.customerId) || cs.addresses.set(a.customerId, []).get(a.customerId);
    list.push({
      id: a.id,
      communityId: a.communityId,
      communityName: co?.name,
      area: co?.area,
      block: a.block,
      flat: a.flat,
      floor: a.floor ?? null,
      landmark: a.landmark ?? null,
      recipientName: a.recipientName ?? null,
      contactNumber: a.contactNumber ?? null,
      isDefault: !!a.isDefault,
    });
  }
  for (const s of sessions) {
    // Drop already-expired refresh tokens at boot rather than hydrating them as valid.
    const exp = new Date(s.expiresAt).getTime();
    if (Number.isFinite(exp) && exp > Date.now())
      cs.refresh.set(s.refreshToken, { customerId: s.customerId, expiresAt: exp });
  }
  for (const d of devices) {
    const set =
      cs.devices.get(d.customerId) || cs.devices.set(d.customerId, new Set()).get(d.customerId);
    set.add(d.expoPushToken);
  }
  for (const n of notifications || []) {
    const list =
      cs.notifications.get(n.customerId) ||
      cs.notifications.set(n.customerId, []).get(n.customerId);
    list.push({
      id: n.id,
      customerId: n.customerId,
      type: n.type,
      title: n.title,
      body: n.body,
      data: n.data ?? {},
      readAt: n.readAt ? new Date(n.readAt).toISOString() : null,
      createdAt: n.createdAt ? new Date(n.createdAt).toISOString() : new Date().toISOString(),
    });
  }
  // keep each feed oldest-first and bounded
  for (const [cid, list] of cs.notifications) {
    list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    if (list.length > NOTIF_MAX) list.splice(0, list.length - NOTIF_MAX);
    cs.notifications.set(cid, list);
  }
  for (const m of mealLogs || []) {
    const list =
      cs.mealLogs.get(m.customerId) || cs.mealLogs.set(m.customerId, []).get(m.customerId);
    list.push({
      id: m.id,
      customerId: m.customerId,
      date: m.date,
      slot: m.slot,
      mealName: m.mealName ?? null,
      status: m.status,
      plannedKcal: m.plannedKcal ?? null,
      actualKcal: m.actualKcal ?? null,
      items: m.items ?? null,
      photoKey: m.photoKey ?? null,
      note: m.note ?? null,
      confidence: m.confidence ?? null,
      audience: m.audience || 'SUPER_ADMIN',
      createdAt: m.createdAt ? new Date(m.createdAt).toISOString() : new Date().toISOString(),
    });
  }
  for (const [cid, list] of cs.mealLogs) {
    list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    cs.mealLogs.set(cid, list);
  }
  for (const r of redemptions) {
    const set =
      cs.redemptions.get(r.customerId) ||
      cs.redemptions.set(r.customerId, new Set()).get(r.customerId);
    set.add(r.couponCode);
  }
  for (const p of payments) {
    cs.payments.set(p.id, {
      id: p.id,
      customerId: p.customerId,
      purpose: p.purpose,
      orderId: p.orderId ?? null,
      amountPaise: p.amountPaise,
      status: p.status,
      razorpayOrderId: p.razorpayOrderId ?? null,
      razorpayPaymentId: p.razorpayPaymentId ?? null,
      refundedPaise: Number(p.refundedPaise || 0),
      refundId: p.refundId ?? null,
      refundFailed: !!p.refundFailed,
      refundFailedAt: p.refundFailedAt ?? null,
      orphan: !!p.orphan,
      capturedVia: p.capturedVia ?? null,
    });
  }
}

// ── auth / otp ──────────────────────────────────────────────────────────────
// IS_PROD comes from lib/env.js so a hand-created Render service (no NODE_ENV) still counts as
// production — otherwise the OTP leaked in the response on the live API.
//
// The fixed 123456 code exists for a hosted TEST deployment (ALLOW_DEV_OTP=1). In production it
// now works ONLY for the numbers named in DEV_OTP_ALLOWLIST (comma-separated mobiles).
//
// It used to accept EVERY number, staff included, whenever the flag was on and no allowlist was
// set — the closed-test posture from before WhatsApp codes were live. That was an anonymous
// account-takeover path: anyone who guessed a staff number signed in as that role, up to super
// admin (security audit, 21 Nov 2026). WhatsApp delivery is live now, so the open posture has no
// purpose left. In production the flag with an empty allowlist now admits nobody; a forgotten
// flag fails closed instead of open.
//
// REMOVE ALLOW_DEV_OTP entirely for the real public launch.
const ALLOW_DEV = process.env.ALLOW_DEV_OTP === '1';
// Read like a typed number: "+91 98765 00077" and "9876500077" name the same tester.
const { numbers: DEV_OTP_ALLOWLIST, invalid: DEV_OTP_ALLOWLIST_INVALID } = parseOtpAllowlist(
  process.env.DEV_OTP_ALLOWLIST,
);
/**
 * Pure decision: may `mobile` use the fixed dev OTP? Exported for tests.
 * @param {{ isProd:boolean, allowDev:boolean, allowlist:Set<string>, isStaff:boolean }} ctx
 */
export function devOtpAllowedFor(mobile, ctx) {
  if (!ctx.isProd) return true;
  if (!ctx.allowDev) return false;
  // Named explicitly — always allowed, which is how a staff number gets in once an allowlist exists.
  if (ctx.allowlist.has(mobile)) return true;
  // Not named — needs a real code. With no allowlist at all, that is everyone (fails closed).
  return false;
}
if (DEV_OTP_ALLOWLIST_INVALID > 0)
  // eslint-disable-next-line no-console
  console.warn(
    `[otp] DEV_OTP_ALLOWLIST has ${DEV_OTP_ALLOWLIST_INVALID} entry/entries that are not a valid 10-digit mobile; ignored.`,
  );
if (IS_PROD && ALLOW_DEV && DEV_OTP_ALLOWLIST.size === 0)
  // eslint-disable-next-line no-console
  console.warn(
    '[otp] ALLOW_DEV_OTP=1 in production with no DEV_OTP_ALLOWLIST: the fixed code is accepted for NO number (fails closed). Name test numbers in DEV_OTP_ALLOWLIST, or remove ALLOW_DEV_OTP.',
  );

/**
 * How sign-in codes are actually reaching people right now, for the operator panel.
 *
 * Three things can each silently defeat the other two, and the logs that say so scroll away at
 * boot: an unconfigured channel, a dev code that overrides a perfectly good channel, and an
 * allowlist that is either confining the dev code or wide open. `effective` is the one answer —
 * what a real customer's number gets today.
 */
export function otpStatus() {
  const channels = channelStatus();
  // Since the 21 Nov 2026 audit the dev code never applies to every number in production: with no
  // allowlist it applies to nobody, so the flag on its own changes nothing a customer sees.
  const inert = ALLOW_DEV && DEV_OTP_ALLOWLIST.size === 0;
  const effective = !IS_PROD
    ? 'fixed dev code (not production)'
    : msg91Enabled
      ? channels.whatsapp.ready
        ? 'WhatsApp'
        : 'SMS fallback'
      : 'nothing — sign-in returns OTP_CHANNEL_UNCONFIGURED';
  return {
    effective,
    production: IS_PROD,
    devCode: {
      allowed: ALLOW_DEV,
      // The numbers are the operator's own testers and they are already typing them into this
      // panel, so the count is what matters; the list itself stays out of the response.
      allowlistSize: DEV_OTP_ALLOWLIST.size,
      allowlistInvalid: DEV_OTP_ALLOWLIST_INVALID,
      everyNumber: false,
    },
    channels,
    // Ordered, so the panel can show "do this next" rather than a pile of booleans.
    blockers: [
      ...(inert
        ? ['ALLOW_DEV_OTP=1 is set with no DEV_OTP_ALLOWLIST, so it does nothing; remove it']
        : []),
      ...(DEV_OTP_ALLOWLIST_INVALID > 0
        ? [
            `DEV_OTP_ALLOWLIST has ${DEV_OTP_ALLOWLIST_INVALID} entry/entries that are not a valid 10-digit mobile`,
          ]
        : []),
      ...channels.whatsapp.missing.map((k) => `${k} is not set`),
    ],
  };
}

// The code is stored only as its SHA-256, in memory and (slice 3) in the shared OtpChallenge table,
// never raw — a DB read, backup or snapshot never yields a usable login code. A 6-digit code is
// brute-forceable from its hash, so the hash is not the guard: the 5-minute expiry and the attempt
// caps are. Hashing just keeps a live credential out of the row and the logs.
const hashOtp = (code) => createHash('sha256').update(String(code)).digest('hex');

/**
 * Pre-warm the in-memory OTP record from the shared store when this instance doesn't have it — the
 * code may have been requested on another instance, or before this one booted. A no-op without a
 * database or when the record is already local. Slice 7: a cross-instance verify now also carries
 * the shared guess budget — the attempt count rides on the challenge row, and the hourly wrong-guess
 * count is seeded from its shared bucket — so a verify that lands on a fresh instance does NOT get a
 * clean attempt budget. The per-window REQUEST rate is shared separately (the otpPerMobile limiter).
 * @param {string} mobile
 */
async function ensureOtpLoaded(mobile) {
  if (cs.otp.has(mobile)) return;
  const row = await getOtpChallenge(mobile);
  if (row)
    cs.otp.set(mobile, {
      otpHash: row.codeHash,
      attempts: row.attempts || 0,
      expiresAt: row.expiresAt,
    });
  // Seed this instance's hourly wrong-guess window from the shared bucket so the lockout holds
  // across instances. Represented as N recent timestamps to keep checkCode's existing array logic.
  if (!cs.otpFails.has(mobile)) {
    const sharedFails = await peekRateBucket(`otp:fail:${mobile}`);
    if (sharedFails) cs.otpFails.set(mobile, Array(sharedFails).fill(Date.now()));
  }
}

/**
 * Request a login OTP. Security:
 *  - In production the code is RANDOM and is NEVER returned in the response (it must be delivered by
 *    WhatsApp via MSG91 — see lib/msg91.js). Only dev/test use the fixed 123456 for convenience.
 *  - Rate-limited per number (max 5 requests / 10 min) to stop SMS-bombing / abuse.
 * @returns {Promise<StoreResult<{ ok: true, expiresInSeconds: number, devOtp?: string }>>}
 */
export async function requestOtp(mobile) {
  if (!IS_TEST) {
    const now = Date.now();
    const hits = (cs.otpRate.get(mobile) || []).filter((t) => now - t < 10 * 60 * 1000);
    if (hits.length >= 5)
      return {
        error: {
          status: 429,
          code: 'RATE_LIMITED',
          message: 'Too many code requests. Please wait a few minutes.',
        },
      };
    hits.push(now);
    cs.otpRate.set(mobile, hits);
  }
  const useDev = devOtpAllowedFor(mobile, {
    isProd: IS_PROD,
    allowDev: ALLOW_DEV,
    allowlist: DEV_OTP_ALLOWLIST,
    isStaff: !!findStaffByMobile(mobile),
  });
  // crypto.randomInt, not Math.random. A login OTP is a credential, and Math.random in V8 is a
  // predictable PRNG whose internal state can be recovered from a handful of observed outputs — and
  // the storage-key helpers leak that same state. A six-digit code from a seeded PRNG is guessable
  // in a way a CSPRNG one is not. randomInt draws from the OS CSPRNG, uniformly over 100000-999999.
  const otp = useDev ? DEV_OTP : String(randomInt(100000, 1000000));
  const otpExpiresAt = Date.now() + 5 * 60 * 1000;
  const otpHash = hashOtp(otp);
  cs.otp.set(mobile, { otpHash, attempts: 0, expiresAt: otpExpiresAt });
  // Share the challenge so a verify that lands on another instance can resolve it (slice 3). Only
  // the hash + expiry leave this process; the raw `otp` stays local for delivery below.
  persist.otpUpsert(mobile, otpHash, otpExpiresAt);

  // Real production (no dev OTP for this number): deliver a random code and never return it.
  // Otherwise (dev / test / an allowlisted tester) use the fixed 123456 and skip delivery.
  if (!useDev) {
    if (!msg91Enabled) {
      // Answering "ok" here is what made this look like a working sign-in that simply never
      // arrived. A code was minted, nothing carried it, and the app sat on "Sent to +91 …" with
      // six empty boxes — for every tester, indefinitely. There is no channel, so say so.
      // eslint-disable-next-line no-console
      console.error(
        '[otp] No delivery channel configured (set MSG91_AUTH_KEY + MSG91_WA_NUMBER + MSG91_WA_TEMPLATE_NAME, or name this number in DEV_OTP_ALLOWLIST) — refusing to pretend a code was sent.',
      );
      return {
        error: {
          status: 503,
          code: 'OTP_CHANNEL_UNCONFIGURED',
          message: "We can't send codes to this number yet. Please contact support.",
        },
      };
    }
    // A ceiling on the day's paid sends (review #32): per-number and per-IP limits can be spread
    // across many numbers and addresses; this cannot.
    if (!(await takeDaily('otp')))
      return {
        error: {
          status: 503,
          code: 'OTP_DAILY_LIMIT',
          message: "We can't send more codes right now. Please try again in a little while.",
        },
      };
    try {
      await deliverOtp({ mobile, otp }); // WhatsApp, with SMS only if enabled as a fallback
    } catch {
      return {
        error: {
          status: 502,
          code: 'OTP_SEND_FAILED',
          message: "Couldn't send the code right now. Please try again.",
        },
      };
    }
    return { ok: true, expiresInSeconds: 300 }; // never leak the code in prod
  }
  // The code is returned in the response ONLY in non-production (dev/test), where there is no real
  // account to protect. It used to also come back to a named allowlisted number in production, on
  // the reasoning that the reply only reaches whoever holds that number — but that turned the
  // response into an ENUMERATION ORACLE. The dev code is a constant (123456), so an allowlisted
  // tester gains nothing from being told it; meanwhile anyone can POST /auth/otp/request for an
  // arbitrary number and read whether `devOtp` comes back, learning precisely which numbers are
  // test accounts that accept the fixed code. A named tester already knows the code is 123456 (it
  // is documented), so nothing is lost by withholding it — and the oracle is closed.
  //
  // In production the code therefore never appears in the HTTP body. It is logged instead, where
  // only the operator sees it.
  if (IS_PROD) {
    // eslint-disable-next-line no-console
    // Masked (review #37). The code itself is the fixed dev constant known to the team, so it is
    // NOT written to the log (16 Dec 2026) — logging it only puts a working OTP in the log stream.
    console.error(`[otp] dev code issued for allowlisted ${maskMobileForLog(mobile)}`);
    return { ok: true, expiresInSeconds: 300 };
  }
  return { ok: true, expiresInSeconds: 300, devOtp: DEV_OTP };
}

/** @returns {{ ok:true, customer:any, isNew:boolean } | { error:{status,code,message} }} */
/**
 * Check a one-time code WITHOUT signing anyone in.
 *
 * `verifyOtp` creates a customer for an unrecognised number as a side effect, which is right for
 * sign-in and wrong for everything else. Changing your mobile has to prove you hold the NEW number
 * without minting a second account for it — otherwise the change would orphan the account you are
 * standing in, which is exactly the bug: the app signed you out and you came back as a new user
 * with no addresses and no order history.
 *
 * @returns {Promise<StoreResult<{ ok: true }>>}
 */
export async function checkOtpOnly(mobile, otp) {
  await ensureOtpLoaded(mobile);
  return checkCode(mobile, otp);
}

const OTP_MAX_ATTEMPTS = 3;
const OTP_FAILS_PER_HOUR = 10;
const LOCKED = {
  error: {
    status: 423,
    code: 'OTP_LOCKED',
    message: 'Too many attempts. Wait a few minutes and try again.',
  },
};

/** Equal-length, constant-time comparison of two short codes. */
function sameCode(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Drop a challenge from this instance and from the shared store (slice 3), kept in step. */
function dropOtp(mobile) {
  cs.otp.delete(mobile);
  persist.otpDelete(mobile);
}

/**
 * The one place a login / change-number / deletion code is checked.
 *
 * Review #22 (21 Nov 2026): the old check compared the code BEFORE looking at the attempt count and
 * never removed the record, so "3 wrong guesses" locked nothing — guess 4, 50 or 500 still signed
 * in if it was right. Now:
 *   - a locked code is refused before it is compared, and the record is dropped, so the only way on
 *     is a NEW code (which the per-number request limit already caps);
 *   - wrong guesses are also counted per number for an hour, across fresh codes, so requesting a
 *     new code does not reset the guessing budget.
 * @returns {StoreResult<{ ok: true }>}
 */
function checkCode(mobile, otp) {
  const now = Date.now();
  const fails = (cs.otpFails.get(mobile) || []).filter((t) => now - t < 60 * 60 * 1000);
  if (fails.length >= OTP_FAILS_PER_HOUR) {
    dropOtp(mobile);
    return LOCKED;
  }
  const rec = cs.otp.get(mobile);
  if (!rec || now > rec.expiresAt) {
    if (rec) dropOtp(mobile); // expired: clear the stale challenge here and in the shared store
    return {
      error: {
        status: 401,
        code: 'OTP_INVALID',
        message: 'That code has expired. Request a new one.',
      },
    };
  }
  if (rec.attempts >= OTP_MAX_ATTEMPTS) {
    dropOtp(mobile);
    return LOCKED;
  }
  // Compare by hash: the stored value is the SHA-256, never the raw code (see hashOtp).
  if (!sameCode(hashOtp(otp), rec.otpHash)) {
    rec.attempts += 1;
    fails.push(now);
    cs.otpFails.set(mobile, fails);
    // Carry this wrong guess into the shared budget (slice 7) so the per-code attempt count and the
    // hourly lockout hold across instances. Fire-and-forget: this instance already counted it in
    // memory; another instance reads these back via ensureOtpLoaded.
    persist.otpAttemptInc(mobile);
    persist.otpFailInc(mobile);
    if (rec.attempts >= OTP_MAX_ATTEMPTS) {
      dropOtp(mobile);
      return LOCKED;
    }
    return {
      error: {
        status: 401,
        code: 'OTP_INVALID',
        message: `That code is not right. ${OTP_MAX_ATTEMPTS - rec.attempts} attempts left.`,
      },
    };
  }
  dropOtp(mobile);
  return { ok: true };
}

/**
 * Move an existing account onto a new mobile number, keeping the same customer id — so addresses,
 * orders, wallet and sessions all follow. Refuses a number another account already holds.
 * @returns {StoreResult<{ ok: true, customer: any }>}
 */
export function changeCustomerMobile(customerId, newMobile) {
  const customer = cs.customers.get(customerId);
  if (!customer)
    return { error: { status: 404, code: 'NOT_FOUND', message: 'Customer not found' } };
  if (customer.mobile === newMobile) return { ok: true, customer };
  const holder = cs.byMobile.get(newMobile);
  if (holder && holder !== customerId)
    return {
      error: {
        status: 409,
        code: 'MOBILE_TAKEN',
        message: 'That number is already signed up. Sign in with it instead.',
      },
    };
  const previous = customer.mobile;
  cs.byMobile.delete(previous);
  customer.mobile = newMobile;
  cs.byMobile.set(newMobile, customerId);
  persist.customerUpsert(customer, wallet(customerId));

  // An address's contactNumber defaults to the account number when it is created — it is who the
  // delivery partner calls from the gate. Carry those over, or the driver rings a number the
  // customer has just stopped using. An address given a DIFFERENT contact on purpose ("call my
  // mother") is left exactly as it is.
  for (const a of cs.addresses.get(customerId) || []) {
    if (a.contactNumber === previous) {
      a.contactNumber = newMobile;
      persist.addressUpsert(a, customerId);
    }
  }
  return { ok: true, customer };
}

/** @returns {Promise<StoreResult<{ ok: true, customer: any, isNew: boolean }>>} */
export async function verifyOtp(mobile, otp) {
  await ensureOtpLoaded(mobile);
  const checked = checkCode(mobile, otp);
  if (checked.error) return { error: checked.error };
  let customerId = cs.byMobile.get(mobile);
  const isNew = !customerId;
  if (!customerId) {
    customerId = id('cus', 8);
    const customer = {
      id: customerId,
      mobile,
      name: null,
      email: null,
      createdAt: new Date().toISOString(),
    };
    cs.customers.set(customerId, customer);
    cs.byMobile.set(mobile, customerId);
    persist.customerUpsert(customer, wallet(customerId));
  }
  return { ok: true, customer: cs.customers.get(customerId), isNew };
}

// Access tokens are short-lived (the app refreshes silently on 401); refresh tokens live in the DB
// for 90 days. Before this, access tokens never expired and every login added a session forever —
// measured: +50 MB per 10k logins, and any leaked `acc_` token stayed valid indefinitely.
const ACCESS_TTL_MS = Number(process.env.ACCESS_TOKEN_TTL_MS) || 24 * 60 * 60 * 1000;
// Refresh tokens live 90 days (matches the DB Session.expiresAt). The expiry is now carried in
// memory and enforced on rotate — before, cs.refresh held only the customer id, so a refresh token
// past its intended life still minted fresh sessions indefinitely.
const REFRESH_TTL_MS = Number(process.env.REFRESH_TOKEN_TTL_MS) || 90 * 864e5;
const MAX_SESSIONS_PER_CUSTOMER = 10; // phones + tablets; oldest are dropped beyond this

// Refresh tokens are stored at rest (DB + in-memory map) as a SHA-256 of the token, never the raw
// value. The raw `ref_...` is returned to the client once and hashed on every receipt — so a DB
// read, backup, or snapshot no longer yields usable bearer credentials. (Access tokens are
// memory-only and short-lived; OTPs are memory-only.) Tokens are already CSPRNG, so the hash is
// only an at-rest-disclosure control. NOTE: deploying this invalidates existing refresh tokens
// once (their raw values were stored pre-migration), so every customer re-logs in a single time.
const hashRefresh = (token) => createHash('sha256').update(String(token)).digest('hex');

/**
 * Refresh-token reuse detection (review #31, 21 Nov 2026).
 *
 * Every sign-in starts a FAMILY; each rotation hands its family on to the new token. A token that
 * has been rotated out is remembered here (hash → family), so if it is presented again we know a
 * copy of it exists somewhere other than the phone that rotated it — and we end that family, not
 * just refuse the one request. Scoped to the family, never to the customer: their other phones
 * are other families and are not touched.
 *
 * The grace window is for the app's own race (review #40): two requests can fire a refresh with
 * the same token at once. The loser presents a token the winner rotated a moment ago. Inside the
 * window that is refused exactly as before (401 for that request) and nothing is revoked, so a
 * normal parallel refresh never signs anyone out of the session the winner just received.
 *
 * Memory only. After a restart the list is empty and detection resumes for rotations from then on;
 * a family carried over from the database is named after its token's hash.
 */
export const REFRESH_REUSE_GRACE_MS = 30_000;
const RETIRED_KEEP_MS = 30 * 864e5;
const retiredRefresh = new Map(); // refresh hash → { family, customerId, at, expiresAt }

function revokeRefreshFamily(family) {
  for (const [key, rec] of cs.refresh)
    if ((rec.family || key) === family) {
      cs.refresh.delete(key);
      persist.sessionDelete(key);
    }
  for (const [tok, s] of cs.sessions) if (s.family === family) cs.sessions.delete(tok);
  for (const [key, r] of retiredRefresh) if (r.family === family) retiredRefresh.delete(key);
}

export function issueTokens(customerId, family = `fam_${shortId(16)}`) {
  const accessToken = `acc_${shortId(20)}`;
  const refreshToken = `ref_${shortId(28)}`;
  cs.sessions.set(accessToken, {
    customerId,
    refreshToken,
    family,
    expiresAt: Date.now() + ACCESS_TTL_MS,
  });
  const refreshExpiresAt = Date.now() + REFRESH_TTL_MS;
  const refreshKey = hashRefresh(refreshToken); // store the hash, hand the raw token to the client
  cs.refresh.set(refreshKey, { customerId, expiresAt: refreshExpiresAt, family });
  persist.sessionUpsert(refreshKey, customerId, refreshExpiresAt);
  // cap live sessions per customer (oldest first)
  const mine = [...cs.sessions.entries()].filter(([, s]) => s.customerId === customerId);
  if (mine.length > MAX_SESSIONS_PER_CUSTOMER) {
    mine
      .sort((a, b) => a[1].expiresAt - b[1].expiresAt)
      .slice(0, mine.length - MAX_SESSIONS_PER_CUSTOMER)
      .forEach(([tok, s]) => {
        cs.sessions.delete(tok);
        // Security pentest 21 Nov 2026: dropping only the access token left that session's refresh
        // token alive, so an evicted session could simply refresh itself back in. End its whole
        // refresh family too (never the family being issued right now).
        if (s.family && s.family !== family) revokeRefreshFamily(s.family);
      });
  }
  return { accessToken, refreshToken };
}

/** Resolve a Bearer access token to a customer id, or null (expired tokens are dropped on sight). */
export function resolveAccess(token) {
  const s = cs.sessions.get(token);
  if (!s) return null;
  if (s.expiresAt && Date.now() > s.expiresAt) {
    cs.sessions.delete(token);
    return null;
  }
  return s.customerId;
}

/**
 * Drop expired access tokens, expired/abandoned OTPs and stale rate-limit windows. Runs every ten
 * minutes; also exported so tests can call it directly. Without this every one of these maps only
 * ever grew (OTP entries were deleted only on a successful verify).
 */
export function sweepAuthState(now = Date.now()) {
  let removed = 0;
  for (const [tok, s] of cs.sessions)
    if (s.expiresAt && now > s.expiresAt) {
      cs.sessions.delete(tok);
      removed += 1;
    }
  for (const [mobile, rec] of cs.otp)
    if (now > rec.expiresAt) {
      cs.otp.delete(mobile);
      removed += 1;
    }
  for (const [tok, rec] of cs.refresh)
    if (rec.expiresAt && now > rec.expiresAt) {
      cs.refresh.delete(tok);
      persist.sessionDelete(tok);
      removed += 1;
    }
  for (const [key, r] of retiredRefresh)
    if (now > r.expiresAt) {
      retiredRefresh.delete(key);
      removed += 1;
    }
  for (const [mobile, hits] of cs.otpRate) {
    const live = hits.filter((t) => now - t < 10 * 60 * 1000);
    if (live.length === 0) {
      cs.otpRate.delete(mobile);
      removed += 1;
    } else if (live.length !== hits.length) cs.otpRate.set(mobile, live);
  }
  for (const [mobile, fails] of cs.otpFails) {
    const live = fails.filter((t) => now - t < 60 * 60 * 1000);
    if (live.length === 0) {
      cs.otpFails.delete(mobile);
      removed += 1;
    } else if (live.length !== fails.length) cs.otpFails.set(mobile, live);
  }
  return removed;
}
if (!IS_TEST) setInterval(() => sweepAuthState(), 10 * 60 * 1000).unref();

export async function rotateRefresh(refreshToken) {
  const refreshKey = hashRefresh(refreshToken); // the raw token is only ever compared by its hash
  let rec = cs.refresh.get(refreshKey);
  if (!rec) {
    // The token may have been minted on another instance, or before this one booted, so it is not in
    // this process's map. Read through to the shared Session table before treating it as invalid —
    // otherwise a refresh that merely landed on a different server would sign the customer out. The
    // retired-reuse list below stays in memory (see its note): a cross-instance replay is refused
    // here, just not proactively family-revoked.
    const row = await getSession(refreshKey);
    if (row) {
      // Adopt it into this instance's map; family defaults to the hash on the rotate below, matching
      // how boot-hydrated tokens (which also carry no family) behave.
      rec = { customerId: row.customerId, expiresAt: row.expiresAt };
      cs.refresh.set(refreshKey, rec);
    }
  }
  if (!rec) {
    const retired = retiredRefresh.get(refreshKey);
    // Replayed after the grace window: someone else holds a copy. End that family (review #31).
    if (retired && Date.now() - retired.at > REFRESH_REUSE_GRACE_MS) {
      revokeRefreshFamily(retired.family);
      // eslint-disable-next-line no-console
      console.error('[auth] refresh token reused after rotation — that session family revoked.');
    }
    return null;
  }
  // Enforce the refresh lifetime: an expired token is rejected and cleared, not rotated into a
  // fresh pair. Without this a leaked refresh token stays usable forever.
  if (rec.expiresAt && Date.now() > rec.expiresAt) {
    cs.refresh.delete(refreshKey);
    persist.sessionDelete(refreshKey);
    return null;
  }
  const { customerId } = rec;
  const family = rec.family || refreshKey;
  cs.refresh.delete(refreshKey);
  persist.sessionDelete(refreshKey);
  const now = Date.now();
  retiredRefresh.set(refreshKey, {
    family,
    customerId,
    at: now,
    expiresAt: Math.min(rec.expiresAt || now + RETIRED_KEEP_MS, now + RETIRED_KEEP_MS),
  });
  // drop old access tokens for this refresh
  for (const [tok, s] of cs.sessions) if (s.refreshToken === refreshToken) cs.sessions.delete(tok);
  return { customerId, ...issueTokens(customerId, family) };
}

export function logout(customerId) {
  for (const [tok, s] of cs.sessions) if (s.customerId === customerId) cs.sessions.delete(tok);
  for (const [tok, rec] of cs.refresh) if (rec.customerId === customerId) cs.refresh.delete(tok);
  persist.sessionsDeleteForCustomer(customerId);
}

/**
 * Delete a customer's account (app-store / DPDP "right to erasure" requirement).
 *
 * We ANONYMISE rather than hard-delete: orders, payments and the wallet ledger must be retained for
 * tax/legal record-keeping and they foreign-key to the customer (Prisma restricts the delete). So we
 * (1) revoke every session, (2) delete the PII collections — addresses, device push tokens, the
 * live cart — and (3) blank the customer's name/email and replace the mobile with a non-PII tombstone
 * (`deleted_<id>`), which also frees the real number for a fresh signup. The retained ORDERS still
 * carry the delivery snapshot (recipient name, contact number, flat), notes and complaints — the
 * public Privacy Policy and Terms say so. If that changes, change those pages in the same commit.
 *
 * Returns the wallet balance at deletion so the caller can surface it: a non-zero balance may be
 * owed back to the customer under consumer law — that refund is an operations decision, not erased here.
 */
export async function deleteCustomerAccount(customerId) {
  const c = cs.customers.get(customerId);
  if (!c) return { ok: false, notFound: true };
  const walletBalancePaise = wallet(customerId).balancePaise;

  logout(customerId); // revoke all sessions everywhere

  // PII collections — removed outright
  // The meal history is the most personal thing we hold (what someone ate, with photographs), and
  // nothing in tax or consumer law requires us to keep it. It goes first, and its photo keys are
  // handed back so the route can delete the files from storage.
  const mealPhotoKeys = deleteMealLogsForCustomer(customerId)
    .map((m) => m.photoKey)
    .filter(Boolean);
  // "Tell me when you deliver here" — their name, number and rough location, kept for one message
  // that an account which no longer exists can never receive. A failure here must not strand the
  // rest of the erasure half-done, so it is reported loudly instead of thrown.
  try {
    await deleteSubscriptionsForCustomer(customerId);
  } catch (e) {
    reportError(e, { scope: 'erasure', table: 'DemandSubscription' });
    // eslint-disable-next-line no-console
    console.error('[erasure] demand subscriptions not removed from the database:', e?.message);
  }
  cs.notifications.delete(customerId);
  await Promise.resolve(persist.notificationsDeleteForCustomer(customerId));
  cs.addresses.delete(customerId);
  cs.devices.delete(customerId);
  clearCart(customerId);
  await Promise.resolve(persist.cartDelete(customerId));
  await Promise.resolve(persist.addressesDeleteForCustomer(customerId));
  await Promise.resolve(persist.devicesDeleteForCustomer(customerId));

  // Anonymise the customer row (retains order/payment FK integrity; frees the real mobile)
  const tombstone = `deleted_${customerId}`;
  cs.byMobile.delete(c.mobile); // free the real number for a fresh signup
  cs.byMobile.set(tombstone, customerId); // keep the row addressable by its tombstone
  c.mobile = tombstone;
  c.name = null;
  c.email = null;
  cs.customers.set(customerId, c);
  // Durable: the account must actually be gone before we tell the client it is.
  await Promise.resolve(persist.customerUpsert(c));

  return { ok: true, walletBalancePaise, mealPhotoKeys };
}

// ── customer / addresses ──────────────────────────────────────────────────────
export const getCustomer = (cid) => cs.customers.get(cid) || null;
/** Every customer record. For owner-only reports; never serialise it to a client as is. */
export const listCustomerRecords = () => [...cs.customers.values()];
/** Resolve a mobile number to its customer id (null if that number never signed in). */
export const getCustomerIdByMobile = (mobile) => cs.byMobile.get(mobile) || null;
export function updateCustomer(cid, patch) {
  const c = cs.customers.get(cid);
  if (!c) return null;
  if (patch.name !== undefined) c.name = patch.name;
  if (patch.email !== undefined) c.email = patch.email;
  persist.customerUpsert(c, wallet(cid));
  return c;
}
export const listAddresses = (cid) => cs.addresses.get(cid) || [];
export const hasAddress = (cid) => (cs.addresses.get(cid) || []).length > 0;
export const defaultAddress = (cid) =>
  (cs.addresses.get(cid) || []).find((a) => a.isDefault) || null;

/** @returns {StoreResult<{ address: any }>} */
export function addAddress(cid, body) {
  const communities = listCommunities();
  let community = communities.find((c) => c.id === body.communityId);
  if (!community && typeof body.lat === 'number' && typeof body.lng === 'number') {
    // Metres against each community's own radius — the same test the app and /demand/checks use.
    // This was a 0.02-degree box (about 2 km, and lopsided) around coordinates that only the demo
    // data ever had.
    community = servingCommunity(communities, body.lat, body.lng)?.community;
    if (!community)
      return {
        error: {
          status: 422,
          code: 'ADDRESS_NOT_SERVICEABLE',
          // It used to add "We've noted it for expansion", and noted nothing. Being told when we
          // arrive is now something the customer asks for (POST /demand/subscriptions).
          message: "We don't deliver to this location yet.",
        },
      };
  }
  if (!community)
    return { error: { status: 422, code: 'VALIDATION', message: 'Choose your community.' } };
  if (!community.blocks.includes(body.block))
    return {
      error: { status: 422, code: 'VALIDATION', message: 'Choose your block from the list.' },
    };
  if (!body.flat || String(body.flat).trim().length < 1)
    return { error: { status: 422, code: 'VALIDATION', message: 'Enter your flat number.' } };

  const list = cs.addresses.get(cid) || cs.addresses.set(cid, []).get(cid);
  const customer = cs.customers.get(cid);
  const address = {
    id: id('adr', 8),
    communityId: community.id,
    communityName: community.name,
    area: community.area,
    block: body.block,
    flat: String(body.flat).trim(),
    floor: body.floor || null,
    landmark: body.landmark || null,
    recipientName: body.recipientName || customer?.name || null,
    contactNumber: body.contactNumber || customer?.mobile,
    isDefault: list.length === 0 || !!body.isDefault,
  };
  if (address.isDefault) list.forEach((a) => (a.isDefault = false));
  list.push(address);
  if (body.recipientName && customer && !customer.name) {
    customer.name = body.recipientName;
    persist.customerUpsert(customer, wallet(cid));
  }
  list.forEach((a) => persist.addressUpsert(a, cid)); // new address + any changed default flags
  return { address };
}

export function setDefaultAddress(cid, addrId) {
  const list = cs.addresses.get(cid) || [];
  // The id has to be one of THIS customer's addresses. It used to just mark every address
  // `isDefault = a.id === addrId`, so an id belonging to someone else — or a stale one from an old
  // session — matched nothing and quietly left the customer with NO default at all, which reads in
  // the app as "no delivery address" and blocks checkout. Another customer's address was never
  // modified, but the caller's own was wrecked.
  if (!list.some((a) => a.id === addrId)) return null;
  list.forEach((a) => (a.isDefault = a.id === addrId));
  list.forEach((a) => persist.addressUpsert(a, cid));
  return list;
}

const notYours = {
  error: { status: 404, code: 'NOT_FOUND', message: 'That address is not on your account.' },
};

/**
 * Edit one of the customer's OWN saved addresses. Only the keys present in `patch` change.
 *
 * An order keeps the address it was placed with — orders store a snapshot, by design, so the bag
 * that is already packed for flat 1204 is not silently re-labelled for 1402. This changes where
 * FUTURE orders go, and nothing else.
 *
 * The community/block pair is re-checked against the masters exactly as on create: an edit must
 * not be a way to save a block the community does not have. A community may only be CHANGED to an
 * active one; an address whose community has since been switched off can still have its flat or
 * landmark corrected.
 * @param {string} cid
 * @param {string} addrId
 * @param {{ communityId?: string, block?: string, flat?: string, floor?: string|null, landmark?: string|null, recipientName?: string, contactNumber?: string }} patch
 */
export function updateAddress(cid, addrId, patch) {
  const list = cs.addresses.get(cid) || [];
  const address = list.find((a) => a.id === addrId);
  if (!address) return notYours;

  const moving = patch.communityId !== undefined && patch.communityId !== address.communityId;
  const community = listCommunities().find(
    (c) => c.id === (moving ? patch.communityId : address.communityId),
  );
  if (!community || (moving && community.isActive === false))
    return { error: { status: 422, code: 'VALIDATION', message: 'Choose your community.' } };
  const block = patch.block !== undefined ? patch.block : address.block;
  if (!community.blocks.includes(block))
    return {
      error: { status: 422, code: 'VALIDATION', message: 'Choose your block from the list.' },
    };

  address.communityId = community.id;
  address.communityName = community.name;
  address.area = community.area;
  address.block = block;
  if (patch.flat !== undefined) address.flat = String(patch.flat).trim();
  if (patch.floor !== undefined) address.floor = patch.floor || null;
  if (patch.landmark !== undefined) address.landmark = patch.landmark || null;
  if (patch.recipientName !== undefined) address.recipientName = patch.recipientName;
  if (patch.contactNumber !== undefined) address.contactNumber = patch.contactNumber;
  persist.addressUpsert(address, cid);
  return { address, addresses: list };
}

/**
 * Remove one of the customer's OWN saved addresses.
 *
 * The last one cannot be removed: an account with no address has nowhere to deliver, and the app
 * treats that as "not finished signing up" — the customer would be thrown back into onboarding in
 * the middle of using the shop. They add the new address first, then remove the old one.
 *
 * If the default goes, the first remaining address takes over, so there is never a moment with no
 * default (which reads in the app as "no delivery address" and blocks checkout). Past and in-flight
 * orders are untouched: each carries its own snapshot of where it was going.
 * @param {string} cid
 * @param {string} addrId
 */
export function deleteAddress(cid, addrId) {
  const list = cs.addresses.get(cid) || [];
  const i = list.findIndex((a) => a.id === addrId);
  if (i < 0) return notYours;
  if (list.length === 1)
    return {
      error: {
        status: 409,
        code: 'LAST_ADDRESS',
        message: 'This is your only address. Add another one before removing it.',
      },
    };
  const [removed] = list.splice(i, 1);
  persist.addressDelete(removed.id);
  if (removed.isDefault) {
    list[0].isDefault = true;
    persist.addressUpsert(list[0], cid);
  }
  return { addresses: list };
}

// ── coupons ───────────────────────────────────────────────────────────────────
/**
 * Money off for a coupon. FREE_ITEM is 0 here: its gift is a ₹0 LINE (evaluateCoupon → freeLine),
 * not money. It used to take the product's price off instead, so the customer paid less and the
 * coriander the coupon promised never arrived (review #6, 21 Nov 2026).
 */
export function couponDiscount(c, subtotal) {
  if (c.type === 'PERCENT') return Math.round((subtotal * c.valueBp) / 10000);
  if (c.type === 'FLAT') return Math.min(subtotal, c.valuePaise);
  return 0;
}

/** Codes this customer has already redeemed. */
export function redeemedCodes(cid) {
  return new Set(redemptions(cid));
}

/**
 * Has this customer already used `code`? Compared without case or surrounding spaces, because
 * redemptions saved before the security pentest of 21 Nov 2026 kept the code exactly as typed
 * ("farm-fresh100"), so an exact match let the same coupon be used again as "FARM-FRESH100".
 */
export function hasRedeemed(cid, code) {
  const want = String(code ?? '')
    .trim()
    .toLowerCase();
  return [...redemptions(cid)].some((u) => String(u).trim().toLowerCase() === want);
}

/**
 * @param {string} cid
 * @param {string} code
 * @param {number} subtotal
 * @param {'ORDER'|'SUBSCRIPTION'} [scope]  which world the code must belong to (R16). The basket
 *   calls it with the default 'ORDER', so a subscription coupon can never be spent on a basket; the
 *   enrolment calls it with 'SUBSCRIPTION', so a launch/cart coupon can never be spent on a plan.
 * @returns {StoreResult<{ coupon: any }>}
 */
export function validateCoupon(cid, code, subtotal, scope = 'ORDER') {
  const c = listCoupons().find((x) => x.code.toLowerCase() === String(code).trim().toLowerCase());
  if (!c)
    return {
      error: {
        status: 404,
        code: 'COUPON_NOT_FOUND',
        message: 'We could not find that code. Check the brochure and try again.',
      },
    };
  if ((c.appliesTo || 'ORDER') !== scope)
    return {
      error: {
        status: 422,
        code: 'COUPON_WRONG_SCOPE',
        message:
          scope === 'SUBSCRIPTION'
            ? 'This code can’t be used on a microgreens subscription.'
            : 'This code is only for a microgreens subscription.',
      },
    };
  if (!c.isActive)
    return {
      error: { status: 404, code: 'COUPON_NOT_FOUND', message: 'That code is no longer active.' },
    };
  if (new Date(c.expiresAt).getTime() < Date.now())
    return { error: { status: 410, code: 'COUPON_EXPIRED', message: 'That code has expired.' } };
  if (hasRedeemed(cid, c.code))
    return {
      error: {
        status: 409,
        code: 'COUPON_ALREADY_USED',
        message: 'This code has already been used on your account.',
      },
    };
  if (c.globalCap && c.redeemedCount >= c.globalCap)
    return {
      error: {
        status: 409,
        code: 'COUPON_CAP_REACHED',
        message: 'All of these have been claimed. Sorry, you just missed it.',
      },
    };
  if (subtotal < c.minOrderPaise)
    return {
      error: {
        status: 422,
        code: 'MIN_ORDER_NOT_MET',
        message: `Add ₹${Math.ceil((c.minOrderPaise - subtotal) / 100)} more to use this code.`,
        details: { minOrderPaise: String(c.minOrderPaise) },
      },
    };
  return { coupon: c };
}

/**
 * THE coupon evaluator — the cart preview (priceCart) and checkout (POST /orders) both call this,
 * so the basket can never show a coupon that checkout then refuses, or a discount checkout does not
 * give. Review #6 (21 Nov 2026): the preview looked the code up and priced it with no checks at all
 * (expired, switched off, already used, cap reached, minimum not met), while checkout ran them.
 *
 * @returns {StoreResult<{ coupon: any, discountPaise: number,
 *   freeLine: { productId: string, quantity: number, name: string } | null }>}
 */
export function evaluateCoupon(cid, code, subtotal) {
  const r = validateCoupon(cid, code, subtotal);
  if (r.error) return { error: r.error };
  const c = r.coupon;
  if (c.type === 'FREE_ITEM') {
    const p = getProduct(c.freeProductId);
    // A gift we cannot pack is a promise we cannot keep — say so before the order, not at the door.
    if (
      !p ||
      p.isActive === false ||
      (p.availability && p.availability !== 'AVAILABLE') ||
      !gateAllows(p)
    )
      return {
        error: {
          status: 409,
          code: 'COUPON_ITEM_UNAVAILABLE',
          message:
            'The free item on this code is not available right now. Remove the code to continue.',
        },
      };
    // One of the product's own steps (a bunch, a piece, 250 g) — the smallest thing we sell of it.
    const quantity = Number(p.increment) > 0 ? Number(p.increment) : 1;
    return { coupon: c, discountPaise: 0, freeLine: { productId: p.id, quantity, name: p.name } };
  }
  return { coupon: c, discountPaise: couponDiscount(c, subtotal), freeLine: null };
}

export function redeemCoupon(cid, code) {
  redemptions(cid).add(code);
  persist.redemptionAdd(cid, code);
  adjustCouponRedemption(code, +1); // on the live record, so globalCap actually counts down
}
export function releaseCoupon(cid, code) {
  // Idempotent: only give the slot back if this customer actually held it.
  if (!redemptions(cid).has(code)) return;
  redemptions(cid).delete(code);
  persist.redemptionDelete(cid, code);
  adjustCouponRedemption(code, -1);
}

// ── cart ────────────────────────────────────────────────────────────────────
/**
 * @param {string} cid
 * @param {{ productId: string, quantity: string|number }[]} [lines]  price these instead of the
 *   basket (POST /cart/quote). The basket itself is left exactly as it is; the coupon on it still
 *   counts, because placing the order would apply it.
 */
export function priceCart(cid, lines) {
  const cur = lines
    ? {
        couponCode: cart(cid).couponCode,
        items: lines.map((l, i) => ({ id: `quote_${i}`, note: null, ...l })),
      }
    : cart(cid);
  // A product the admin removed from the catalog can still sit in a basket; drop such lines here
  // instead of dereferencing null (which turned the whole cart screen into a 500).
  cur.items = cur.items.filter((it) => getProduct(it.productId));
  // The colour belongs to the category, not the product: `p.tint` was never set, so every basket
  // line went out with no tint.
  const tintOf = new Map(rawCategories().map((c) => [c.id, c.tint]));
  const items = cur.items.map((it) => {
    const p = getProduct(it.productId);
    const qty = Number(it.quantity);
    return {
      id: it.id,
      productId: p.id,
      name: p.name,
      // The basket was the one screen that shipped English only. The catalogue sends every
      // language with every product, and the order tracking screen does the same — but the cart
      // sent `name` alone, so a shopper who had switched to Telugu browsed in Telugu, tapped Add,
      // and watched the item turn back into English in their own basket and stay English all the
      // way through checkout. Same helper the catalogue uses, so they cannot drift.
      names: {
        hi: productName(p, 'hi') === p.name ? undefined : productName(p, 'hi'),
        te: productName(p, 'te') === p.name ? undefined : productName(p, 'te'),
      },
      unit: p.unit,
      increment: p.increment,
      // Through the image route like every other photo the app shows — and the very same address
      // the catalogue gave for this product, so the photo the shopper just tapped is already on
      // the phone. This sent the storage address itself: the full-size original, from a host the
      // rest of the app never talks to, which is why basket rows fell back to a letter.
      image: proxyImageUrl(p.image),
      blurhash: p.blurhash || null,
      tint: tintOf.get(p.category),
      variableWeight: !!p.variableWeight,
      quantity: qty.toFixed(3),
      unitPricePaise: String(p.pricePaise),
      lineTotalPaise: String(Math.round(p.pricePaise * qty)),
      note: it.note || null,
    };
  });
  const subtotal = items.reduce((s, i) => s + Number(i.lineTotalPaise), 0);
  let coupon = null;
  let discount = 0;
  let freeItem = null;
  let couponError = null;
  if (cur.couponCode) {
    // The same evaluator checkout uses (evaluateCoupon). A code that checkout would refuse stays
    // visible — so the customer can see it and remove it — but takes nothing off, and says why.
    const ev = evaluateCoupon(cid, cur.couponCode, subtotal);
    // Found the way checkout finds it (validateCoupon): whatever the case it was typed in.
    const wanted = String(cur.couponCode).trim().toLowerCase();
    const c = ev.coupon || listCoupons().find((x) => x.code.toLowerCase() === wanted);
    if (ev.error) couponError = { code: ev.error.code, message: ev.error.message };
    else {
      discount = ev.discountPaise;
      if (ev.freeLine) {
        const p = getProduct(ev.freeLine.productId);
        freeItem = {
          productId: p.id,
          name: p.name,
          unit: p.unit,
          quantity: ev.freeLine.quantity.toFixed(3),
          image: proxyImageUrl(p.image),
          valuePaise: String(Math.round(p.pricePaise * ev.freeLine.quantity)),
        };
      }
    }
    if (c)
      coupon = {
        code: c.code,
        type: c.type,
        // A coupon made without the optional label still needs words: the basket prints this line
        // under the code, and with nothing here it printed "undefined" (tracker 4 Dec 2026, #8).
        // Same fallback the coupon list uses (couponPublic).
        label: c.label || couponDiscountText(c),
        discountPaise: String(discount),
        ...(couponError ? { error: couponError } : {}),
      };
    // The code is still on the basket but its coupon has been deleted, so there is nothing to
    // look up. Checkout will refuse the order because of it, so it has to stay on screen — named,
    // with the reason, and removable. It used to vanish from the basket (and a launch offer was
    // previewed in its place) while checkout went on refusing a code nobody could see
    // (sweep 8 Dec 2026).
    else if (couponError)
      coupon = {
        code: String(cur.couponCode),
        type: null,
        label: 'No longer available',
        discountPaise: '0',
        error: couponError,
      };
  }
  // Launch offer (lib/launch-offer.js) — only when no coupon is applied: one discount per order.
  let offer = null;
  if (!coupon) {
    // Judged by the community the order would go to (its own six-week window, row 17).
    const communityId = defaultAddress(cid)?.communityId || null;
    const o = launchOfferFor(cid, subtotal, Date.now(), { communityId });
    if (o && o.discountPaise > 0) {
      discount = Math.min(o.discountPaise, subtotal);
      offer = { type: o.type, label: o.label, discountPaise: String(discount) };
    }
    // The first order's free greens (row 17): shown here exactly as checkout will add it, at ₹0.
    const gift = items.length ? firstOrderFreeItem(cid, Date.now(), { communityId }) : null;
    if (gift) {
      const p = getProduct(gift.productId);
      freeItem = {
        productId: p.id,
        name: p.name,
        unit: p.unit,
        quantity: gift.quantity.toFixed(3),
        image: proxyImageUrl(p.image),
        valuePaise: String(Math.round(p.pricePaise * gift.quantity)),
        source: 'LAUNCH_FIRST',
      };
    }
  }
  const k = constants();
  // One function computes the bill, here and at commit, so what the checkout screen quotes and
  // what the card is charged cannot drift apart.
  const b = priceBreakdown({
    subtotalPaise: subtotal,
    discountPaise: discount,
    deliveryChargePaise: k.deliveryChargePaise,
    charges: k.charges,
    tax: k.tax,
  });
  return {
    items,
    subtotalPaise: String(subtotal),
    couponDiscountPaise: String(discount),
    offer,
    deliveryChargePaise: String(b.deliveryChargePaise),
    /** Every fee line, in the order the app should print them. */
    chargeLines: b.chargeLines.map((l) => ({
      id: l.id,
      label: l.label,
      amountPaise: String(l.amountPaise),
    })),
    chargesTotalPaise: String(b.chargesTotalPaise),
    taxLabel: b.taxLabel,
    taxPaise: String(b.taxPaise),
    taxRates: taxRatesOf(b.taxPaise, b.taxBreakdown),
    totalPaise: String(b.totalPaise),
    minOrderValuePaise: String(k.minOrderValuePaise),
    meetsMinimum: subtotal >= k.minOrderValuePaise,
    coupon,
    /** Why the applied code takes nothing off — checkout refuses it with this same error. */
    couponError,
    /** A FREE_ITEM coupon's gift: added to the order as a ₹0 line. */
    freeItem,
    walletBalancePaise: String(wallet(cid).balancePaise),
  };
}

/** @returns {StoreResult<{ ok: true }>} */
export function setCartItem(cid, { productId, quantity, note }) {
  const prod = getProduct(productId);
  if (!prod) return { error: { status: 404, code: 'NOT_FOUND', message: 'Product not found' } };
  if (prod.availability && prod.availability !== 'AVAILABLE')
    return {
      error: { status: 409, code: 'UNAVAILABLE', message: `${prod.name} is sold out right now.` },
    };
  // Dairy and meat stay off sale until their checks are met (lib/category-gates.js). Taking one
  // out of a basket is always allowed.
  if (Number(quantity) > 0 && !gateAllows(prod))
    return {
      error: { status: 409, code: 'UNAVAILABLE', message: `${prod.name} is not on sale yet.` },
    };
  const qty = Number(quantity);
  const inc = Number(prod.increment);
  if (!(qty >= 0) || Math.abs(Math.round(qty / inc) * inc - qty) > 1e-6)
    return {
      error: {
        status: 422,
        code: 'VALIDATION',
        message: `Quantity must be in steps of ${prod.increment}`,
      },
    };
  if (qty > prod.dailyCap)
    return {
      error: {
        status: 422,
        code: 'CAP_EXCEEDED',
        message: `Only ${prod.dailyCap} ${prod.unit.toLowerCase()} available today.`,
      },
    };
  const cur = cart(cid);
  const existing = cur.items.find((i) => i.productId === productId);
  if (qty === 0) cur.items = cur.items.filter((i) => i.productId !== productId);
  else if (existing) {
    existing.quantity = qty;
    if (note !== undefined) existing.note = note;
  } else cur.items.push({ id: id('ci', 8), productId, quantity: qty, note: note || null });
  saveCart(cid);
  return { ok: true };
}

export function removeCartItem(cid, lineId) {
  const cur = cart(cid);
  cur.items = cur.items.filter((i) => i.id !== lineId && i.productId !== lineId);
  saveCart(cid);
}
export function setCartCoupon(cid, code) {
  cart(cid).couponCode = code;
  saveCart(cid);
}
export function clearCartCoupon(cid) {
  cart(cid).couponCode = null;
  saveCart(cid);
}
export const rawCart = (cid) => cart(cid);
export function clearCart(cid) {
  cs.carts.set(cid, { items: [], couponCode: null });
  saveCart(cid);
}

/**
 * Put an abandoned order's lines back in the basket.
 *
 * The basket is emptied when the order is CREATED, not when it is paid — so backing out of the
 * payment sheet left the shopper with a failed order and nothing to retry with, and the app asked
 * them to pick everything again. This returns the lines so "try again" means one tap.
 *
 * Only ever fills an EMPTY basket: if they have since started a new one, that is the basket they
 * are working on and silently merging a dead order into it would be worse than doing nothing.
 * @returns {boolean} whether anything was restored
 */
export function restoreCartFromOrder(cid, order) {
  const cur = cart(cid);
  if (cur.items.length) return false;
  const items = (order?.items || [])
    // A coupon's free gift is not something the customer put in the basket; restored as a line it
    // came back at full price. The coupon is restored below and will add the gift again.
    .filter((i) => i.productId && !i.free)
    .map((i) => ({
      id: id('ci', 8),
      productId: i.productId,
      quantity: Number(i.quantity),
      note: i.note || null,
    }));
  if (!items.length) return false;
  cs.carts.set(cid, { items, couponCode: order.couponCode || null });
  saveCart(cid);
  return true;
}
export const cartCount = (cid) => cart(cid).items.length;

// ── wallet ────────────────────────────────────────────────────────────────────
export const getWallet = (cid) => wallet(cid);
/**
 * Move money in or out of a wallet, and record why.
 *
 * Deliberately SYNCHRONOUS. The checkout path reads the balance, debits it and clears the cart
 * with no `await` in between, and that is the only thing making the operation atomic on a
 * single-threaded event loop. Making this async for durability would open a window between the
 * read and the write where a second request sees a stale balance — trading one correctness
 * property for another. So the in-memory mutation stays synchronous, and the durable write is
 * QUEUED (ordered per customer) for the caller to await before it responds. See flushWallet.
 *
 * @param {string} cid
 * @param {'CREDIT'|'DEBIT'} direction
 * @param {number} amount positive integer paise; the direction carries the sign
 * @param {string} source TOPUP | ORDER | REFUND
 * @param {string} [ref] order number or gateway payment id
 * @param {string} [note]
 * @param {{ actor?: string, idempotencyKey?: string }} [opts]
 */
export function ledgerPush(cid, direction, amount, source, ref, note, opts = {}) {
  const w = wallet(cid);
  // The invariants live HERE, not in the callers. Today exactly one call site debits and it
  // clamps with Math.min — but that is a property of that caller, not of the ledger, and the next
  // person to add a goodwill-credit endpoint will not know to re-derive it.
  if (!Number.isInteger(amount) || amount < 0)
    throw new Error(`ledgerPush: amount must be a non-negative integer of paise, got ${amount}`);
  if (direction !== 'CREDIT' && direction !== 'DEBIT')
    throw new Error(`ledgerPush: unknown direction ${direction}`);
  if (direction === 'DEBIT' && amount > w.balancePaise)
    throw new Error(
      `ledgerPush: refusing to overdraw ${cid} — balance ${w.balancePaise}, debit ${amount}`,
    );

  // The same movement is applied once. The ledger table has always refused a second row with the
  // same key; memory used to apply it anyway, raising a balance with nothing recorded behind it.
  const idempotencyKey =
    opts.idempotencyKey || defaultLedgerKey(cid, source, direction, ref, amount);
  const keys = keysOf(cid);
  if (keys.has(idempotencyKey)) return { id: null, duplicate: true, idempotencyKey };
  keys.add(idempotencyKey);

  const after = direction === 'CREDIT' ? w.balancePaise + amount : w.balancePaise - amount;
  w.balancePaise = after;
  const entry = {
    id: `led_${shortId(10)}`,
    customerId: cid,
    direction,
    amountPaise: amount,
    balanceAfterPaise: after,
    source,
    reference: ref || null,
    note: note || null,
    actor: opts.actor || 'system',
    idempotencyKey,
    createdAt: new Date().toISOString(),
  };
  // In-memory history keeps the display shape the API already serves.
  w.ledger.unshift({
    id: entry.id,
    direction,
    amountPaise: String(amount),
    balanceAfterPaise: String(after),
    source,
    reference: entry.reference,
    note: entry.note,
    createdAt: entry.createdAt,
  });
  persist.ledgerAppend({ ...entry, createdAt: new Date(entry.createdAt) }, cid, after);
  return entry;
}

/**
 * Wait for this customer's queued wallet writes to land.
 *
 * Call before responding on any path that moved money. Persistence is write-behind everywhere
 * else because losing a cached read costs nothing; losing a wallet credit costs a customer their
 * money, and "the API said CAPTURED" should not be able to outlive the row that proves it.
 */
export const flushWallet = (cid) => drainChain(`customer:${cid}`);

// ── payments (intents; the mock's /payments/verify doubles as the webhook) ──────
/**
 * @param {string} cid
 * @param {{ purpose: string, orderId?: string, amountPaise: number, meta?: any }} intent
 *   No order for a top-up. `meta` carries what the capture step needs to build the thing this
 *   payment pays for when there is no order to hang it on — a SUBSCRIPTION enrolment's
 *   {planId, sizeKey, communityId}. It is kept in memory only (not a persisted payment column): the
 *   common verify/webhook capture happens in the same process, and capture.js refunds to the wallet
 *   if it is ever missing (a restart between enrol and capture), so nothing is charged for nothing.
 */
export function createPayment(cid, { purpose, orderId, amountPaise, meta = null }) {
  const paymentId = id('pay', 10);
  const payment = {
    id: paymentId,
    customerId: cid,
    purpose,
    orderId: orderId || null,
    amountPaise,
    status: 'CREATED',
    razorpayOrderId: `order_${shortId(14)}`,
    ...(meta ? { meta } : {}),
  };
  cs.payments.set(paymentId, payment);
  persist.paymentUpsert(payment);
  return payment;
}
export const getPayment = (paymentId) => cs.payments.get(paymentId) || null;
/**
 * Record the order id Razorpay issued for this intent AND write it to the database.
 *
 * createPayment persists a placeholder (`order_xxx`) before the gateway call. Setting the real id on
 * the in-memory object alone (what the routes used to do) left the placeholder in Postgres: after a
 * restart the webhook and the reconcile sweep look payments up by Razorpay's order id and found
 * nothing, so a customer who had paid stayed "awaiting payment" (review #1, 21 Nov 2026).
 */
export function setGatewayOrderId(payment, razorpayOrderId) {
  payment.razorpayOrderId = razorpayOrderId;
  persist.paymentUpsert(payment);
  return payment;
}
/** Every payment intent (a copy of the list, not the objects). For sweeps that look across them. */
export const listPayments = () => [...cs.payments.values()];
/** Find a payment from Razorpay's order id — the only handle the webhook has. */
export function paymentByRazorpayOrderId(razorpayOrderId) {
  if (!razorpayOrderId) return null;
  for (const p of cs.payments.values()) if (p.razorpayOrderId === razorpayOrderId) return p;
  return null;
}
/**
 * Has this gateway payment already settled one of our intents?
 *
 * A Razorpay signature proves "(order, payment) was really paid on this merchant account". It does
 * NOT say which of OUR payment intents it belongs to, so the same genuine receipt must never be
 * accepted twice. Without this, one real ₹100 payment settles an unlimited number of intents.
 */
export function paymentByRazorpayPaymentId(razorpayPaymentId, exceptId) {
  if (!razorpayPaymentId) return null;
  for (const p of cs.payments.values())
    if (p.razorpayPaymentId === razorpayPaymentId && p.id !== exceptId) return p;
  return null;
}

/** Any payment intent for this order, whatever its state — what the expiry sweeper has to respect. */
export function paymentForOrder(orderId) {
  if (!orderId) return null;
  for (const p of cs.payments.values())
    if (p.orderId === orderId && p.purpose === 'ORDER') return p;
  return null;
}

/**
 * The captured gateway payment for an order, if there is one — what a refund has to act on.
 */
export function capturedPaymentForOrder(orderId) {
  if (!orderId) return null;
  for (const p of cs.payments.values())
    if (p.orderId === orderId && p.status === 'CAPTURED' && p.purpose === 'ORDER') return p;
  return null;
}

/**
 * Every captured gateway payment a cancellation has to send back: the order's own payment AND each
 * paid top-up for items added to it afterwards. Looking only at the first (as capturedPaymentForOrder
 * does) cancelled an order and kept the money for the items added to it.
 *
 * An orphaned capture is left out on purpose: that money was already returned to the wallet when it
 * arrived, and refunding it to the bank as well would pay it back twice.
 */
export function refundablePaymentsForOrder(orderId) {
  if (!orderId) return [];
  return [...cs.payments.values()].filter(
    (p) =>
      p.orderId === orderId &&
      p.status === 'CAPTURED' &&
      !p.orphan &&
      (p.purpose === 'ORDER' || p.purpose === 'ORDER_ADDITION'),
  );
}
/** Persist a payment after a route mutates it (e.g. status -> CAPTURED on verify). */
export const savePayment = (payment) => persist.paymentUpsert(payment);

// ── devices ──────────────────────────────────────────────────────────────────
export function registerDevice(cid, token) {
  const set = cs.devices.get(cid) || cs.devices.set(cid, new Set()).get(cid);
  if (token) {
    // One phone, one account. The database row already MOVES to the new account (upsert on the
    // token), but the in-memory copy kept it under the previous account too — so whoever signed in
    // on this phone before kept receiving their order updates on it (review #42, 21 Nov 2026).
    for (const [other, tokens] of cs.devices) if (other !== cid) tokens.delete(token);
    set.add(token);
    persist.deviceUpsert(cid, token);
  }
}
/**
 * Stop sending this customer's notifications to this phone (they signed out on it).
 * Only removes the token if it is registered to THIS customer — a sign-out must not be able to
 * unregister someone else's phone.
 */
export function unregisterDevice(cid, token) {
  const set = cs.devices.get(cid);
  if (!token || !set?.has(token)) return false;
  set.delete(token);
  persist.deviceDelete(cid, token);
  return true;
}
/** A customer's registered Expo push tokens (for the push sender). */
export const getDevices = (cid) => [...(cs.devices.get(cid) || [])];
/** Every account id that has at least one registered device (for scheduled reminders). */
export const customersWithDevices = () =>
  [...cs.devices.keys()].filter((cid) => (cs.devices.get(cid)?.size || 0) > 0);

// ── notifications (the in-app notification centre) ─────────────────────────────
const NOTIF_MAX = 100; // per customer; the feed is a recent history, not an archive

/**
 * Append a notification to a customer's feed and persist it (best-effort). Returns the record so the
 * caller can also hand it to push / WhatsApp. Title and body are clamped; data is free-form JSON.
 */
export function addNotification(cid, { type = 'INFO', title = '', body = '', data = {} } = {}) {
  if (!cid) return null;
  const n = {
    id: id('ntf'),
    customerId: cid,
    type: String(type).slice(0, 40),
    title: String(title).slice(0, 140),
    body: String(body).slice(0, 700),
    data: data && typeof data === 'object' ? data : {},
    readAt: null,
    createdAt: new Date().toISOString(),
  };
  const list = cs.notifications.get(cid) || cs.notifications.set(cid, []).get(cid);
  list.push(n);
  if (list.length > NOTIF_MAX) list.splice(0, list.length - NOTIF_MAX);
  persist.notificationUpsert(n);
  return n;
}

/** Newest-first feed for a customer. */
export function listNotifications(cid, { limit = 50 } = {}) {
  const list = cs.notifications.get(cid) || [];
  return list.slice(-limit).reverse();
}

export function unreadNotificationCount(cid) {
  return (cs.notifications.get(cid) || []).reduce((n, x) => n + (x.readAt ? 0 : 1), 0);
}

export function markNotificationRead(cid, nid) {
  const n = (cs.notifications.get(cid) || []).find((x) => x.id === nid);
  if (n && !n.readAt) {
    n.readAt = new Date().toISOString();
    persist.notificationUpsert(n);
  }
  return n || null;
}

export function markAllNotificationsRead(cid) {
  const now = new Date().toISOString();
  let count = 0;
  for (const n of cs.notifications.get(cid) || [])
    if (!n.readAt) {
      n.readAt = now;
      persist.notificationUpsert(n);
      count += 1;
    }
  return count;
}

// ── meal-plan adherence check-ins ──────────────────────────────────────────────
const MEALLOG_MAX = 1000; // per customer; plenty for months of a few meals a day

/**
 * Record (or replace) a check-in for one planned meal on one day. Keyed by (date, slot): a second
 * response for the same meal updates the first rather than piling up — the user answers each meal once.
 */
export function upsertMealLog(cid, fields) {
  const list = cs.mealLogs.get(cid) || cs.mealLogs.set(cid, []).get(cid);
  const existing = list.find((m) => m.date === fields.date && m.slot === fields.slot);
  const row = existing || {
    id: id('meal'),
    customerId: cid,
    createdAt: new Date().toISOString(),
    audience: 'SUPER_ADMIN',
  };
  Object.assign(row, {
    date: fields.date,
    slot: fields.slot,
    mealName: fields.mealName ?? row.mealName ?? null,
    status: fields.status ?? row.status ?? 'FOLLOWED',
    plannedKcal: fields.plannedKcal ?? row.plannedKcal ?? null,
    // `undefined` keeps what is there; an explicit null clears it (a corrected or re-logged meal
    // must be able to drop a stale estimate, not inherit it).
    actualKcal: fields.actualKcal !== undefined ? fields.actualKcal : (row.actualKcal ?? null),
    items: fields.items !== undefined ? fields.items : (row.items ?? null),
    photoKey: fields.photoKey !== undefined ? fields.photoKey : (row.photoKey ?? null),
    note: fields.note !== undefined ? fields.note : (row.note ?? null),
    confidence: fields.confidence !== undefined ? fields.confidence : (row.confidence ?? null),
  });
  if (!existing) {
    list.push(row);
    if (list.length > MEALLOG_MAX) list.splice(0, list.length - MEALLOG_MAX);
  }
  persist.mealLogUpsert(row);
  backupMealLog(row);
  return structuredClone(row);
}

/**
 * Remove one meal log. Returns the removed row (so the caller can delete its photo) or null.
 * The customer owns this record: deleting it is immediate and complete.
 */
export function deleteMealLog(cid, mid) {
  const list = cs.mealLogs.get(cid) || [];
  const i = list.findIndex((x) => x.id === mid);
  if (i < 0) return null;
  const [row] = list.splice(i, 1);
  persist.mealLogDelete(row.id);
  dropMealLogBackup(row.id);
  return structuredClone(row);
}

/** Every meal log of a customer, removed — account deletion, or "delete my food history". */
export function deleteMealLogsForCustomer(cid) {
  const list = cs.mealLogs.get(cid) || [];
  cs.mealLogs.delete(cid);
  for (const m of list) {
    persist.mealLogDelete(m.id);
    dropMealLogBackup(m.id);
  }
  return list.map((m) => structuredClone(m));
}

/** Detach stored photos from logs older than `beforeDate` (YYYY-MM-DD); returns the storage keys to delete. */
export function expireMealPhotos(beforeDate) {
  const keys = [];
  for (const list of cs.mealLogs.values()) {
    for (const m of list) {
      if (m.photoKey && m.date < beforeDate) {
        keys.push(m.photoKey);
        m.photoKey = null;
        persist.mealLogUpsert(m);
        backupMealLog(m);
      }
    }
  }
  return keys;
}

export function getMealLog(cid, mid) {
  const m = (cs.mealLogs.get(cid) || []).find((x) => x.id === mid);
  return m ? structuredClone(m) : null;
}

/**
 * Logs for a customer, optionally within an inclusive [from, to] date range (YYYY-MM-DD).
 * @param {string} cid
 * @param {{ from?: string, to?: string }} [range]
 */
export function listMealLogs(cid, { from, to } = {}) {
  let list = cs.mealLogs.get(cid) || [];
  if (from) list = list.filter((m) => m.date >= from);
  if (to) list = list.filter((m) => m.date <= to);
  return list
    .map((m) => structuredClone(m))
    .sort((a, b) => (a.date + a.slot).localeCompare(b.date + b.slot));
}

/** test helper */
export function _reset() {
  for (const k of Object.keys(cs)) cs[k] = cs[k] instanceof Map ? new Map() : cs[k];
}

/**
 * Does every cached balance still equal the sum of its ledger entries?
 *
 * The balance column is a cache; the entries are the record. Nothing should be able to move one
 * without the other — they are written in a single transaction — but "should" is why this check
 * exists. A drift means money was moved by something that did not go through ledgerPush, and the
 * consequence is specific and bad: refund idempotency reads the ledger, so a balance that is
 * right while the entries are missing makes `refundedForOrder` see zero and refund a cancelled
 * order all over again.
 *
 * Reported, never auto-corrected. Which side is right is a judgement about real money.
 *
 * @param {Array<{id:string, walletBalancePaise:number}>} customers
 * @param {Array<{customerId:string, direction:string, amountPaise:number}>} entries
 */
export function checkWalletIntegrity(customers, entries) {
  const summed = new Map();
  for (const e of entries) {
    const delta = e.direction === 'CREDIT' ? e.amountPaise : -e.amountPaise;
    summed.set(e.customerId, (summed.get(e.customerId) || 0) + delta);
  }
  const drifted = [];
  for (const c of customers) {
    const cached = c.walletBalancePaise ?? 0;
    const fromLedger = summed.get(c.id) || 0;
    // A customer with a balance but no entries is the pre-backfill state, not drift.
    if (!summed.has(c.id)) continue;
    if (cached !== fromLedger)
      drifted.push({ customerId: c.id, cached, fromLedger, diff: cached - fromLedger });
  }
  return drifted;
}

/*
 * A second copy of every meal log in the OpsRecord table (kind 'mealLog').
 *
 * Meal logs have their own MealLog table, which is created by hand on each database — and if it is
 * missing, the tracker used to save into memory only and lose everything at the next restart. The
 * OpsRecord table is the one every operational feature already depends on, so a copy there keeps
 * the food history whatever the state of MealLog. At start-up the two are merged (newest wins).
 */
function backupMealLog(row) {
  putOpsSoft('mealLog', row.id, row);
}
function dropMealLogBackup(mealId) {
  removeOps('mealLog', mealId).catch(() => {});
}

/**
 * Lay the OpsRecord copies over what the MealLog table returned. Call after hydrateCustomerData and
 * after loadOps. A log present in only one of the two is kept; when in both, the copy holding more
 * (items or a later estimate) is the one that wrote last, so the backup — written with every
 * change — wins.
 * @param {any[]} rows
 */
export function mergeMealLogBackups(rows) {
  let added = 0;
  for (const m of rows || []) {
    if (!m?.id || !m.customerId || !m.date || !m.slot) continue;
    const list =
      cs.mealLogs.get(m.customerId) || cs.mealLogs.set(m.customerId, []).get(m.customerId);
    const i = list.findIndex((x) => x.id === m.id);
    const row = { ...m };
    delete row.kind;
    if (i >= 0) list[i] = { ...list[i], ...row };
    else {
      list.push(row);
      added += 1;
    }
  }
  for (const [cid, list] of cs.mealLogs) {
    list.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    cs.mealLogs.set(cid, list);
  }
  return added;
}
