/**
 * Rapture7 Build List rows 4 + 5 (9 Dec 2026), the app half: the "Our bags with you" card's rule,
 * its words in all three languages, the mock's /me/bags, and the staff sheet that asks how and why
 * a complaint was put right.
 */
import { describe, expect, it } from 'vitest';
import { handle } from '../api/mock/server';
import { shouldShowBags } from '../lib/bags';
import { sheetProblem } from '../lib/refundReason';
import { t } from '../lib/i18n';

describe('Our bags with you', () => {
  it('shows only when bags are counted, there is at least one, and it was not closed at this count', () => {
    expect(shouldShowBags({ enabled: true, withYou: 2 }, undefined)).toBe(true);
    expect(shouldShowBags({ enabled: true, withYou: 0 }, undefined)).toBe(false);
    expect(shouldShowBags({ enabled: false, withYou: 3 }, undefined)).toBe(false);
    expect(shouldShowBags(undefined, undefined)).toBe(false);
    expect(shouldShowBags({ enabled: true, withYou: 2 }, 2)).toBe(false);
    // A new delivery (or a return) changes the count, and the card comes back.
    expect(shouldShowBags({ enabled: true, withYou: 3 }, 2)).toBe(true);
  });

  it('says it in English, Hindi and Telugu, with the number filled in', () => {
    for (const lang of ['en', 'hi', 'te']) {
      const title = t('bagsWithYouTitle', lang, { n: 2 });
      expect(title).toContain('2');
      expect(title).not.toMatch(/\{n\}|undefined|NaN/);
      expect(t('bagsWithYouBody', lang)).not.toBe('bagsWithYouBody');
      expect(t('bagsWithYouClose', lang)).not.toBe('bagsWithYouClose');
    }
    expect(t('bagsWithYouTitle', 'hi', { n: 1 })).not.toBe(t('bagsWithYouTitle', 'en', { n: 1 }));
    expect(t('bagsWithYouTitle', 'te', { n: 1 })).not.toBe(t('bagsWithYouTitle', 'en', { n: 1 }));
  });

  it('the mock answers /me/bags the way the API does', async () => {
    await handle('POST', '/auth/otp/request', { mobile: '9848000077' });
    const v = await handle('POST', '/auth/otp/verify', { mobile: '9848000077', otp: '123456' });
    expect(v.status).toBe(200);
    const r = await handle('GET', '/me/bags', undefined, { Authorization: 'Bearer test' });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ enabled: true, withYou: 0 });
  });
});

describe('staff: how was it put right, and why', () => {
  const reasons = [
    { key: 'ITEM_MISSING', label: 'Item missing' },
    { key: 'OTHER', label: 'Other', noteRequired: true },
  ];
  it('keeps Save off until the answer is complete', () => {
    expect(sheetProblem({ outcome: 'REFUND' }, reasons)).toMatch(/reason/);
    expect(sheetProblem({ outcome: 'REFUND', reason: 'OTHER', note: '' }, reasons)).toMatch(/note/);
    expect(sheetProblem({ outcome: 'REPLACEMENT', reason: 'ITEM_MISSING' }, reasons)).toMatch(
      /items/,
    );
    expect(
      sheetProblem({ outcome: 'REPLACEMENT', reason: 'ITEM_MISSING', items: 'Coriander' }, reasons),
    ).toBeNull();
    expect(sheetProblem({ outcome: 'NONE' }, reasons)).toBeNull();
  });
});
