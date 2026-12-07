/**
 * What the basket's coupon is really doing.
 *
 * The server keeps a refused code on the basket, with the reason, and a free-item code takes no
 * money off (apps/api customer-store.js priceCart). The app read neither, so both showed as
 * "applied 🎉" beside ₹0.
 */
import { describe, expect, it } from 'vitest';
import { appliedCoupon, couponState } from '../lib/coupon';

const coupon = { code: 'FARM-WELCOME', type: 'PERCENT', label: '10% off', discountPaise: '8940' };

describe('coupon on the basket', () => {
  it('none on the basket: nothing applied, nothing wrong', () => {
    for (const cart of [undefined, null, {}, { coupon: null, couponError: null }])
      expect(couponState(cart)).toEqual({
        coupon: null,
        applied: false,
        error: null,
        freeItem: null,
        discountPaise: 0,
      });
  });

  it('a working code is applied, with its discount', () => {
    const s = couponState({ coupon, couponError: null, couponDiscountPaise: '8940' });
    expect(s.applied).toBe(true);
    expect(s.error).toBeNull();
    expect(s.discountPaise).toBe(8940);
    expect(appliedCoupon({ coupon })).toBe(coupon);
  });

  it('a refused code is NOT applied, and carries the server’s reason', () => {
    const error = { code: 'MIN_ORDER_NOT_MET', message: 'Add ₹120 more to use this code.' };
    const cart = { coupon: { ...coupon, discountPaise: '0', error }, couponError: error };
    const s = couponState(cart);
    expect(s.applied).toBe(false);
    expect(s.error).toBe('Add ₹120 more to use this code.');
    expect(s.discountPaise).toBe(0);
    expect(appliedCoupon(cart)).toBeNull();
  });

  it('reads the reason from either place the server puts it', () => {
    const error = { code: 'COUPON_EXPIRED', message: 'That code has expired.' };
    expect(couponState({ coupon, couponError: error }).error).toBe('That code has expired.');
    expect(couponState({ coupon: { ...coupon, error } }).error).toBe('That code has expired.');
  });

  it('a refusal with no words is still a refusal', () => {
    const s = couponState({ coupon, couponError: { code: 'X' } });
    expect(s.applied).toBe(false);
    expect(s.error).toBe(''); // not null: the screen supplies its own sentence
  });

  it('a free-item code is applied, takes ₹0 off, and brings its gift', () => {
    const freeItem = { productId: 'p_mint', name: 'Mint', unit: 'BUNCH', quantity: '1.000' };
    const s = couponState({
      coupon: { code: 'FARM-FREEMINT', type: 'FREE_ITEM', label: 'Free mint', discountPaise: '0' },
      couponError: null,
      freeItem,
    });
    expect(s.applied).toBe(true);
    expect(s.discountPaise).toBe(0);
    expect(s.freeItem).toBe(freeItem);
  });

  it('shows no gift for a refused code, or one with no name to print', () => {
    const freeItem = { productId: 'p_mint', name: 'Mint' };
    expect(couponState({ coupon, couponError: { message: 'no' }, freeItem }).freeItem).toBeNull();
    expect(couponState({ coupon, freeItem: { productId: 'p_x' } }).freeItem).toBeNull();
    expect(couponState({ coupon: null, freeItem }).freeItem).toBeNull();
  });

  it('an older server (no couponError, no freeItem fields) reads as before', () => {
    const s = couponState({ coupon });
    expect(s.applied).toBe(true);
    expect(s.freeItem).toBeNull();
  });
});
