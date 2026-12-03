/**
 * A refund is paid once, even across a restart.
 *
 * The guard that stops an order's wallet payment being refunded twice reads the wallet's history in
 * memory. At boot that history used to come from a JSON copy on the customer row, which is only
 * refreshed at sign-in, so a refund made since then was missing after a restart and the same order
 * could be refunded again. The balance rose in memory while the ledger table quietly refused the
 * duplicate row.
 */
import { beforeEach, describe, expect, it } from 'vitest';

process.env.NODE_ENV = 'test';
const { hydrateCustomerData, getWallet, ledgerPush } = await import('../src/customer-store.js');
const { refundOrderWallet } = await import('../src/lib/order-lifecycle.js');

const CID = 'cus_restart';
const order = { id: 'ord_1', customerId: CID, orderNumber: 'F2F-9001', walletAppliedPaise: 50000 };
const row = (o) => ({
  customerId: CID,
  note: null,
  actor: 'system',
  createdAt: new Date('2026-12-01T10:00:00Z'),
  ...o,
});
/** What the database holds after: top-up 500, order 500, refund 500. */
const TABLE = [
  row({
    id: 'led_3',
    direction: 'CREDIT',
    amountPaise: 50000,
    balanceAfterPaise: 50000,
    source: 'REFUND',
    reference: 'F2F-9001',
    idempotencyKey: `${CID}:REFUND:CREDIT:F2F-9001:50000`,
    createdAt: new Date('2026-12-01T10:02:00Z'),
  }),
  row({
    id: 'led_2',
    direction: 'DEBIT',
    amountPaise: 50000,
    balanceAfterPaise: 0,
    source: 'ORDER',
    reference: 'F2F-9001',
    idempotencyKey: `${CID}:ORDER:DEBIT:F2F-9001:50000`,
    createdAt: new Date('2026-12-01T10:01:00Z'),
  }),
  row({
    id: 'led_1',
    direction: 'CREDIT',
    amountPaise: 50000,
    balanceAfterPaise: 50000,
    source: 'TOPUP',
    reference: 'pay_abc',
    idempotencyKey: `${CID}:TOPUP:CREDIT:pay_abc:50000`,
  }),
];
/** The stale JSON copy on the customer row: written at sign-in, before the order and its refund. */
const STALE_COPY = [
  {
    id: 'led_1',
    direction: 'CREDIT',
    amountPaise: '50000',
    balanceAfterPaise: '50000',
    source: 'TOPUP',
    reference: 'pay_abc',
    note: null,
    createdAt: '2026-12-01T10:00:00.000Z',
  },
];
const boot = (ledgerEntries) =>
  hydrateCustomerData({
    customers: [
      {
        id: CID,
        mobile: '9000000123',
        walletBalancePaise: 50000,
        walletLedger: STALE_COPY,
        createdAt: new Date(),
      },
    ],
    addresses: [],
    sessions: [],
    devices: [],
    redemptions: [],
    payments: [],
    carts: [],
    notifications: [],
    mealLogs: [],
    ledgerEntries,
  });

describe('wallet after a restart', () => {
  beforeEach(() => boot(TABLE));

  it('shows the full history from the ledger table, newest first', () => {
    expect(getWallet(CID).ledger.map((e) => e.id)).toEqual(['led_3', 'led_2', 'led_1']);
  });

  it('does not refund an order that the ledger says was already refunded', () => {
    expect(refundOrderWallet(order)).toBe(0);
    expect(getWallet(CID).balancePaise).toBe(50000);
  });

  it('refuses the same movement twice even when the history in memory is incomplete', () => {
    // Worst case: the table could not be read at boot, so memory has only the stale copy.
    boot([]);
    expect(refundOrderWallet(order)).toBe(50000); // memory cannot know; the first is applied
    expect(refundOrderWallet(order)).toBe(0); // the second never is
    expect(getWallet(CID).balancePaise).toBe(100000);
  });

  it('applies a movement once per idempotency key and leaves the balance alone the second time', () => {
    const a = ledgerPush(CID, 'CREDIT', 3000, 'REFERRAL', 'F2F-9002', 'Welcome', {
      idempotencyKey: 'referral-welcome:x',
    });
    const b = ledgerPush(CID, 'CREDIT', 3000, 'REFERRAL', 'F2F-9002', 'Welcome', {
      idempotencyKey: 'referral-welcome:x',
    });
    expect(a.id).toBeTruthy();
    expect(b.duplicate).toBe(true);
    expect(getWallet(CID).balancePaise).toBe(53000);
  });

  it('keeps an entry that exists only in the old copy', () => {
    boot(TABLE.slice(0, 2)); // the table is missing the top-up; the old copy has it
    expect(getWallet(CID).ledger.map((e) => e.id)).toEqual(['led_3', 'led_2', 'led_1']);
  });
});
