/**
 * The database branch of nextOrderNumber(): when a database is configured it draws the order number
 * from the order_number_seq Postgres sequence via nextval(), which is atomic — so two API instances
 * can never draw the same number. These tests force persistEnabled on and stub the sequence query, so
 * the real DB is never touched. The in-process fallback is covered in order-number-sequence.test.js.
 */
import { vi, describe, it, expect, beforeEach } from 'vitest';

// Flip persistEnabled on while keeping the rest of persistence.js real; the module's only import-time
// side effect is NODE_ENV-gated (not persistEnabled-gated), so this stays inert in the test run.
vi.mock('../src/persistence.js', async (orig) => ({
  ...(await orig()),
  persistEnabled: true,
}));
// Replace the Prisma client with a stub whose $queryRaw we drive per-test.
vi.mock('../src/db.js', () => ({ prisma: { $queryRaw: vi.fn() } }));

const { nextOrderNumber } = await import('../src/store.js');
const { prisma } = await import('../src/db.js');

describe('order numbers — Postgres sequence branch', () => {
  beforeEach(() => vi.mocked(prisma.$queryRaw).mockReset());

  it('draws from nextval(order_number_seq) and formats F2F-<n>', async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ n: 90001n }]);
    expect(await nextOrderNumber()).toBe('F2F-90001');
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('two draws are distinct — collision-proof across instances', async () => {
    vi.mocked(prisma.$queryRaw)
      .mockResolvedValueOnce([{ n: 90002n }])
      .mockResolvedValueOnce([{ n: 90003n }]);
    const a = await nextOrderNumber();
    const b = await nextOrderNumber();
    expect(a).toBe('F2F-90002');
    expect(b).toBe('F2F-90003');
    expect(a).not.toBe(b);
  });

  it('falls back to a valid in-process number if the sequence query fails', async () => {
    vi.mocked(prisma.$queryRaw).mockRejectedValueOnce(new Error('sequence missing'));
    expect(await nextOrderNumber()).toMatch(/^F2F-\d+$/);
  });
});
