/**
 * The words on one wallet statement row, and the statement's heading.
 *
 * Pure on purpose — no React Native — so the guards are unit-tested. Entries written before the
 * ledger had its own table are passed through as they were stored (apps/api customer-store.js
 * `mergeLedger`), so a row can arrive without a date, a reference or a running balance: none of
 * those may print as "Invalid Date", "null" or "bal ₹0", and none may take the whole card down.
 */
import { formatDateTime } from './dates';
import { formatPaise } from './money';

/** What each kind of movement is called when the entry carries no note of its own. */
export const LEDGER_SOURCE_LABEL = {
  TOPUP: 'Top-up',
  ORDER: 'Order',
  REFUND: 'Refund',
  ADJUSTMENT: 'Adjustment',
  // Invite rewards (apps/api lib/growth.js) — used to fall through to "Adjustment".
  REFERRAL: 'Invite reward',
};

/** Which known kind an entry is; anything unrecognised is shown as an adjustment. */
export const ledgerSourceKey = (source) => (LEDGER_SOURCE_LABEL[source] ? source : 'ADJUSTMENT');

/** A date-time for the row, or '' when the entry has none we can read. Never throws. */
export function ledgerWhen(ts) {
  if (ts == null || ts === '') return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return formatDateTime(ts);
}

/**
 * @param {any} entry
 * @returns {{ sourceKey: string, title: string, meta: string, balance: string|null }}
 */
export function ledgerRowText(entry) {
  const sourceKey = ledgerSourceKey(entry?.source);
  const after = entry?.balanceAfterPaise;
  return {
    sourceKey,
    title: entry?.note || LEDGER_SOURCE_LABEL[sourceKey],
    meta: [ledgerWhen(entry?.createdAt), entry?.reference].filter(Boolean).join(' · '),
    // No running balance on the entry means say nothing — not "bal ₹0".
    balance: after == null || after === '' ? null : formatPaise(after),
  };
}

/** "Statement · 12 entries": the count says at a glance that this is the whole history. */
export function statementHeading(count) {
  const n = Number(count) || 0;
  if (n <= 0) return 'Statement';
  return `Statement · ${n} ${n === 1 ? 'entry' : 'entries'}`;
}
