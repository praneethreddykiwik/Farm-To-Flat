/**
 * The general Dynamic Island card (8 Dec 2026): the rules, with no React Native and no native
 * module in them. The iPhone side (targets/order-island/IslandCardWidget.swift) only draws what it
 * is given; what a card says, which buttons it has, when it shows and who sees it are all decided
 * in JavaScript, so they can change with an over-the-air update. Only a new FIELD on the card, or
 * a new layout, needs a new iPhone build.
 *
 *   a card      { kind, id, title, body, detail?, pill, symbol, timeMs?, buttons[≤3], afterAnswer?,
 *                 staleButton?, tapRoute?, endsAtMs, clearsNotification?,
 *                 startAtMs?, alertTitle?, alertBody? }
 *   a button    { label, style: 'primary'|'secondary', action: 'answer'|'open', value, icon?, done? }
 *
 * An "answer" button is noted on the phone and handed to the app the next time it runs
 * (hooks/useIslandAnswers.js routes it by `kind`). An "open" button opens the app on a route from
 * the short list below; it can never open an outside address.
 *
 * The first user is the meal-time reminder: lib/mealIsland.js.
 */

/**
 * Ask Apple for a push token for each card, so a server could later update or end a card with the
 * app closed. OFF: nothing on the server uses the token yet, and it has only been tried on the
 * simulator. Turning it on is an over-the-air change; the iPhone side is already in the build.
 */
export const ISLAND_PUSH = false;

/**
 * How many cards may wait for their time at once. iOS allows an app five cards in all, the waiting
 * ones included (not in Apple's documentation; measured on iOS 26.5, 8 Dec 2026: the sixth request
 * fails with "Maximum number of activities for target already exists"). Three waiting leaves room
 * for one card that is on screen and for the "tomorrow's order" card, which matters more.
 */
export const MAX_WAITING_CARDS = 3;

/** An answer pressed on a card is worth acting on for this long; older ones are dropped. */
export const ANSWER_KEEP_MS = 3 * 24 * 60 * 60 * 1000;

const KIND_RE = /^[a-z][a-z0-9-]{0,23}$/;
const ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const clip = (v, n) => String(v ?? '').slice(0, n);
const opt = (v, n) => (v == null || v === '' ? null : clip(v, n));

export const cardKey = (c) => `${c.kind}|${c.id}`;

function button(b) {
  if (!b || !b.label) return null;
  const action = b.action === 'answer' ? 'answer' : 'open';
  const value = clip(b.value, 200);
  // An open button must name a route inside the app; anything else is left off the card.
  if (action === 'open' && !routeFor(value)) return null;
  if (action === 'answer' && !value) return null;
  return {
    label: clip(b.label, 24),
    style: b.style === 'primary' ? 'primary' : 'secondary',
    action,
    value,
    icon: opt(b.icon, 40),
    done: action === 'answer' ? opt(b.done, 40) : null,
  };
}

/**
 * A card as the iPhone side takes it: every field present, lengths kept short (iOS limits a card's
 * data to about 4 KB), at most three buttons, no button that could leave the app. Null when it is
 * not a card at all.
 */
export function normaliseCard(card) {
  if (!card || !KIND_RE.test(String(card.kind)) || !ID_RE.test(String(card.id))) return null;
  const endsAtMs = Number(card.endsAtMs);
  if (!card.title || !Number.isFinite(endsAtMs) || endsAtMs <= 0) return null;
  const out = {
    kind: String(card.kind),
    id: String(card.id),
    title: clip(card.title, 40),
    body: clip(card.body, 80),
    detail: opt(card.detail, 40),
    pill: clip(card.pill || card.title, 14),
    symbol: clip(card.symbol || 'bell.fill', 40),
    timeMs:
      Number.isFinite(Number(card.timeMs)) && card.timeMs != null ? Number(card.timeMs) : null,
    buttons: (card.buttons || []).map(button).filter(Boolean).slice(0, 3),
    afterAnswer: opt(card.afterAnswer, 90),
    staleButton: card.staleButton ? button({ ...card.staleButton, action: 'open' }) : null,
    tapRoute: routeFor(card.tapRoute) ? clip(card.tapRoute, 200) : null,
    endsAtMs,
    clearsNotification: opt(card.clearsNotification, 80),
  };
  return { ...out, sig: cardSig(out) };
}

/** Two cards that say the same thing. The token and the start time are not part of it. */
export function cardSig(c) {
  const b = (x) => (x ? [x.label, x.style, x.action, x.value, x.icon, x.done].join('~') : '');
  const text = [
    c.kind,
    c.id,
    c.title,
    c.body,
    c.detail,
    c.pill,
    c.symbol,
    c.timeMs,
    (c.buttons || []).map(b).join('^'),
    c.afterAnswer,
    b(c.staleButton),
    c.tapRoute,
    c.endsAtMs,
    c.clearsNotification,
  ].join('|');
  // Short and stable (djb2); the card's attributes carry it, and they should stay small.
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
  return `${text.length.toString(36)}-${h.toString(36)}`;
}

/**
 * What to do about the cards of one kind that iOS holds, given the ones we want waiting.
 *
 * @param {{
 *   wanted: any[],                 // normalised cards, each with startAtMs (when it should show)
 *   live: any[],                   // native list(), already narrowed to this kind
 *   done?: Set<string>|string[],   // ids that are settled (logged, answered elsewhere): no card
 *   now: number,
 * }} p
 * @returns {{ end: string[], start: any[], covered: string[] }}
 *          end: ids to take down · start: cards to put up at their time · covered: ids a card
 *          already answers for, before anything is started
 */
export function decideCards({ wanted, live, done = [], now }) {
  const settled = new Set(done);
  const want = new Map(wanted.map((c) => [c.id, c]));
  const end = [];
  const kept = new Set();
  const early = new Set();
  for (const l of live || []) {
    if (l.answered != null) continue; // answered a moment ago; it takes itself down
    if (settled.has(l.id)) {
      end.push(l.id);
      continue;
    }
    if (l.state === 'pending') {
      // Waiting for its time. Keep it only if it still says what we would say now.
      if (want.get(l.id)?.sig === l.sig && !kept.has(l.id)) kept.add(l.id);
      else end.push(l.id);
      continue;
    }
    // On screen (or old). It stays until its end.
    if (!(Number(l.endsAtMs) > now)) end.push(l.id);
    else {
      kept.add(l.id);
      // Up before its time (put up by hand): it may be swiped away or timed out by iOS long before
      // the moment it is for, so it does not count as covering that moment.
      if (Number(want.get(l.id)?.startAtMs) > now) early.add(l.id);
    }
  }
  const start = wanted.filter((c) => !kept.has(c.id) && !settled.has(c.id));
  const covered = wanted.filter((c) => kept.has(c.id) && !early.has(c.id)).map((c) => c.id);
  return { end: [...new Set(end)], start, covered };
}

// ───────────────────────── links from a card into the app ─────────────────────────

/** Screens a card may open. Short on purpose; add a screen here when a new kind of card needs it. */
const OPEN_SCREENS = ['/meal-checkin', '/calendar', '/(tabs)', '/(tabs)/plan'];
const OPEN_PATTERNS = [
  { re: /^\/order\/([A-Za-z0-9_-]{1,64})$/, pathname: '/order/[id]', param: 'id' },
  { re: /^\/confirm\/(\d{4}-\d{2}-\d{2})$/, pathname: '/confirm/[date]', param: 'date' },
];
const PARAM_RE = /^[A-Za-z0-9_.:-]{0,64}$/;

/**
 * A route written on a card ("/meal-checkin?slot=dinner&do=snap") as the app's router takes it, or
 * null when it is not one of the screens a card may open. No scheme, no host, nothing outside.
 * @param {any} route
 * @returns {{ pathname: string, params: Record<string, string> } | null}
 */
export function routeFor(route) {
  const text = String(route || '');
  if (!text.startsWith('/') || text.startsWith('//') || text.length > 200) return null;
  const [path, query = ''] = text.split('?');
  /** @type {Record<string, string>} */
  const params = {};
  for (const pair of query.split('&')) {
    if (!pair) continue;
    const [k, v = ''] = pair.split('=');
    let key;
    let value;
    try {
      key = decodeURIComponent(k);
      value = decodeURIComponent(v);
    } catch {
      return null;
    }
    if (!/^[a-z][A-Za-z0-9]{0,15}$/.test(key) || !PARAM_RE.test(value)) return null;
    params[key] = value;
  }
  if (OPEN_SCREENS.includes(path)) return { pathname: path, params };
  for (const p of OPEN_PATTERNS) {
    const m = p.re.exec(path);
    if (m) return { pathname: p.pathname, params: { ...params, [p.param]: m[1] } };
  }
  return null;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/**
 * The route as a card's link carries it. The card sends it as base64url (IslandCardWidget.swift):
 * a route has its own "?", "&" and "=", and a link is decoded once on its way into the app, which
 * cut everything after the first "&" off. A route written plainly is still read, for what that
 * leaves of it. Anything else is null. What comes back is only text: routeFor decides.
 * @param {any} to
 * @returns {string | null}
 */
export function unpackRoute(to) {
  const text = typeof to === 'string' ? to : '';
  if (!text || text.length > 400) return null;
  if (text.startsWith('/')) return text;
  if (!/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) return null;
  let out = '';
  let bits = 0;
  let have = 0;
  for (const ch of text) {
    bits = (bits << 6) | B64.indexOf(ch);
    have += 6;
    if (have < 8) continue;
    have -= 8;
    const byte = (bits >> have) & 0xff;
    if (byte < 0x20 || byte > 0x7e) return null; // a route is plain printable text
    out += String.fromCharCode(byte);
  }
  return out;
}

/**
 * A link from a card has arrived (app/island.js). Where may it go?
 *
 * With the token of a card we put up, to the route as written. Without it (an old card, or a link
 * somebody made by hand), only to the screen itself: the parts that make a screen DO something
 * (`?do=snap`) are dropped. An unknown screen goes nowhere.
 *
 * @param {{ kind?: any, id?: any, k?: any, to?: any }} link
 * @param {Record<string, { token?: string }>} saved  the cards this phone put up
 * @param {number} [now]
 */
export function resolveIslandLink(link, saved, now = Date.now()) {
  const to = unpackRoute(link?.to);
  const route = routeFor(to);
  if (!route) return null;
  const mine = saved?.[cardKey({ kind: String(link.kind || ''), id: String(link.id || '') })];
  const genuine = !!mine?.token && !!link.k && mine.token === String(link.k);
  if (!genuine) {
    const base = routeFor(String(to).split('?')[0]);
    return base ? { pathname: base.pathname, params: base.params } : null;
  }
  // `n` makes each press its own arrival, so the same button on a later card is acted on again.
  return { pathname: route.pathname, params: { ...route.params, n: String(now) } };
}

// ───────────────────────── answers pressed on a card ─────────────────────────

/**
 * Tidy the answers waiting to be acted on: well-formed, one per card (the last press wins), not
 * too old.
 * @param {any[]} answers  { kind, id, value, token, at }
 * @param {number} now
 */
export function cleanAnswers(answers, now) {
  const byCard = new Map();
  for (const a of answers || []) {
    if (!a || !KIND_RE.test(String(a.kind)) || !ID_RE.test(String(a.id))) continue;
    if (typeof a.value !== 'string' || !a.value || a.value.length > 200) continue;
    const at = Number(a.at) || now;
    if (now - at > ANSWER_KEEP_MS || at - now > 60000) continue;
    byCard.set(cardKey(a), {
      kind: a.kind,
      id: a.id,
      value: a.value,
      token: String(a.token || ''),
      at,
    });
  }
  return [...byCard.values()];
}

/** Did this answer come from a card this phone put up? */
export function answerIsGenuine(a, saved) {
  const mine = saved?.[cardKey(a)];
  return !!mine?.token && mine.token === a.token;
}

/**
 * The code that acts on an answer: the one for its card's kind, and only when the answer came from
 * a card this phone put up. Null means the answer is dropped (a kind this version of the app does
 * not know, or a press that was not on one of our cards).
 * @param {any} answer
 * @param {Record<string, { token?: string }>} saved
 * @param {Record<string, Function>} handlers  kind → what to do
 * @returns {Function | null}
 */
export function handlerFor(answer, saved, handlers) {
  const kind = String(answer?.kind || '');
  const handler = Object.prototype.hasOwnProperty.call(handlers || {}, kind)
    ? handlers[kind]
    : null;
  return typeof handler === 'function' && answerIsGenuine(answer, saved) ? handler : null;
}

/** Forget cards that ended long enough ago that no answer for them can still be waiting. */
export function pruneSaved(saved, now) {
  /** @type {Record<string, any>} */
  const out = {};
  for (const [k, v] of Object.entries(saved || {}))
    if (v && Number(v.endsAtMs) + ANSWER_KEEP_MS > now) out[k] = v;
  return out;
}
