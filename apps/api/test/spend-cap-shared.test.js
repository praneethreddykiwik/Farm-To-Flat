/**
 * Shared daily spend ceiling (slice 6 of the single-server → multi-server move).
 *
 * takeDaily now takes its unit from the shared DailySpend store so N instances share one ceiling.
 * The store seam (takeDailyShared) is mocked here to drive the granted / denied / no-database
 * branches; the in-memory fallback itself is exercised by ipv6-and-spend-caps.test.js.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { takeDailyShared } = vi.hoisted(() => ({ takeDailyShared: vi.fn() }));
vi.mock('../src/persistence.js', async (orig) => ({ ...(await orig()), takeDailyShared }));
const { reportError } = vi.hoisted(() => ({ reportError: vi.fn() }));
vi.mock('../src/lib/sentry.js', () => ({ reportError }));

const { takeDaily, __resetSpend } = await import('../src/lib/spend-cap.js');

describe('shared daily spend ceiling', () => {
  beforeEach(() => {
    takeDailyShared.mockReset();
    reportError.mockReset();
    __resetSpend();
    process.env.DAILY_AI_CALL_CAP = '100';
  });
  afterEach(() => delete process.env.DAILY_AI_CALL_CAP);

  it('grants when the shared store returns a count under the ceiling', async () => {
    takeDailyShared.mockResolvedValue(5);
    expect(await takeDaily('ai')).toBe(true);
    expect(takeDailyShared).toHaveBeenCalledWith('ai', expect.any(String), 100);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('refuses when the shared store reports the ceiling reached', async () => {
    takeDailyShared.mockResolvedValue('denied');
    expect(await takeDaily('ai')).toBe(false);
  });

  it('alerts once at 80% of the shared ceiling', async () => {
    takeDailyShared.mockResolvedValueOnce(80).mockResolvedValueOnce(81);
    expect(await takeDaily('ai')).toBe(true);
    expect(await takeDaily('ai')).toBe(true);
    expect(reportError).toHaveBeenCalledTimes(1); // once per day+kind, not per call past 80%
  });

  it('falls back to the in-memory counter when there is no database', async () => {
    takeDailyShared.mockResolvedValue(null);
    process.env.DAILY_AI_CALL_CAP = '2';
    expect(await takeDaily('ai')).toBe(true);
    expect(await takeDaily('ai')).toBe(true);
    expect(await takeDaily('ai')).toBe(false); // in-memory ceiling still enforced
  });
});
