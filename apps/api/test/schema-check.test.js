import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Isolate the guardrail from a real database: a configured DB (persistEnabled true) and a stubbed
// raw-query. Each test drives $queryRaw's return to exercise the present/missing/error paths.
vi.mock('../src/persistence.js', () => ({ persistEnabled: true }));
vi.mock('../src/db.js', () => ({ prisma: { $queryRaw: vi.fn() } }));

import { prisma } from '../src/db.js';
import {
  EXPECTED_TABLES,
  checkMissingTables,
  lastSchemaCheck,
} from '../src/lib/schema-check.js';

const rowsFor = (names) => names.map((table_name) => ({ table_name }));

describe('schema-check guardrail', () => {
  beforeEach(() => {
    prisma.$queryRaw.mockReset();
  });

  it('EXPECTED_TABLES matches the Prisma models exactly (no drift)', () => {
    const schema = readFileSync(new URL('../prisma/schema.prisma', import.meta.url), 'utf8');
    const models = [...schema.matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1]).sort();
    expect([...EXPECTED_TABLES].sort()).toEqual(models);
    // Exactly the set in verify-tables.sql / the readiness check.
    expect(EXPECTED_TABLES).toHaveLength(25);
  });

  it('reports no missing when every expected table is present', async () => {
    // A couple of extra app tables present alongside the expected ones must not matter.
    prisma.$queryRaw.mockResolvedValueOnce(rowsFor([...EXPECTED_TABLES, '_prisma_migrations']));
    const r = await checkMissingTables();
    expect(r.checked).toBe(true);
    expect(r.missing).toEqual([]);
  });

  it('lists exactly the expected tables that are absent, in canonical order', async () => {
    const present = EXPECTED_TABLES.filter((t) => t !== 'Subscription' && t !== 'OpsRecord');
    prisma.$queryRaw.mockResolvedValueOnce(rowsFor(present));
    const r = await checkMissingTables();
    expect(r.checked).toBe(true);
    expect(r.missing).toEqual(['OpsRecord', 'Subscription']);
    // The cache reflects the latest check, so /health can answer from memory.
    expect(lastSchemaCheck()).toEqual(r);
  });

  it('reports checked:false (never throws) when the catalogue read fails', async () => {
    prisma.$queryRaw.mockRejectedValueOnce(new Error('connection refused'));
    const r = await checkMissingTables();
    expect(r).toMatchObject({ checked: false, missing: [] });
  });
});
