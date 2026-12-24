/**
 * The subscription rules (R1–R8, R12), tested by class on pure functions — no clock, no store.
 */
import { describe, expect, it } from 'vitest';
import {
  addDays, daysBetween, computeSchedule, perBoxPaise, isLocked,
  canSkip, applySkip, cancelPlan, resumeSchedule, renewByDate,
} from '../src/lib/subscription-math.js';

const boxes = (today) =>
  computeSchedule(today).map((b) => ({ ...b, id: `box-${b.boxNumber}`, stage: 'Scheduled' }));

describe('dates', () => {
  it('adds days across a month boundary', () => {
    expect(addDays('2026-01-25', 7)).toBe('2026-02-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
  it('counts whole days between two ISO days', () => {
    expect(daysBetween('2026-01-01', '2026-01-11')).toBe(10);
    expect(daysBetween('2026-01-11', '2026-01-01')).toBe(-10);
  });
});

describe('computeSchedule (R1, R2)', () => {
  it('first box is start + 10 lead days, then every 7 days, four boxes', () => {
    const s = computeSchedule('2026-01-01');
    expect(s.map((b) => b.deliveryDate)).toEqual(['2026-01-11', '2026-01-18', '2026-01-25', '2026-02-01']);
    expect(s.map((b) => b.boxNumber)).toEqual([1, 2, 3, 4]);
  });
  it('honours overridden settings', () => {
    const s = computeSchedule('2026-01-01', { leadDays: 3, cadenceDays: 2, boxesTotal: 2 });
    expect(s.map((b) => b.deliveryDate)).toEqual(['2026-01-04', '2026-01-06']);
  });
});

describe('money (R7, R8, R13)', () => {
  it('one box is the month divided by four, rounded to paise', () => {
    expect(perBoxPaise(120000)).toBe(30000);
    expect(perBoxPaise(130000)).toBe(32500);
  });
});

describe('notice window (R4)', () => {
  it('a box within 10 days, or in the past, is locked; 10 days out is open', () => {
    expect(isLocked('2026-01-10', '2026-01-01')).toBe(true); // 9 days
    expect(isLocked('2026-01-11', '2026-01-01')).toBe(false); // exactly 10 days
    expect(isLocked('2025-12-30', '2026-01-01')).toBe(true); // past
  });
});

describe('skip (R5)', () => {
  it('allows a skip outside the window', () => {
    expect(canSkip(boxes('2026-01-01'), 2, '2026-01-01').ok).toBe(true);
  });
  it('refuses a box inside the notice window', () => {
    const b = boxes('2026-01-01');
    expect(canSkip(b, 1, '2026-01-05').code).toBe('INSIDE_NOTICE'); // box 1 is 6 days away
  });
  it('refuses once the monthly skip allowance is spent', () => {
    expect(canSkip(boxes('2026-01-01'), 2, '2026-01-01', { skipsUsed: 2 }).code).toBe('SKIP_LIMIT');
  });
  it('moves the skipped box to 7 days after the last box — not lost', () => {
    const before = boxes('2026-01-01'); // last box 2026-02-01
    const after = applySkip(before, 2);
    expect(after).toHaveLength(4);
    const moved = after.find((x) => x.boxNumber === 2);
    expect(moved.deliveryDate).toBe('2026-02-08'); // 2026-02-01 + 7
    expect(after.map((x) => x.deliveryDate)).toEqual([...after.map((x) => x.deliveryDate)].sort());
  });
});

describe('cancel (R8, R13)', () => {
  it('delivers boxes inside the window and refunds the rest at monthly ÷ 4', () => {
    const plan = cancelPlan(boxes('2026-01-01'), '2026-01-05', 120000); // box1 locked, 2–4 open
    expect(plan.deliver.map((b) => b.boxNumber)).toEqual([1]);
    expect(plan.refund.map((b) => b.boxNumber)).toEqual([2, 3, 4]);
    expect(plan.refundPaise).toBe(90000); // 3 × 30000
  });
  it('refunds nothing when every box is already inside the window', () => {
    const plan = cancelPlan(boxes('2026-01-01'), '2026-02-10', 120000);
    expect(plan.refundPaise).toBe(0);
  });
});

describe('resume (R6) and renewal (R12)', () => {
  it('resume puts the next box at resume + lead days, then weekly', () => {
    const s = resumeSchedule('2026-03-01', 2, 3);
    expect(s).toEqual([
      { boxNumber: 3, deliveryDate: '2026-03-11' },
      { boxNumber: 4, deliveryDate: '2026-03-18' },
    ]);
  });
  it('renew-by is the next first delivery minus the notice days', () => {
    expect(renewByDate('2026-02-01')).toBe('2026-01-29'); // (2026-02-08) − 10
  });
});
