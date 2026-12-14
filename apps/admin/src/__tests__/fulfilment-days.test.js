import { describe, expect, it } from 'vitest';
import { boardDays, cancelRequestsFor, defaultBoardDay } from '../screens/Fulfilment.jsx';

const TODAY = '2026-12-11';
const o = (deliveryDate, status) => ({ deliveryDate, status });

describe('Fulfilment board day picker (tracker 11 Dec)', () => {
  it('keeps days apart, drops old deliveries, keeps overdue work', () => {
    const days = boardDays(
      [
        o('2026-12-08', 'DELIVERED'),
        o('2026-12-09', 'CANCELLED'),
        o('2026-12-10', 'PACKING'),
        o(TODAY, 'DELIVERED'),
        o('2026-12-12', 'CONFIRMED'),
        o('2026-12-12', 'CONFIRMED'),
        o('2026-12-13', 'PENDING_PAYMENT'),
      ],
      TODAY,
    );
    expect(days).toEqual([
      { date: '2026-12-10', open: 1, all: 1 },
      { date: TODAY, open: 0, all: 1 },
      { date: '2026-12-12', open: 2, all: 2 },
    ]);
    // Opens on the soonest day with work left: the overdue one.
    expect(defaultBoardDay(days, TODAY)).toBe('2026-12-10');
  });
  it('opens on tomorrow when today is done and tomorrow has orders', () => {
    const days = boardDays([o(TODAY, 'DELIVERED'), o('2026-12-12', 'CONFIRMED')], TODAY);
    expect(defaultBoardDay(days, TODAY)).toBe('2026-12-12');
  });
  it('opens on today when there is nothing to do', () => {
    expect(defaultBoardDay(boardDays([], TODAY), TODAY)).toBe(TODAY);
  });
});

describe('Cancellation requests follow the chosen day (tracker 14 Dec, row 172)', () => {
  const req = (id, deliveryDate, status = 'CONFIRMED') => ({
    id,
    deliveryDate,
    status,
    cancelRequested: true,
  });
  const orders = [
    req('a', '2026-12-15'),
    req('b', '2026-12-16', 'PACKING'),
    req('c', '2026-12-16'),
    req('d', '2026-12-16', 'DELIVERED'), // settled: never shown
    { id: 'e', deliveryDate: '2026-12-16', status: 'CONFIRMED' }, // no request
  ];

  it('shows only the picked day and counts the rest', () => {
    const r = cancelRequestsFor(orders, '2026-12-16');
    expect(r.shown.map((o) => o.id)).toEqual(['b', 'c']);
    expect(r.elsewhere).toBe(1);
  });

  it('shows every open request on "All days"', () => {
    const r = cancelRequestsFor(orders, 'all');
    expect(r.shown.map((o) => o.id)).toEqual(['a', 'b', 'c']);
    expect(r.elsewhere).toBe(0);
  });

  it('a day with no requests shows none, and says how many wait elsewhere', () => {
    const r = cancelRequestsFor(orders, '2026-12-17');
    expect(r.shown).toEqual([]);
    expect(r.elsewhere).toBe(3);
  });
});
