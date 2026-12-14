/** Tracker 15 Dec 2026, rows 167 and 169: one outcome for one action, decided by the gateway. */
import { describe, expect, it, vi } from 'vitest';
import { outcomeAfterSheetError } from '../lib/paymentRelease';

describe('after the payment sheet closes with an error', () => {
  it('a cancel or a decline is taken at its word, without asking the server', async () => {
    const release = vi.fn();
    expect(await outcomeAfterSheetError('cancelled', release, 'p1')).toBe('cancelled');
    expect(await outcomeAfterSheetError('failed', release, 'p1')).toBe('declined');
    expect(release).not.toHaveBeenCalled();
  });

  it('an unreadable error asks the server, and a release is treated as a cancel', async () => {
    const release = vi.fn(async () => ({ released: true }));
    expect(await outcomeAfterSheetError('unknown', release, 'p1')).toBe('cancelled');
    expect(release).toHaveBeenCalledWith('p1');
  });

  it('keeps checking when the gateway shows an attempt, or the server cannot be reached', async () => {
    expect(await outcomeAfterSheetError('unknown', async () => ({ released: false }), 'p')).toBe(
      'checking',
    );
    expect(
      await outcomeAfterSheetError(
        'unknown',
        async () => {
          throw new Error('offline');
        },
        'p',
      ),
    ).toBe('checking');
  });
});
