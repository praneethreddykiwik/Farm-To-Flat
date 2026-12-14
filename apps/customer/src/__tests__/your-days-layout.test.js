/**
 * Tracker 14 Dec, row 168: the "Which mornings do you want your vegetables?" card on the order
 * page. Seven chips with full day names wrapped 3 + 4 with ragged widths. The chips are now one
 * even row of short names, in every language.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { weekdayShort } from '../lib/dates';
import { t } from '../lib/i18n';

const src = readFileSync(new URL('../components/YourDays.js', import.meta.url), 'utf8');

describe('day chips on the Which mornings card', () => {
  it('has a short name for every day in every language', () => {
    for (const lang of ['en', 'hi', 'te']) {
      for (let d = 0; d < 7; d++) {
        const s = weekdayShort(d, lang);
        expect(s, `${lang} ${d}`).toBeTruthy();
        // Short enough for one seventh of a phone's width.
        expect(s.length, `${lang} ${d}`).toBeLessThanOrEqual(5);
        // And not the full name, which is what wrapped.
        expect(s).not.toBe(t(`wd${d}`, lang));
      }
    }
    expect(weekdayShort(1, 'en')).toBe('Mon');
  });

  it('lays the chips out as one row of equal columns, never wrapping', () => {
    expect(src).not.toMatch(/flexWrap:\s*'wrap'/);
    expect(src).toMatch(/flex:\s*1,\s*\n\s*minWidth:\s*0/);
    expect(src).toContain('weekdayShort(d, lang)');
    // The screen reader still hears the full day name.
    expect(src).toContain('accessibilityLabel={t(`wd${d}`, lang)}');
  });
});
