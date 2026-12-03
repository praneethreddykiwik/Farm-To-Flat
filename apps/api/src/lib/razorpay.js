// Server-side Razorpay. Creates REAL orders (so the app's checkout has something valid to pay) and
// verifies the payment signature with the key SECRET (which never leaves the server). Falls back to
// disabled when keys aren't set — the routes then keep their mock behaviour for local demos.
import crypto from 'node:crypto';

const KEY_ID = process.env.RAZORPAY_KEY_ID;
const KEY_SECRET = process.env.RAZORPAY_KEY_SECRET;

// Off in the test env so the suite keeps its fast, offline mock payment flow (no live API calls).
export const razorpayEnabled =
  process.env.NODE_ENV !== 'test' && !!(KEY_ID && KEY_SECRET && /^rzp_(test|live)_/.test(KEY_ID));
export const razorpayKeyId = KEY_ID || null;

/**
 * 'live', 'test' or 'off'. Derived from the key id's own prefix rather than from any separate
 * setting, so it cannot disagree with the account actually being charged.
 */
export const razorpayMode = () =>
  !razorpayEnabled ? 'off' : KEY_ID.startsWith('rzp_live_') ? 'live' : 'test';

const GATEWAY_TIMEOUT_MS = 15_000;
const AUTH = razorpayEnabled
  ? 'Basic ' + Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString('base64')
  : null;

/** Create a real Razorpay order. `amountPaise` is integer paise. Returns Razorpay's order object. */
export async function createRazorpayOrder({ amountPaise, receipt, notes }) {
  // A timeout (review #2): with none, a stalled gateway held the checkout request — and the order it
  // had already created — open until the platform killed the socket.
  const r = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: AUTH },
    body: JSON.stringify({ amount: Number(amountPaise), currency: 'INR', receipt, notes }),
    signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
  }).catch((e) => {
    throw Object.assign(new Error('The payment gateway did not answer in time.'), {
      status: 504,
      code: 'RAZORPAY_TIMEOUT',
      cause: e,
    });
  });
  const data = await r.json();
  if (!r.ok) {
    throw Object.assign(new Error(data?.error?.description || 'Razorpay order failed'), {
      status: 502,
      code: 'RAZORPAY_ORDER_FAILED',
    });
  }
  return data; // { id: 'order_...', amount, currency, ... }
}

/**
 * Refund a captured payment, in full or in part. `amountPaise` omitted refunds everything.
 *
 * `X-Razorpay-Idempotency-Key` is what makes this safe to retry: if our first attempt timed out
 * after Razorpay had already accepted it, the retry returns THAT refund instead of issuing a second
 * one. Without it a flaky network is indistinguishable from a failed refund, and the safe-looking
 * response (retry) is the one that pays the customer twice.
 */
export async function createRazorpayRefund({ paymentId, amountPaise, idempotencyKey, notes }) {
  if (!razorpayEnabled)
    throw Object.assign(new Error('Razorpay is not configured'), {
      status: 503,
      code: 'RAZORPAY_NOT_CONFIGURED',
    });
  const r = await fetch(`https://api.razorpay.com/v1/payments/${paymentId}/refund`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: AUTH,
      ...(idempotencyKey ? { 'X-Razorpay-Idempotency-Key': String(idempotencyKey) } : {}),
    },
    signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
    body: JSON.stringify({
      ...(amountPaise ? { amount: Number(amountPaise) } : {}),
      speed: 'normal',
      ...(notes ? { notes } : {}),
    }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok)
    // Carry Razorpay's own words through. A bare "refund failed" in the log tells the operator to
    // go and refund by hand but not why it could not be done automatically, and the reason is
    // usually the actionable part ("payment already refunded", "amount exceeds captured").
    throw Object.assign(
      new Error(
        data?.error?.description || data?.message || `Razorpay refund failed (${r.status})`,
      ),
      { status: 502, code: 'RAZORPAY_REFUND_FAILED', upstream: data?.error || data || null },
    );
  return data; // { id: 'rfnd_...', amount, status, payment_id, ... }
}

/** The webhook can only be trusted when a secret exists to check it against. */
export const webhookEnabled = !!process.env.RAZORPAY_WEBHOOK_SECRET;

/**
 * Verify a Razorpay webhook: HMAC_SHA256(rawBody, webhookSecret) === X-Razorpay-Signature.
 *
 * It MUST be the raw bytes Razorpay sent. Re-serialising the parsed JSON changes key order and
 * whitespace, so the hash would never match and every genuine callback would look forged.
 * @param {Buffer|string} rawBody
 * @param {string} signature
 */
export function verifyWebhookSignature(rawBody, signature) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret || !signature || !rawBody) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signature)));
  } catch {
    return false;
  }
}

/**
 * Ask the gateway what it actually took.
 *
 * The client leg carries a signature but no amount, so on its own it can confirm an order without
 * ever checking that the money matches. Stripe's guidance for exactly this shape is to re-fetch the
 * object server-side rather than trust what came back through the browser — the signature proves
 * authenticity, not value. This is that fetch.
 *
 * Returns null when the gateway cannot be reached, so the caller decides whether to proceed; it
 * never throws into a payment path.
 *
 * @param {string} paymentId Razorpay's payment id (pay_...)
 */
export async function fetchRazorpayPayment(paymentId) {
  if (!razorpayEnabled || !paymentId) return null;
  try {
    const r = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, {
      headers: { authorization: AUTH },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

/**
 * Can this server's keys open a payment at all, and what does Razorpay say about it?
 *
 * For telling two very different refund failures apart (3 Dec 2026, "Access is forbidden"): the
 * keys can READ the payment but not refund it (refunds through the API are not allowed on the
 * account), or the keys cannot even read it (it was made under other keys — test mode before
 * going live — or calls are limited to approved IP addresses). Never throws.
 *
 * @param {string} paymentId Razorpay's payment id (pay_...)
 * @returns {Promise<{ canRead: boolean|null, httpStatus: number|null, said: string|null,
 *   status?: string, amountPaise?: number, amountRefundedPaise?: number, method?: string }>}
 *   canRead null = Razorpay could not be reached, so nothing is known
 */
export async function probeRazorpayPayment(paymentId) {
  if (!razorpayEnabled || !paymentId) return { canRead: null, httpStatus: null, said: null };
  try {
    const r = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, {
      headers: { authorization: AUTH },
      signal: AbortSignal.timeout(8000),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok)
      return {
        canRead: false,
        httpStatus: r.status,
        said: data?.error?.description || data?.message || null,
      };
    return {
      canRead: true,
      httpStatus: r.status,
      said: null,
      status: data.status,
      amountPaise: Number(data.amount),
      amountRefundedPaise: Number(data.amount_refunded || 0),
      method: data.method,
    };
  } catch {
    return { canRead: null, httpStatus: null, said: null };
  }
}

/**
 * Every payment attempt against one of our gateway orders.
 *
 * This is the lookup that makes reconciliation actually work. Fetching by payment id only helps
 * when a leg already told us that id — but the case reconciliation exists for is the one where
 * nobody told us anything: the app died at the checkout sheet, the webhook was unset, the process
 * restarted. All we are left holding is our own order id. Razorpay can go the other way.
 *
 * @param {string} razorpayOrderId our gateway order id (order_...)
 * @returns {Promise<any[]|null>} attempts, newest first, or null if unreachable
 */
export async function fetchPaymentsForOrder(razorpayOrderId) {
  if (!razorpayEnabled || !razorpayOrderId) return null;
  try {
    const r = await fetch(
      `https://api.razorpay.com/v1/orders/${encodeURIComponent(razorpayOrderId)}/payments`,
      { headers: { authorization: AUTH }, signal: AbortSignal.timeout(8000) },
    );
    if (!r.ok) return null;
    const j = await r.json();
    return Array.isArray(j.items) ? j.items : [];
  } catch {
    return null;
  }
}

/** Verify a checkout result: HMAC_SHA256(`${orderId}|${paymentId}`, keySecret) === signature. */
export function verifyRazorpaySignature({ orderId, paymentId, signature }) {
  if (!KEY_SECRET || !signature) return false;
  const expected = crypto
    .createHmac('sha256', KEY_SECRET)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
  } catch {
    return false;
  }
}
