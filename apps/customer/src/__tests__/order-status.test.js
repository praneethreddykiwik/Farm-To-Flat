/**
 * The words for an order's status.
 *
 * The pill keyed "PACKED" while the server sends "PACKING", so an order on the packing bench showed
 * the raw code. Nothing caught it because the mock never packs an order — so this pins the table to
 * the statuses the server really sends (apps/api serialize.js, lib/order-lifecycle.js).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ISSUE_STATUS_LABEL,
  ORDER_STATUS_LABEL,
  inWords,
  issueStatusLabel,
  orderStatusLabel,
} from '../lib/orderStatus';
import { LIVE_STEPS } from '../lib/liveOrder';

const SERVER_STATUSES = [
  'PENDING_PAYMENT',
  'PAYMENT_FAILED',
  'CONFIRMED',
  'PACKING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
];

describe('order status words', () => {
  it('has words for every status the server sends, and none of them is the code', () => {
    for (const s of SERVER_STATUSES) {
      expect(ORDER_STATUS_LABEL[s], s).toBeTruthy();
      expect(orderStatusLabel(s)).not.toBe(s);
      expect(orderStatusLabel(s)).not.toMatch(/_/);
    }
  });

  it('says "Being packed" for an order on the packing bench', () => {
    expect(orderStatusLabel('PACKING')).toBe('Being packed');
  });

  it('covers every step of the live track', () => {
    for (const s of LIVE_STEPS) expect(ORDER_STATUS_LABEL[s], s).toBeTruthy();
  });

  it('turns a status it has never heard of into words rather than printing the code', () => {
    expect(orderStatusLabel('READY_FOR_PICKUP')).toBe('Ready for pickup');
    expect(orderStatusLabel(undefined)).toBe('');
    expect(inWords('PACKED')).toBe('Packed');
  });

  it('the pill has a colour for every status, under the same key', () => {
    const src = readFileSync(new URL('../ui/StatusPill.js', import.meta.url), 'utf8');
    for (const s of SERVER_STATUSES) expect(src, s).toMatch(new RegExp(`\\n  ${s}: \\{`));
    expect(src).not.toMatch(/\n {2}PACKED: \{/);
    // …and takes its words from the tested table, not a copy of its own.
    expect(src).toMatch(/orderStatusLabel\(status\)/);
  });
});

describe('a reported problem’s status', () => {
  it('is in words for each state the server uses', () => {
    expect(issueStatusLabel('OPEN')).toBe('Being reviewed');
    expect(issueStatusLabel('RESOLVED')).toBe('Resolved');
    expect(issueStatusLabel('DECLINED')).toBe('Declined');
    expect(Object.keys(ISSUE_STATUS_LABEL)).toEqual(['OPEN', 'RESOLVED', 'DECLINED']);
  });

  it('does not throw, or print a code, when the status is missing or new', () => {
    expect(issueStatusLabel(undefined)).toBe('Being reviewed');
    expect(issueStatusLabel(null)).toBe('Being reviewed');
    expect(issueStatusLabel('IN_REVIEW')).toBe('In review');
  });
});
