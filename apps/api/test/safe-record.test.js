/**
 * Prototype-pollution hardening (31 Dec 2026, CWE-1321).
 *
 * safeRecord() is the free-form object schema used for the AI diet profile (routes/ai.js,
 * routes/meals.js). A crafted key that could reach Object.prototype in a later merge/write —
 * __proto__, constructor, prototype — must be rejected at the edge; ordinary keys pass through.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { safeRecord } from '../src/lib/validators.js';

describe('safeRecord', () => {
  const schema = safeRecord(z.any());

  it('accepts an ordinary free-form object', () => {
    const r = schema.safeParse({ diet: 'veg', allergies: ['peanut'], kcal: 1800 });
    expect(r.success).toBe(true);
  });

  it('rejects a reserved key', () => {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      // JSON.parse keeps __proto__ as an own enumerable key (unlike an object literal), which is
      // exactly how it would arrive from a request body.
      const obj = JSON.parse(`{"${key}": {"polluted": true}}`);
      expect(schema.safeParse(obj).success, key).toBe(false);
    }
  });

  it('rejects a reserved key mixed in with valid ones', () => {
    const obj = JSON.parse('{"diet":"veg","__proto__":{"isAdmin":true}}');
    expect(schema.safeParse(obj).success).toBe(false);
  });

  it('does not pollute Object.prototype when a reserved key is seen', () => {
    schema.safeParse(JSON.parse('{"__proto__":{"polluted":true}}'));
    expect({}.polluted).toBeUndefined();
  });
});
