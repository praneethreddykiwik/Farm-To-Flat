/**
 * Rapture7 D8 — sign-ups without an order: accounts that signed in but never placed an order,
 * counted by community (their saved address), by how they arrived (the install tag, if any) and by
 * how long ago they signed up. Counts only — no names or numbers leave this function.
 * Staff and app-review numbers, and accounts waiting to be deleted, are left out.
 */
import { listOrders, getCommunity } from '../store.js';
import { listAddresses, listCustomerRecords } from '../customer-store.js';
import { getOps } from '../ops-store.js';
import { wasPlaced } from './customer-history.js';
import { ruleReason } from './test-data.js';

const DAY = 86_400_000;
const AGES = [
  { key: '0-2', label: '0–2 days', max: 2 },
  { key: '3-7', label: '3–7 days', max: 7 },
  { key: '8-30', label: '8–30 days', max: 30 },
  { key: '30+', label: 'Over 30 days', max: Infinity },
];

export function signupsWithoutOrder({ from, to }, now = Date.now()) {
  const ordered = new Set(
    listOrders()
      .filter(wasPlaced)
      .map((o) => o.customerId)
      .filter(Boolean),
  );
  const rows = [];
  for (const c of listCustomerRecords()) {
    if (ordered.has(c.id)) continue;
    if (ruleReason({ mobile: c.mobile })) continue;
    if (getOps('deletion', c.id)) continue;
    const at = Date.parse(c.createdAt || '');
    if (!Number.isFinite(at)) continue;
    const addr = listAddresses(c.id)[0] || null;
    const attr = getOps('attribution', c.id) || {};
    rows.push({
      at,
      day: new Date(at + 330 * 60e3).toISOString().slice(0, 10),
      community: addr
        ? getCommunity(addr.communityId)?.name || addr.communityName || '—'
        : 'No address yet',
      source: attr.sourceTag || (attr.promoterCode ? 'counter' : null) || 'No tag',
    });
  }
  const tally = (list, f) =>
    [...list.reduce((m, r) => m.set(f(r), (m.get(f(r)) || 0) + 1), new Map())]
      .map(([key, n]) => ({ key, n }))
      .sort((a, b) => b.n - a.n);
  const inRange = rows.filter((r) => r.day >= from && r.day <= to);
  return {
    total: rows.length,
    signedUpInRange: inRange.length,
    byCommunity: tally(rows, (r) => r.community),
    bySource: tally(rows, (r) => r.source),
    byAge: AGES.map((a, i) => ({
      key: a.key,
      label: a.label,
      n: rows.filter((r) => {
        const d = (now - r.at) / DAY;
        return d <= a.max && (i === 0 || d > AGES[i - 1].max);
      }).length,
    })),
  };
}
