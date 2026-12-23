// Server-side OTP delivery via MSG91. We generate & verify the OTP ourselves (see
// customer-store.js); MSG91 only DELIVERS it.
//
// WHATSAPP IS THE DELIVERY CHANNEL. It is billed as a Meta "authentication" conversation — roughly
// a third of the cost of a utility message — and, unlike SMS in India, it needs no TRAI/DLT
// registration at all. That removes the entity/header/template DLT paperwork from the launch path.
//
// The SMS path is kept below and stays dormant unless OTP_FALLBACK_SMS=1. It exists because a
// number that is not on WhatsApp can never receive a code, and that customer cannot sign in at all
// — with no fallback, "not on WhatsApp" means "locked out". Turn it on and a failed WhatsApp send
// retries over SMS (which then does need the DLT template).
//
// SERVER .env only, never EXPO_PUBLIC:
//   MSG91_AUTH_KEY              account auth key (both channels)
//   MSG91_WA_NUMBER             the integrated WhatsApp Business number, e.g. 919876543210
//   MSG91_WA_TEMPLATE_NAME      approved AUTHENTICATION template name
//   MSG91_WA_TEMPLATE_LANG      template language code, e.g. en_US   (default en_US)
//   MSG91_WA_TEMPLATE_NAMESPACE template namespace from the WABA
//   MSG91_WA_TEMPLATE_BUTTON    "0" if the template has no copy-code button (default: it has one)
//   OTP_FALLBACK_SMS=1          also try SMS when WhatsApp delivery fails
//   MSG91_SENDER_ID / MSG91_OTP_TEMPLATE_ID   SMS-only, DLT-registered (fallback path)
const AUTH_KEY = process.env.MSG91_AUTH_KEY;

// Every MSG91 call gives up after 8 s. Without a limit a hung connection held the request open —
// the customer's OTP spinner, or an order notification — for as long as the socket lived. A
// timeout throws like any other network failure, so the existing error handling (SMS fallback,
// "code not sent") takes over (review #18, 21 Nov 2026).
export const MSG91_TIMEOUT_MS = 8000;

const WA_NUMBER = process.env.MSG91_WA_NUMBER;
const WA_TEMPLATE = process.env.MSG91_WA_TEMPLATE_NAME;
const WA_LANG = process.env.MSG91_WA_TEMPLATE_LANG || 'en_US';
const WA_NAMESPACE = process.env.MSG91_WA_TEMPLATE_NAMESPACE;
// Meta's authentication templates carry a copy-code button that takes the OTP as its own variable.
// A template without one rejects the extra component, so it is switchable.
const WA_HAS_BUTTON = process.env.MSG91_WA_TEMPLATE_BUTTON !== '0';

// Order and complaint updates. Each is a separate approved UTILITY template; either may be unset,
// and that notification is then simply not sent — the feature is dormant, not broken.
const WA_TEMPLATE_DELIVERY = process.env.MSG91_WA_TEMPLATE_DELIVERY;
const WA_TEMPLATE_COMPLAINT = process.env.MSG91_WA_TEMPLATE_COMPLAINT;

const SENDER = process.env.MSG91_SENDER_ID;
const SMS_TEMPLATE = process.env.MSG91_OTP_TEMPLATE_ID;
const SMS_FALLBACK = process.env.OTP_FALLBACK_SMS === '1';

const IS_TEST = process.env.NODE_ENV === 'test';

/** WhatsApp is configured and usable. Off in the test env so the suite stays offline. */
export const whatsappEnabled = !IS_TEST && !!(AUTH_KEY && WA_NUMBER && WA_TEMPLATE);
/** SMS is configured AND explicitly enabled as a fallback. */
export const smsFallbackEnabled = !IS_TEST && SMS_FALLBACK && !!(AUTH_KEY && SMS_TEMPLATE);
/** Any channel at all can deliver a code. */
export const msg91Enabled = whatsappEnabled || smsFallbackEnabled;

/**
 * What is configured, for the operator — names and booleans only, NEVER the auth key.
 *
 * Readiness is the AND of three separate things, and the difference matters: an account can hold a
 * valid auth key for weeks while the WhatsApp number is still being verified by Meta and the
 * authentication template is still awaiting approval. `whatsappEnabled` collapses all three into
 * one false, which says nothing about which one to go and fix.
 */
export function channelStatus() {
  const missing = [];
  if (!AUTH_KEY) missing.push('MSG91_AUTH_KEY');
  if (!WA_NUMBER) missing.push('MSG91_WA_NUMBER');
  if (!WA_TEMPLATE) missing.push('MSG91_WA_TEMPLATE_NAME');
  return {
    whatsapp: {
      ready: whatsappEnabled,
      authKey: !!AUTH_KEY,
      number: WA_NUMBER || null,
      template: WA_TEMPLATE || null,
      language: WA_LANG,
      namespace: WA_NAMESPACE || null,
      copyCodeButton: WA_HAS_BUTTON,
      missing,
    },
    smsFallback: {
      ready: smsFallbackEnabled,
      enabled: SMS_FALLBACK,
      sender: SENDER || null,
      template: SMS_TEMPLATE || null,
    },
    notifications: {
      delivery: WA_TEMPLATE_DELIVERY || null,
      complaint: WA_TEMPLATE_COMPLAINT || null,
    },
    // Every WhatsApp message to customers, in the order a customer meets them: the template name
    // each one is sent with, or null when that message is not set up (then it simply is not sent;
    // the in-app notification and push still are). Names only, never the auth key.
    messages: [
      {
        key: 'placed',
        label: 'Order placed',
        env: 'MSG91_WA_TEMPLATE_PLACED',
        template: placedTemplate,
      },
      {
        key: 'packed',
        label: 'Order packed',
        env: 'MSG91_WA_TEMPLATE_PACKED',
        template: packedTemplate,
      },
      {
        key: 'delivery',
        label: 'Out for delivery',
        env: 'MSG91_WA_TEMPLATE_DELIVERY',
        template: WA_TEMPLATE_DELIVERY || null,
      },
      {
        key: 'delivered',
        label: 'Delivered',
        env: 'MSG91_WA_TEMPLATE_DELIVERED',
        template: deliveredTemplate,
      },
      {
        key: 'cancelRequested',
        label: 'Cancellation requested',
        env: 'MSG91_WA_TEMPLATE_CANCEL_REQUESTED',
        template: cancelRequestedTemplate,
      },
      {
        key: 'cancelled',
        label: 'Order cancelled',
        env: 'MSG91_WA_TEMPLATE_CANCELLED',
        template: cancelledTemplate,
      },
      {
        key: 'refund',
        label: 'Refund on its way',
        env: 'MSG91_WA_TEMPLATE_REFUND',
        template: refundTemplate,
      },
      {
        key: 'complaint',
        label: 'Reply to a complaint',
        env: 'MSG91_WA_TEMPLATE_COMPLAINT',
        template: WA_TEMPLATE_COMPLAINT || null,
      },
      {
        key: 'feedback',
        label: 'How was your order?',
        env: 'MSG91_WA_TEMPLATE_FEEDBACK',
        template: feedbackTemplate,
      },
      {
        key: 'cutoffReminder',
        label: 'Cut-off reminder (opted-in only)',
        env: 'MSG91_WA_TEMPLATE_CUTOFF_REMINDER',
        template: cutoffReminderTemplate,
      },
      {
        key: 'winBack',
        label: 'Win-back, day 14 (opted-in only)',
        env: 'MSG91_WA_TEMPLATE_WIN_BACK',
        template: winBackTemplate,
      },
    ],
    // Off in the test env on purpose, so the suite never reaches the network.
    suppressedByTestEnv: IS_TEST,
  };
}

/** 10-digit Indian number → the 91-prefixed form both MSG91 APIs expect. */
const toE164 = (mobile) => `91${String(mobile).replace(/\D/g, '').slice(-10)}`;

const deliveryError = (message) =>
  // Generic on purpose: this builder is shared by the login code and the order/complaint
  // templates, and "OTP delivery failed" on an order notification sends whoever reads the log
  // looking at the wrong feature.
  Object.assign(new Error(message || 'WhatsApp delivery failed'), {
    status: 502,
    code: 'OTP_SEND_FAILED',
  });

/**
 * Deliver a login OTP over WhatsApp, using an approved Meta AUTHENTICATION template.
 * The same code fills the body variable and the copy-code button, which is how Meta's
 * authentication templates are shaped.
 * @param {{ mobile: string, otp: string }} args
 */
export async function sendOtpWhatsApp({ mobile, otp }) {
  const components = { body_1: { type: 'text', value: String(otp) } };
  if (WA_HAS_BUTTON) components.button_1 = { subtype: 'url', type: 'text', value: String(otp) };

  const body = {
    integrated_number: WA_NUMBER,
    content_type: 'template',
    payload: {
      messaging_product: 'whatsapp',
      type: 'template',
      template: {
        name: WA_TEMPLATE,
        language: { code: WA_LANG, policy: 'deterministic' },
        ...(WA_NAMESPACE ? { namespace: WA_NAMESPACE } : {}),
        to_and_components: [{ to: [toE164(mobile)], components }],
      },
    },
  };

  const r = await fetch('https://api.msg91.com/api/v5/whatsapp/whatsapp-outbound-message/bulk/', {
    method: 'POST',
    headers: { authkey: AUTH_KEY, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(MSG91_TIMEOUT_MS),
    body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  // MSG91 answers 200 with an error envelope on template/number problems, so the status alone is
  // not enough to call it delivered.
  if (!r.ok || data?.type === 'error' || data?.status === 'error')
    throw deliveryError(data?.message);

  // ACCEPTED IS NOT DELIVERED, and that gap is where "no OTP arrived" lives.
  //
  // This endpoint queues the message. Meta validates the template afterwards, so a template whose
  // shape does not match what we send — most often a copy-code button we add that the approved
  // template does not have, or a missing namespace — is accepted here with a 200 and then silently
  // dropped. The customer is told a code is on its way and nothing ever comes, and nothing in our
  // logs disagrees.
  //
  // We cannot see Meta's verdict from here, but MSG91 returns a request id that identifies this
  // exact send in their dashboard's delivery log. Logging it is the difference between "OTP does
  // not work" and a row somebody can open and read the rejection reason from.
  const requestId = data?.request_id || data?.data?.request_id || null;
  // eslint-disable-next-line no-console
  console.error(
    `[otp] WhatsApp queued at MSG91 — request_id=${requestId || 'none returned'} template=${WA_TEMPLATE} lang=${WA_LANG} button=${WA_HAS_BUTTON ? 'yes' : 'no'} namespace=${WA_NAMESPACE ? 'set' : 'unset'}`,
  );
  return data;
}

/** Which notification templates are configured. */
export const deliveryTemplate = WA_TEMPLATE_DELIVERY || null;
export const complaintTemplate = WA_TEMPLATE_COMPLAINT || null;

// The remaining lifecycle templates. Each is a separate approved UTILITY template read from its own
// env var; any that is unset simply means that event is not sent over WhatsApp (app + push still go).
export const placedTemplate = process.env.MSG91_WA_TEMPLATE_PLACED || null;
export const packedTemplate = process.env.MSG91_WA_TEMPLATE_PACKED || null;
export const deliveredTemplate = process.env.MSG91_WA_TEMPLATE_DELIVERED || null;
export const cancelledTemplate = process.env.MSG91_WA_TEMPLATE_CANCELLED || null;
export const cancelRequestedTemplate = process.env.MSG91_WA_TEMPLATE_CANCEL_REQUESTED || null;
export const refundTemplate = process.env.MSG91_WA_TEMPLATE_REFUND || null;
export const feedbackTemplate = process.env.MSG91_WA_TEMPLATE_FEEDBACK || null;
/** The 5 PM cut-off reminder (Rapture7 brief, NEXT). Dormant until an approved template is set. */
export const cutoffReminderTemplate = process.env.MSG91_WA_TEMPLATE_CUTOFF_REMINDER || null;
/** Rapture7 WP-9: the day-14 "your last basket" win-back message (owner creates it in MSG91/Meta). */
export const winBackTemplate = process.env.MSG91_WA_TEMPLATE_WIN_BACK || null;
/** Microgreens: "your weekly subscription is active" — dormant until the owner approves a template. */
export const subscriptionStartedTemplate = process.env.MSG91_WA_TEMPLATE_SUB_STARTED || null;

/**
 * Meta rejects a template parameter containing a newline, a tab, or more than four consecutive
 * spaces — the whole send fails with a validation error, not a stripped character. Operators type
 * complaint resolutions by hand into a textarea, so multi-line text arriving here is the normal
 * case rather than the exotic one; flattening it is what keeps the message sendable.
 *
 * The length cap is Meta's own 1024-character ceiling for a body parameter, left some room.
 * @param {unknown} v
 */
export const templateParam = (v) => {
  const flat = String(v ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
  return flat.length > 900 ? `${flat.slice(0, 897)}…` : flat;
};

/**
 * WhatsApp consent (App Build List row 2). Registered by lib/contact-prefs.js — this module stays
 * free of store imports. (mobile, kind) → may this number be sent a message of this kind?
 * @type {((mobile: string, kind: string) => boolean) | null}
 */
let whatsappGate = null;
/** @param {(mobile: string, kind: string) => boolean} fn */
export function setWhatsappGate(fn) {
  whatsappGate = fn;
}

/**
 * The kind of a send when the caller did not say. Templates that are not about the customer's own
 * order are non-transactional and need the customer's WhatsApp opt-in; everything else keeps
 * today's behaviour.
 */
export function kindOfTemplate(template) {
  if (template && template === cutoffReminderTemplate) return 'reminder';
  return 'transactional';
}

/**
 * Send any approved template, filling body_1…body_N in order.
 *
 * Separate from sendOtpWhatsApp because an authentication template is a different shape: it repeats
 * the code into a copy-code button, which a utility template has no equivalent of.
 *
 * `kind`: 'transactional' (an update about the customer's own order), or 'reminder' / 'offer' /
 * 'marketing', which go only to customers who ticked "Send my order updates on WhatsApp". A send
 * that is refused resolves to `{ skipped: 'NO_WHATSAPP_CONSENT' }` without reaching MSG91.
 *
 * @param {{ mobile: string, template: string, lang?: string, params?: unknown[], kind?: string }} args
 */
export async function sendTemplate({ mobile, template, lang, params = [], kind }) {
  const k = kind || kindOfTemplate(template);
  // Fail closed: a non-transactional send with no way to check consent does not go.
  if (k !== 'transactional' && !(whatsappGate && whatsappGate(mobile, k)))
    return { skipped: 'NO_WHATSAPP_CONSENT' };
  const components = {};
  params.forEach((v, i) => {
    components[`body_${i + 1}`] = { type: 'text', value: templateParam(v) };
  });

  const body = {
    integrated_number: WA_NUMBER,
    content_type: 'template',
    payload: {
      messaging_product: 'whatsapp',
      type: 'template',
      template: {
        name: template,
        language: { code: lang || WA_LANG, policy: 'deterministic' },
        ...(WA_NAMESPACE ? { namespace: WA_NAMESPACE } : {}),
        to_and_components: [{ to: [toE164(mobile)], components }],
      },
    },
  };

  const r = await fetch('https://api.msg91.com/api/v5/whatsapp/whatsapp-outbound-message/bulk/', {
    method: 'POST',
    headers: { authkey: AUTH_KEY, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(MSG91_TIMEOUT_MS),
    body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data?.type === 'error' || data?.status === 'error')
    throw deliveryError(data?.message);
  return data;
}

/**
 * Deliver a login OTP by SMS (fallback only). Needs a DLT-registered sender + an OTP template with
 * an `##OTP##` variable.
 * @param {{ mobile: string, otp: string }} args
 */
export async function sendOtpSms({ mobile, otp }) {
  const url = new URL('https://control.msg91.com/api/v5/otp');
  url.searchParams.set('template_id', SMS_TEMPLATE);
  url.searchParams.set('mobile', toE164(mobile));
  url.searchParams.set('otp', String(otp)); // send OUR code (MSG91 won't generate its own)
  url.searchParams.set('otp_expiry', '5'); // minutes — matches our own 5-min expiry
  if (SENDER) url.searchParams.set('sender', SENDER);

  const r = await fetch(url, {
    method: 'POST',
    headers: { authkey: AUTH_KEY, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(MSG91_TIMEOUT_MS),
    body: JSON.stringify({}),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data?.type === 'error') throw deliveryError(data?.message);
  return data;
}

/**
 * Deliver the code on whichever channel is configured: WhatsApp first, SMS only if it is switched
 * on as a fallback. Throws OTP_SEND_FAILED when every available channel fails.
 * @param {{ mobile: string, otp: string }} args
 * @returns {Promise<{ channel: 'whatsapp'|'sms' }>}
 */
export async function deliverOtp({ mobile, otp }) {
  let firstError;
  if (whatsappEnabled) {
    try {
      await sendOtpWhatsApp({ mobile, otp });
      return { channel: 'whatsapp' };
    } catch (e) {
      firstError = e;
      // eslint-disable-next-line no-console
      console.warn(`[otp] WhatsApp delivery failed: ${e.message}`);
    }
  }
  if (smsFallbackEnabled) {
    await sendOtpSms({ mobile, otp });
    return { channel: 'sms' };
  }
  throw firstError || deliveryError('No OTP delivery channel is configured.');
}
