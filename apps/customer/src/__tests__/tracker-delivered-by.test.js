/**
 * The tracker's Delivered step promises the order's own window end, never a fixed hour.
 * A fixed "By 11 AM" sat under "6:00 am – 12:00 pm" on the same screen for every community
 * still running the default window.
 */
import { describe, expect, it } from 'vitest';
import { windowEnd, windowHours } from '../lib/dates.js';
import { t } from '../lib/i18n.js';

describe('windowEnd', () => {
  it('takes the last time of the window, whatever its end', () => {
    expect(windowEnd('6:00 am – 12:00 pm')).toBe('12:00 pm');
    expect(windowEnd('6:00 am – 11:00 am')).toBe('11:00 am');
    expect(windowEnd('7 am - 11 am')).toBe('11 am');
  });

  it('reads the hours the order screen builds, in every language', () => {
    const w = { hours: '6:00 am – 12:00 pm', start: '06:00', end: '12:00' };
    for (const lang of ['en', 'hi', 'te']) {
      const hours = windowHours('MORNING', w, lang);
      const end = windowEnd(hours);
      expect(end).not.toBe('');
      expect(hours.endsWith(end)).toBe(true);
      expect(end).toContain('12');
    }
  });

  it('gives nothing when the hours are unknown, so the general hint stays', () => {
    expect(windowEnd('')).toBe('');
    expect(windowEnd(undefined)).toBe('');
    expect(windowEnd('Morning')).toBe('');
  });
});

describe('Delivered-by text', () => {
  it('exists in every language and carries the time', () => {
    for (const lang of ['en', 'hi', 'te']) {
      const s = t('trkDeliveredBy', lang, { time: '12:00 pm' });
      expect(s).toContain('12:00 pm');
      expect(s).not.toContain('{time}');
      expect(s).not.toContain('11');
    }
  });
});

describe('cut-off in the tracker', () => {
  it('shows the order’s own cut-off in every language', async () => {
    const { clockIn } = await import('../lib/dates.js');
    for (const clock of ['9 PM', '3:45 AM']) {
      for (const lang of ['en', 'hi', 'te']) {
        const at = clockIn(clock, lang);
        expect(at).toContain(clock.split(' ')[0]);
        for (const key of ['trkLockedAt', 'trkPlacedHintAt']) {
          const s = t(key, lang, { time: at });
          expect(s).toContain(at);
          expect(s).not.toContain('{time}');
        }
      }
    }
  });

  it('gives nothing without a cut-off, so the general text stays', async () => {
    const { clockIn } = await import('../lib/dates.js');
    expect(clockIn(null, 'en')).toBe('');
    expect(clockIn('', 'te')).toBe('');
  });
});
