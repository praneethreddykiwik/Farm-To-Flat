/**
 * Support tickets — problems or complaints about using the app (or the website) that are not about
 * one order. A wrong delivery has its own path (the order's "Report a problem", lib/order-issues);
 * this is for "the app will not let me pay", "I cannot change my address", "the screen is blank".
 *
 * A ticket is a short thread: the customer's first message, then replies both ways. The team moves
 * it OPEN → IN_PROGRESS → RESOLVED (or CLOSED when there is nothing to do), and every reply from the
 * team reaches the customer's notification centre and phone.
 *
 * Stored in OpsRecord (kind 'ticket'). Deleting an account deletes its tickets (privacy policy §9).
 */
import { getOps, listOps, putOps, removeOps } from '../ops-store.js';
import { id as newId } from './ids.js';

export const TICKET_CATEGORIES = {
  APP_PROBLEM: 'The app is not working properly',
  PAYMENT: 'Payment or refund',
  QUALITY: 'Quality of what I received',
  ACCOUNT: 'Sign-in or my account',
  DELIVERY: 'Delivery or my community',
  SUGGESTION: 'An idea or suggestion',
  OTHER: 'Something else',
};
export const TICKET_STATUSES = ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'];

/**
 * Ticket priority (build list row 31). Payment or refund, app problems and quality are answered
 * first, the same day; an idea or suggestion within 30 days (Rapture7's proposal, App Build List
 * v1). The rest — sign-in, delivery, something else — sit between, within two days.
 *
 * Derived from the category, never stored, so changing a rule here re-sorts every ticket at once
 * and old tickets need no migration.
 */
export const TICKET_PRIORITY = {
  PAYMENT: 'HIGH',
  APP_PROBLEM: 'HIGH',
  QUALITY: 'HIGH',
  ACCOUNT: 'NORMAL',
  DELIVERY: 'NORMAL',
  OTHER: 'NORMAL',
  SUGGESTION: 'LOW',
};
export const PRIORITY_TARGET = {
  HIGH: 'Reply the same day',
  NORMAL: 'Reply within 2 days',
  LOW: 'Reply within 30 days',
};
const PRIORITY_RANK = { HIGH: 0, NORMAL: 1, LOW: 2 };
const IST_MS = 5.5 * 3600e3;
const HOUR = 3600e3;

/**
 * When the first reply is due. "Same day" means by the end of that day in India; a request that
 * arrives after 8 PM is due by noon the next day, so nobody is set up to miss a deadline that
 * falls ten minutes after the ticket arrived.
 * @param {string} createdAt
 * @param {string} priority
 */
export function replyDueAt(createdAt, priority) {
  const t = Date.parse(createdAt);
  if (priority === 'LOW') return new Date(t + 30 * 24 * HOUR).toISOString();
  if (priority === 'NORMAL') return new Date(t + 48 * HOUR).toISOString();
  const ist = t + IST_MS;
  const dayStart = ist - (ist % (24 * HOUR)); // midnight IST, in "IST ms"
  const hourIst = (ist - dayStart) / HOUR;
  const dueIst = hourIst >= 20 ? dayStart + 36 * HOUR : dayStart + 24 * HOUR - 1000;
  return new Date(dueIst - IST_MS).toISOString();
}

/** The team's first reply: stored from now on, read from the thread for older tickets. */
const firstReplyOf = (t) => t.firstReplyAt || t.messages.find((m) => m.from === 'TEAM')?.at || null;

const mins = (a, b) =>
  a && b ? Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 6e4)) : null;

/**
 * Priority, target and the clock for one ticket.
 * @param {any} t
 * @param {number} [nowMs]
 */
export function ticketTiming(t, nowMs = Date.now()) {
  const priority = TICKET_PRIORITY[t.category] || 'NORMAL';
  const dueAt = replyDueAt(t.createdAt, priority);
  const firstReplyAt = firstReplyOf(t);
  const reply = firstReplyAt
    ? Date.parse(firstReplyAt) <= Date.parse(dueAt)
      ? 'ON_TIME'
      : 'LATE'
    : t.status === 'RESOLVED' || t.status === 'CLOSED'
      ? 'NO_REPLY'
      : nowMs > Date.parse(dueAt)
        ? 'OVERDUE'
        : 'WAITING';
  return {
    priority,
    target: PRIORITY_TARGET[priority],
    replyDueAt: dueAt,
    firstReplyAt,
    firstReplyMins: mins(t.createdAt, firstReplyAt),
    resolutionMins: mins(t.createdAt, t.resolvedAt),
    reply,
  };
}

/** Open work first, highest priority first, the one due soonest first; then the rest, newest. */
export function byUrgency(a, b, nowMs = Date.now()) {
  const open = (t) => t.status === 'OPEN' || t.status === 'IN_PROGRESS';
  if (open(a) !== open(b)) return open(a) ? -1 : 1;
  if (!open(a)) return String(b.updatedAt).localeCompare(String(a.updatedAt));
  const ta = ticketTiming(a, nowMs);
  const tb = ticketTiming(b, nowMs);
  const waiting = (x) => (x.firstReplyAt ? 1 : 0); // not yet answered comes first
  return (
    waiting(ta) - waiting(tb) ||
    PRIORITY_RANK[ta.priority] - PRIORITY_RANK[tb.priority] ||
    ta.replyDueAt.localeCompare(tb.replyDueAt)
  );
}

const median = (xs) => {
  const v = xs.filter((x) => x !== null).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : Math.round((v[m - 1] + v[m]) / 2);
};

/**
 * Reply and resolution times by priority, over tickets raised in the last `days` days.
 * @param {{ days?: number, nowMs?: number }} [opts]
 */
export function ticketStats({ days = 30, nowMs = Date.now() } = {}) {
  const since = nowMs - days * 24 * HOUR;
  const rows = listOps('ticket').filter((t) => Date.parse(t.createdAt) >= since);
  return Object.keys(PRIORITY_RANK).map((priority) => {
    const mine = rows
      .map((t) => ({ t, x: ticketTiming(t, nowMs) }))
      .filter(({ x }) => x.priority === priority);
    const replied = mine.filter(({ x }) => x.firstReplyAt);
    return {
      priority,
      target: PRIORITY_TARGET[priority],
      raised: mine.length,
      replied: replied.length,
      onTime: replied.filter(({ x }) => x.reply === 'ON_TIME').length,
      overdueNow: mine.filter(({ x }) => x.reply === 'OVERDUE').length,
      medianFirstReplyMins: median(replied.map(({ x }) => x.firstReplyMins)),
      medianResolutionMins: median(mine.map(({ x }) => x.resolutionMins)),
    };
  });
}
export const MAX_OPEN_PER_CUSTOMER = 5;
export const MAX_NEW_PER_DAY = 10;

const now = () => new Date().toISOString();

/** "TKT-1001", "TKT-1002", … — something a customer can read out on the phone. */
function nextNumber() {
  let max = 1000;
  for (const t of listOps('ticket')) {
    const n = Number(String(t.number || '').replace(/^TKT-/, ''));
    if (n > max) max = n;
  }
  return `TKT-${max + 1}`;
}

/** @param {{ status?: string, customerId?: string }} [filter] */
export const listTickets = ({ status, customerId } = {}) =>
  listOps('ticket')
    .filter((t) => (!status || t.status === status) && (!customerId || t.customerId === customerId))
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));

export const getTicket = (ticketId) => getOps('ticket', ticketId);

export function ticketCounts() {
  const c = Object.fromEntries(TICKET_STATUSES.map((s) => [s, 0]));
  for (const t of listOps('ticket')) c[t.status] = (c[t.status] || 0) + 1;
  return c;
}

/**
 * A customer raises a ticket. Refused (429) when they already have several open, or have raised
 * many today — a stuck screen can make someone press Send ten times.
 */
/**
 * @param {string} customerId
 * @param {{ category: string, message: string, context?: { platform?: string, appVersion?: string, screen?: string } }} input
 */
export async function createTicket(customerId, { category, message, context = {} }) {
  const mine = listTickets({ customerId });
  const open = mine.filter((t) => t.status === 'OPEN' || t.status === 'IN_PROGRESS');
  if (open.length >= MAX_OPEN_PER_CUSTOMER)
    return {
      error: {
        status: 429,
        code: 'TOO_MANY_OPEN',
        message: `You already have ${open.length} open requests. We will reply to those first — add to one of them instead.`,
      },
    };
  const dayAgo = Date.now() - 864e5;
  if (mine.filter((t) => Date.parse(t.createdAt) > dayAgo).length >= MAX_NEW_PER_DAY)
    return {
      error: {
        status: 429,
        code: 'TOO_MANY_TODAY',
        message: 'You have raised a lot of requests today. Please wait for our reply.',
      },
    };
  const at = now();
  const ticket = {
    number: nextNumber(),
    customerId,
    category,
    status: 'OPEN',
    messages: [{ id: newId('msg', 8), from: 'CUSTOMER', text: message, at }],
    context: {
      platform: context.platform || null,
      appVersion: context.appVersion || null,
      screen: context.screen || null,
    },
    createdAt: at,
    updatedAt: at,
    resolvedAt: null,
  };
  return { ticket: await putOps('ticket', newId('tkt', 10), ticket) };
}

/** The customer adds to their own thread. A closed ticket is reopened by a new message. */
export async function customerReply(customerId, ticketId, text) {
  const t = getTicket(ticketId);
  if (!t || t.customerId !== customerId)
    return { error: { status: 404, code: 'NOT_FOUND', message: 'Request not found.' } };
  const at = now();
  t.messages.push({ id: newId('msg', 8), from: 'CUSTOMER', text, at });
  if (t.status === 'RESOLVED' || t.status === 'CLOSED') {
    t.status = 'OPEN';
    t.resolvedAt = null;
  }
  t.updatedAt = at;
  return { ticket: await putOps('ticket', t.id, t) };
}

/** The team replies and/or changes the status. */
export async function teamUpdate(ticketId, { status, reply, actor }) {
  const t = getTicket(ticketId);
  if (!t) return { error: { status: 404, code: 'NOT_FOUND', message: 'Ticket not found.' } };
  const at = now();
  if (reply) t.messages.push({ id: newId('msg', 8), from: 'TEAM', text: reply, at, actor });
  // The first-reply time (row 31) is kept once and never moved by later replies.
  if (reply && !t.firstReplyAt) t.firstReplyAt = firstReplyOf(t) || at;
  if (status && status !== t.status) {
    t.status = status;
    t.resolvedAt = status === 'RESOLVED' || status === 'CLOSED' ? at : null;
  } else if (reply && t.status === 'OPEN') {
    t.status = 'IN_PROGRESS'; // someone is on it
  }
  t.updatedAt = at;
  return { ticket: await putOps('ticket', t.id, t) };
}

export async function deleteTicket(ticketId) {
  if (!getTicket(ticketId)) return false;
  await removeOps('ticket', ticketId);
  return true;
}

/** Account erasure: every ticket the customer raised goes with the account. */
export async function deleteTicketsOf(customerId) {
  for (const t of listTickets({ customerId })) await removeOps('ticket', t.id);
}

/** What the customer sees: no internal actor emails. */
export const ticketCustomer = (t) => ({
  id: t.id,
  number: t.number,
  category: t.category,
  categoryLabel: TICKET_CATEGORIES[t.category] || t.category,
  status: t.status,
  messages: t.messages.map(({ id, from, text, at }) => ({ id, from, text, at })),
  createdAt: t.createdAt,
  updatedAt: t.updatedAt,
  resolvedAt: t.resolvedAt,
});
