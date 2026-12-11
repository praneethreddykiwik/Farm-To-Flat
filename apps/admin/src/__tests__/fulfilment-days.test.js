import { describe, expect, it } from 'vitest';
import { boardDays, defaultBoardDay } from '../screens/Fulfilment.jsx';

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
