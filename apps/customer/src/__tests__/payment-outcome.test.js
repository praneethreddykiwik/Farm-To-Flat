/**
 * What the answer to /payments/verify means.
 *
 * "The gateway took the money" and "the order was placed" are different facts, and three screens
 * (checkout, confirm-a-day, add-to-order) used to treat any answer as the second. The shapes below
 * are the server's own (apps/api routes/wallet.js, lib/capture.js).
 */
import { describe, expect, it } from 'vitest';
import {
  apiMessage,
  inWalletSentence,
  itemsAddedCopy,
  itemsNotAddedCopy,
  orderNotPlacedCopy,
  verifyOutcome,
} from '../lib/paymentOutcome';

const held = { id: 'ord_1', orderNumber: 'F2F-1', status: 'PENDING_PAYMENT' };
const confirmed = { ...held, status: 'CONFIRMED' };

describe('verify answer → was the order placed?', () => {
  it('a captured payment with a confirmed order is placed, and that order is the one to show', () => {
    const o = verifyOutcome({ status: 'CAPTURED', order: confirmed }, held);
    expect(o.placed).toBe(true);
    expect(o.order).toBe(confirmed);
  });

  it('an orphaned payment is NOT placed, and carries the reason and the wallet balance', () => {
    const cancelled = { ...held, status: 'CANCELLED' };
    const o = verifyOutcome(
      { status: 'CAPTURED', orphaned: true, order: cancelled, walletBalancePaise: '62000' },
      held,
    );
    expect(o.placed).toBe(false);
    expect(o.order).toBe(cancelled);
    expect(o.walletBalancePaise).toBe('62000');
    const late = verifyOutcome({ orphaned: true, reason: 'ORDER_CUTOFF_PASSED', order: confirmed });
    expect(late.placed).toBe(false); // the order is fine; the ADDED items were turned away
    expect(late.reason).toBe('ORDER_CUTOFF_PASSED');
  });

  it('an order the server returns in a dead state is not placed, even without the flag', () => {
    for (const status of ['CANCELLED', 'PAYMENT_FAILED', 'PENDING_PAYMENT'])
      expect(verifyOutcome({ status: 'CAPTURED', order: { ...held, status } }, held).placed).toBe(
        false,
      );
  });

  it('an order already moving (the answer arrived late) still counts as placed', () => {
    for (const status of ['PACKING', 'OUT_FOR_DELIVERY', 'DELIVERED'])
      expect(verifyOutcome({ duplicate: true, order: { ...held, status } }).placed).toBe(true);
  });

  it('an older server’s repeat answer — no order, no flag — falls back to the order in hand', () => {
    const o = verifyOutcome({ status: 'CAPTURED', duplicate: true }, held);
    expect(o.placed).toBe(true);
    expect(o.order).toBe(held); // the held order's own "awaiting payment" does not count against it
    expect(o.walletBalancePaise).toBeNull();
  });

  it('the repeat answer from the current server is read like the first', () => {
    expect(verifyOutcome({ duplicate: true, order: confirmed }, held).order).toBe(confirmed);
    const o = verifyOutcome(
      { duplicate: true, orphaned: true, order: { ...held, status: 'CANCELLED' } },
      held,
    );
    expect(o.placed).toBe(false);
  });

  it('never throws on an empty answer, and never invents an order', () => {
    expect(verifyOutcome(undefined)).toEqual({
      placed: true,
      order: null,
      reason: null,
      walletBalancePaise: null,
    });
    expect(verifyOutcome(null, null).order).toBeNull();
    expect(verifyOutcome({ order: null }, held).order).toBe(held);
  });

  it('only the literal flag counts — a missing or falsy one is not "orphaned"', () => {
    expect(verifyOutcome({ orphaned: false, order: confirmed }).placed).toBe(true);
    expect(verifyOutcome({ orphaned: undefined, order: confirmed }).placed).toBe(true);
  });
});

describe('what the customer is told', () => {
  it('says the order was not placed and where the money is, with the balance when known', () => {
    const c = orderNotPlacedCopy({ reason: null, walletBalancePaise: '62000' });
    expect(c.title).toBe('Order not placed');
    expect(c.message).toBe('The amount you paid is in your wallet. Wallet balance ₹620.');
  });

  it('does not print a balance it was not given — never "₹0"', () => {
    const c = orderNotPlacedCopy({ reason: null, walletBalancePaise: null });
    expect(c.message).toBe('The amount you paid is in your wallet.');
    expect(c.message).not.toMatch(/₹/);
    expect(inWalletSentence(undefined)).not.toMatch(/₹|undefined|null|NaN/);
  });

  it('is translated for the checkout screen', () => {
    expect(orderNotPlacedCopy({ walletBalancePaise: '62000' }, 'te').message).toMatch(/₹620/);
    expect(orderNotPlacedCopy({ walletBalancePaise: null }, 'hi').title).toMatch(/[ऀ-ॿ]/);
    expect(orderNotPlacedCopy({ walletBalancePaise: null }, 'te').title).toMatch(/[ఀ-౿]/);
  });

  it('says added items were not added, and why when the order had closed', () => {
    const late = itemsNotAddedCopy({ reason: 'ORDER_CUTOFF_PASSED', walletBalancePaise: '4000' });
    expect(late.title).toBe('Items not added');
    expect(late.message).toMatch(/closed for changes/);
    expect(late.message).toMatch(/in your wallet\. Wallet balance ₹40\./);
    expect(itemsNotAddedCopy({ reason: null, walletBalancePaise: null }).message).toBe(
      'The amount you paid is in your wallet.',
    );
  });

  it('names what a cash order grew by only when the server said', () => {
    expect(itemsAddedCopy({ addedPaise: '12550' })).toEqual({
      title: 'Items added to your order',
      message: '₹125.50 more to pay at the door.',
    });
    for (const res of [
      {},
      undefined,
      { addedPaise: null },
      { addedPaise: '0' },
      { addedPaise: 'x' },
    ])
      expect(itemsAddedCopy(res)).toEqual({ title: 'Items added to your order' });
  });
});

describe('an error message fit to show', () => {
  it('is the server’s own words for an API error', () => {
    expect(
      apiMessage({ status: 409, code: 'PAYMENT_MISMATCH', message: 'That payment…' }, 'Fallback'),
    ).toBe('That payment…');
    expect(apiMessage({ status: 0, code: 'NETWORK', message: 'No connection.' }, 'x')).toBe(
      'No connection.',
    );
  });

  it('is never a JavaScript error’s — the bug that told a customer "Cannot read property id"', () => {
    expect(
      apiMessage(new TypeError("Cannot read property 'id' of null"), 'Could not confirm'),
    ).toBe('Could not confirm');
    expect(apiMessage(new Error('boom'), 'F')).toBe('F');
    expect(apiMessage({ message: 'no code here' }, 'F')).toBe('F');
    expect(apiMessage(undefined, 'F')).toBe('F');
    expect(apiMessage('a string', 'F')).toBe('F');
    expect(apiMessage({ code: 'X', message: '' }, 'F')).toBe('F');
  });
});
