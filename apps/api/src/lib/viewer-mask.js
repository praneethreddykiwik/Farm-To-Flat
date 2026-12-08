/**
 * What the View only role sees: the same answers as an admin, with the people taken out.
 *
 * The role exists so Rapture7, the launch agency, can read orders, households and the weekly
 * numbers (App Build List item 7). They are an outside company, so under the DPDP Act they get no
 * more personal data than the purpose needs, and counting orders needs none: no names, no phone
 * numbers, no email addresses, no flats, no door codes, nothing a customer typed for the driver.
 * Community and tower stay — every report is cut by them.
 *
 * Masking happens on the way out (res.json), for every admin route the role may read, rather than
 * route by route: a field added to some answer next month is caught here without anyone
 * remembering this role exists. Three nets, widest last:
 *   1. by key — fields whose name says what they hold (mobile, email, flat, customerName…);
 *   2. by company — a `name` (or `label`) next to a phone or email is a person's name;
 *   3. by shape — any string anywhere that contains an Indian mobile number or an email address.
 * The test (viewer-role.test.js) seeds distinctive people and reads every route the role can open,
 * looking for any of their details in the raw bytes.
 */

const HIDDEN = '•••';
const ID_KEY = /(^id$|Id$|_id$|^key$|Key$|^code$|Code$|hash$|^sku$|^slug$)/;

/** Keys that hold a phone number, whatever the object around them. */
const PHONE_KEYS = new Set([
  'mobile',
  'phone',
  'msisdn',
  'whatsapp',
  'customermobile',
  'contactphone',
  'alternatemobile',
  'altmobile',
  'newmobile',
  'oldmobile',
  'promotermobile',
  'referrermobile',
  'inviteemobile',
  'refereemobile',
  // Already starred down to the last four digits for staff; the viewer gets none of it.
  'mobilemasked',
]);
/** Keys that hold an email address. Operator emails are people too. */
const EMAIL_KEYS = new Set(['email', 'customeremail', 'contactemail']);
/** Keys that are always a person's name. */
const NAME_KEYS = new Set([
  'customername',
  'fullname',
  'recipientname',
  'referrername',
  'refereename',
  'inviteename',
  'invitername',
  'promotername',
  'requestername',
  'contactname',
  'staffname',
  'drivername',
]);
/** Where someone lives, and what lets a stranger in. */
const PLACE_KEYS = new Set([
  'flat',
  'flatno',
  'flatnumber',
  'door',
  'doorno',
  'doornumber',
  'line1',
  'line2',
  'street',
  'landmark',
  'addressline',
  'fulladdress',
  'doorcode',
  'deliverycode',
  'deliveryotp',
  'otp',
]);
/** Free text a customer wrote — for the driver, or about their order. It can say anything. */
const TEXT_KEYS = new Set([
  'note',
  'notes',
  'instructions',
  'deliverynote',
  'deliveryinstructions',
  'customernote',
]);

// An Indian mobile: optional +91 / 91 / 0, then 10 digits starting 6–9, not inside a longer number.
const MOBILE_RE = /(?<!\d)(?:\+?91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}(?!\d)/g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/** Hide phone numbers and emails inside any string. */
export function scrubText(s) {
  if (typeof s !== 'string' || s.length < 6) return s;
  return s.replace(EMAIL_RE, HIDDEN).replace(MOBILE_RE, HIDDEN);
}

/** "Asha Rao" → "A•••": enough to tell two rows apart in a list, not enough to know who. */
export const initialOnly = (name) => {
  const t = typeof name === 'string' ? name.trim() : '';
  return t ? `${t[0].toUpperCase()}${HIDDEN}` : name;
};

const isPersonish = (obj) =>
  Object.keys(obj).some((k) => {
    const l = k.toLowerCase();
    return PHONE_KEYS.has(l) || l === 'email' || l === 'mobilemasked';
  });

/**
 * A deep copy of `value` with personal details hidden. Never mutates: answers are often built from
 * the live in-memory store, and masking those objects in place would erase the real data.
 * @param {unknown} value
 * @returns {unknown}
 */
export function maskForViewer(value, depth = 0) {
  if (depth > 40) return value;
  if (typeof value === 'string') return scrubText(value);
  if (Array.isArray(value)) return value.map((v) => maskForViewer(v, depth + 1));
  if (!value || typeof value !== 'object') return value;
  if (value instanceof Date) return value;
  const person = isPersonish(value);
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    const l = k.toLowerCase();
    const scalar = typeof v === 'string' || typeof v === 'number';
    if (v == null || v === '') out[k] = v;
    // A setting such as `otp: { enabled }` or `note: false` is not personal data: only a value
    // that could hold the detail itself is hidden; anything else is walked like the rest.
    else if (scalar && (PHONE_KEYS.has(l) || PLACE_KEYS.has(l) || TEXT_KEYS.has(l)))
      out[k] = HIDDEN;
    else if (scalar && EMAIL_KEYS.has(l)) out[k] = HIDDEN;
    else if (NAME_KEYS.has(l)) out[k] = initialOnly(v);
    else if (person && (l === 'name' || l === 'label' || l === 'displayname'))
      out[k] = initialOnly(v);
    // Ids, keys and codes are opaque handles the screens put back into addresses (/customers/:key).
    // A guest key is 20 hex characters, which now and then contains ten digits in a row: scrubbing
    // it as a "phone number" would break the link. They carry no personal data by construction.
    else if (typeof v === 'string' && ID_KEY.test(k)) out[k] = v;
    else out[k] = maskForViewer(v, depth + 1);
  }
  return out;
}

/**
 * Express middleware: for the View only role, every JSON answer goes through maskForViewer.
 * Mounted after adminAuthorize, so it only ever sees routes the role was allowed to read.
 * @type {ExpressHandler}
 */
export function viewerMask(req, res, next) {
  if (req.staff?.role !== 'VIEWER') return next();
  const json = res.json.bind(res);
  res.json = (body) => json(maskForViewer(body));
  next();
}
