/**
 * Rapture7 Build List rows 4 + 5, the app half. Since 11 Dec 2026 (owner) customers see nothing
 * about reusable bags: bags are counted by staff only. Also the staff sheet that asks how and why
 * a complaint was put right.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { handle } from '../api/mock/server';
import { sheetProblem } from '../lib/refundReason';
import { t } from '../lib/i18n';

describe('customers never see reusable-bag counts (tracker 10 Dec)', () => {
  it('has no "bags with you" words in any language', () => {
    for (const lang of ['en', 'hi', 'te']) {
      for (const key of ['bagsWithYouTitle', 'bagsWithYouBody', 'bagsWithYouClose']) {
        expect(t(key, lang)).toBe(key);
      }
    }
  });

  it('no customer screen asks for bags back or shows a bag count', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const files = [];
    const walk = (dir) => {
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, f.name);
        if (f.isDirectory()) {
          if (!['__tests__', 'staff', 'mock', 'node_modules'].includes(f.name)) walk(full);
        } else if (
          /\.js$/.test(f.name) &&
          !/^Staff/.test(f.name) &&
          f.name !== 'adminApi.js' &&
          // words for the staff screens only, which are exempt above
          f.name !== 'i18n-staff.js'
        ) {
          files.push(full);
        }
      }
    };
    walk(path.join(root, 'app'));
    walk(path.join(root, 'src'));
    const hits = files.filter((f) =>
      /BagsWithYou|getMyBags|\/me\/bags|bagsOut|bagsReturned|bags? (with you\b|back)|hand (them|it) back|return (the |your |our )?bags?/i.test(
        fs.readFileSync(f, 'utf8'),
      ),
    );
    expect(hits.map((f) => path.relative(root, f))).toEqual([]);
  });

  it('the mock has no /me/bags, like the API', async () => {
    await handle('POST', '/auth/otp/request', { mobile: '9848000077' });
    const v = await handle('POST', '/auth/otp/verify', { mobile: '9848000077', otp: '123456' });
    expect(v.status).toBe(200);
    const r = await handle('GET', '/me/bags', undefined, { Authorization: 'Bearer test' });
    expect(r.status).toBe(404);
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
