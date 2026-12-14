// @ts-nocheck — reads the source tree with node:fs; the panel's type check has no Node types.
/**
 * Tracker 14 Dec, row 162: "Packing, then Confirm again → status reverts to Confirmed".
 * The drawer named every move button after the status it moves to, so the server's one-step-back
 * undo read as "Confirmed". These tests keep every button saying what it does.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { isStepBack, moveLabel, moveToast } from '../lib/order-moves.js';

describe('order move buttons say what they do', () => {
  it('a step back is called an undo, never the bare earlier status', () => {
    expect(isStepBack('PACKING', 'CONFIRMED')).toBe(true);
    expect(moveLabel('PACKING', 'CONFIRMED')).toBe('Undo: back to Confirmed');
    expect(moveLabel('OUT_FOR_DELIVERY', 'PACKING')).toBe('Undo: back to Packing');
    expect(moveToast('PACKING', 'CONFIRMED')).toBe('Moved back to Confirmed');
  });

  it('forward steps read as actions', () => {
    expect(isStepBack('CONFIRMED', 'PACKING')).toBe(false);
    expect(moveLabel('CONFIRMED', 'PACKING')).toBe('Start packing');
    expect(moveLabel('PACKING', 'OUT_FOR_DELIVERY')).toBe('Out for delivery');
    expect(moveLabel('PENDING_PAYMENT', 'CONFIRMED')).toBe('Confirm order');
    expect(moveLabel('CONFIRMED', 'CANCELLED')).toBe('Cancel order');
    expect(moveLabel('PENDING_PAYMENT', 'PAYMENT_FAILED')).toBe('Mark payment failed');
    expect(moveToast('CONFIRMED', 'CANCELLED')).toBe('Moved to Cancelled');
  });

  it('cancelling is never treated as a step back', () => {
    for (const from of ['PENDING_PAYMENT', 'CONFIRMED', 'PACKING', 'PAYMENT_FAILED'])
      expect(isStepBack(from, 'CANCELLED')).toBe(false);
  });

  it('the order drawer labels its move buttons through moveLabel', () => {
    const src = readFileSync(new URL('../screens/Orders.jsx', import.meta.url), 'utf8');
    const buttons = src.slice(src.indexOf('nexts.filter((s) => !isStepBack'));
    expect(buttons.slice(0, 1200)).toContain('moveLabel(o.status, s)');
    expect(src).not.toMatch(/onClick=\{\(\) => move\(s\)\}[\s\S]{0,200}\{titleCase\(s\)\}/);
  });
});
