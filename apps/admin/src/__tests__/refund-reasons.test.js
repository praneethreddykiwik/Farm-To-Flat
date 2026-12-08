// @ts-nocheck — reads the source tree with node:fs; the panel's type check has no Node types.
/**
 * Build List rows 4 + 5 (9 Dec 2026), the panel half.
 *   - Every screen that returns money (cancel, approve a cancellation, close past-due orders, put
 *     a complaint right) asks for a reason from the list: the class, not one button.
 *   - The rule the reason box applies before it lets the button work.
 *   - "Bags 2 handed over · 1 collected back" never shows a missing number.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { bagLine, reasonProblem } from '../components/RefundReason.jsx';

const SRC = fileURLToPath(new URL('..', import.meta.url));
function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (name === '__tests__' || name === 'node_modules') return [];
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
const code = walk(SRC).filter((f) => /\.jsx?$/.test(f));

describe('a refund always asks why', () => {
  // The routes that move money back, as the panel calls them.
  const MONEY_BACK = [/cancel-decision/, /close-stale/, /\/issues\/\$\{/, /\{ status, \.\.\.\(why/];
  it('every screen calling a money-back route also asks for the reason', () => {
    const callers = code.filter((f) => {
      const s = readFileSync(f, 'utf8');
      return /api\.(post|patch)\(/.test(s) && MONEY_BACK.some((re) => re.test(s));
    });
    expect(callers.length).toBeGreaterThanOrEqual(4);
    for (const f of callers) {
      const s = readFileSync(f, 'utf8');
      expect(
        /askRefundReason|RefundReasonFields/.test(s),
        `${f} returns money without asking why`,
      ).toBe(true);
    }
  });
  it('a cancel from the order drawer sends the reason with the status', () => {
    const s = readFileSync(join(SRC, 'screens/Orders.jsx'), 'utf8');
    expect(s).toMatch(
      /api\.patch\(`\/admin\/orders\/\$\{id\}\/status`, \{ status, \.\.\.\(why \|\| \{\}\) \}\)/,
    );
  });
});

describe('the reason box', () => {
  const reasons = [
    { key: 'DAMAGED', label: 'Damaged / poor quality' },
    { key: 'OTHER', label: 'Other', noteRequired: true },
  ];
  it('needs a reason from the list, and a note where the list says so', () => {
    expect(reasonProblem({}, reasons)).toMatch(/Pick a reason/);
    expect(reasonProblem({ reason: 'NOPE' }, reasons)).toMatch(/from the list/);
    expect(reasonProblem({ reason: 'OTHER', note: ' ' }, reasons)).toMatch(/short note/);
    expect(reasonProblem({ reason: 'OTHER', note: 'Van broke down' }, reasons)).toBeNull();
    expect(reasonProblem({ reason: 'DAMAGED' }, reasons)).toBeNull();
  });
});

describe('bag line', () => {
  it('says only what was recorded', () => {
    expect(bagLine(null)).toBeNull();
    expect(bagLine({ packed: null, out: null, returned: null })).toBeNull();
    expect(bagLine({ packed: 2, out: null, returned: null })).toBe('2 packed');
    expect(bagLine({ packed: null, out: 2, returned: 0 })).toBe('2 handed over · 0 collected back');
  });
});
