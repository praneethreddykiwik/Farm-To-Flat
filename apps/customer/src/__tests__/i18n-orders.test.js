/**
 * The orders, order page, wallet and live-card words (3 Dec 2026).
 *
 * What this protects: English on these screens must read exactly as it did before they were
 * translated, every line must exist in all three languages, and a placeholder such as {amount}
 * must survive translation — a dropped one would print a sentence with the money missing.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { ORDER_STRINGS } from '../lib/i18n-orders.js';
import { t } from '../lib/i18n.js';
import { LIVE_HEADLINE, STEP_KEYS, STEP_LABELS, orderListRows } from '../lib/liveOrder.js';
import { arrivalPhrase, arrivalWords, todayISO } from '../lib/dates.js';

const keys = Object.keys(ORDER_STRINGS.en);
const holes = (s) => (s.match(/\{\w+\}/g) || []).sort().join();

describe('orders, wallet and live card in three languages', () => {
  it('has every line in Hindi and Telugu, in its own script', () => {
    for (const k of keys) {
      expect(ORDER_STRINGS.hi[k], `hi ${k}`).toBeTruthy();
      expect(ORDER_STRINGS.te[k], `te ${k}`).toBeTruthy();
      expect(/[ऀ-ॿ]/.test(ORDER_STRINGS.hi[k]), `hi ${k}`).toBe(true);
      expect(/[ఀ-౿]/.test(ORDER_STRINGS.te[k]), `te ${k}`).toBe(true);
    }
    expect(Object.keys(ORDER_STRINGS.hi).sort()).toEqual([...keys].sort());
    expect(Object.keys(ORDER_STRINGS.te).sort()).toEqual([...keys].sort());
  });

  it('keeps every {placeholder} in each translation', () => {
    for (const k of keys) {
      expect(holes(ORDER_STRINGS.hi[k]), `hi ${k}`).toBe(holes(ORDER_STRINGS.en[k]));
      expect(holes(ORDER_STRINGS.te[k]), `te ${k}`).toBe(holes(ORDER_STRINGS.en[k]));
    }
  });

  it('does not reuse a key the main table already has', () => {
    const main = readFileSync(new URL('../lib/i18n.js', import.meta.url), 'utf8');
    for (const k of keys) expect(new RegExp(`^\\s+${k}:`, 'm').test(main), k).toBe(false);
  });

  it('reads through t() like any other line, with amounts filled in', () => {
    expect(t('ordTitle', 'en')).toBe('Your orders');
    expect(t('walAdd', 'en', { amount: '₹500' })).toBe('Add ₹500');
    expect(t('walAdd', 'hi', { amount: '₹500' })).toContain('₹500');
    expect(t('walAdd', 'te', { amount: '₹500' })).toContain('₹500');
  });

  it('leaves the English a customer already sees unchanged', () => {
    for (const [status, [head, body]] of Object.entries(LIVE_HEADLINE)) {
      expect(t(`liveHead_${status}`, 'en')).toBe(head);
      expect(t(`liveBody_${status}`, 'en')).toBe(body);
    }
    STEP_KEYS.forEach((k, i) => expect(t(k, 'en')).toBe(STEP_LABELS[i]));
    const rows = orderListRows([
      { id: 'a', status: 'PACKING' },
      { id: 'b', status: 'DELIVERED' },
    ]).filter((r) => r.kind === 'label');
    for (const r of rows) expect(t(r.textKey, 'en')).toBe(r.text);
    expect(t('ordItemOne', 'en', { n: 1 })).toBe('1 item');
    expect(t('ordItemMany', 'en', { n: 3 })).toBe('3 items');
  });

  it('says when an order arrives: English as before, other languages day first', () => {
    const today = todayISO();
    expect(arrivalWords(today, 'Morning', 'en')).toBe(arrivalPhrase(today, 'Morning'));
    expect(arrivalWords(today, 'Morning')).toBe(arrivalPhrase(today, 'Morning'));
    expect(arrivalWords(today, 'सुबह', 'hi')).toBe('आज सुबह');
    expect(arrivalWords(today, 'ఉదయం', 'te')).toBe('ఈరోజు ఉదయం');
  });
});
