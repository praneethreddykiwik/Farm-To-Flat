import { describe, expect, it } from 'vitest';
import { dayLabel, deliveryDays, matchesSearch } from '../lib/deliveryBoard';

const TODAY = '2026-12-11';
const o = (orderNumber, deliveryDate, status, extra = {}) => ({
  orderNumber,
  deliveryDate,
  status,
  customerName: 'Asha Rao',
  mobile: '9876543210',
  address: { block: 'B', flat: '402' },
  ...extra,
});

describe('delivery round: days (tracker 11 Dec, fulfilment review)', () => {
  const orders = [
    o('F2F-1', '2026-12-08', 'DELIVERED'), // history: left off
    o('F2F-2', '2026-12-10', 'CONFIRMED'), // overdue: kept
    o('F2F-3', TODAY, 'DELIVERED'),
    o('F2F-4', '2026-12-12', 'CONFIRMED'),
    o('F2F-5', '2026-12-12', 'PACKING'),
  ];
  it('lists overdue, today and later days, never old deliveries', () => {
    expect(deliveryDays(orders, TODAY)).toEqual([
      { date: '2026-12-10', open: 1 },
      { date: TODAY, open: 0 },
      { date: '2026-12-12', open: 2 },
    ]);
  });
  it('always offers today, even with nothing on it', () => {
    expect(deliveryDays([], TODAY)).toEqual([{ date: TODAY, open: 0 }]);
  });
  it('labels days plainly', () => {
    expect(dayLabel(TODAY, TODAY)).toBe('Today');
    expect(dayLabel('2026-12-12', TODAY)).toBe('Tomorrow');
    expect(dayLabel('2026-12-10', TODAY)).toBe('Thu 10 Dec · overdue');
    expect(dayLabel('2026-12-14', TODAY)).toBe('Mon 14 Dec');
    // Month and year boundaries.
    expect(dayLabel('2027-01-01', '2026-12-31')).toBe('Tomorrow');
  });
});

describe('delivery round: search (tracker row 152)', () => {
  const x = o('F2F-4372', TODAY, 'CONFIRMED');
  it.each([
    ['F2F-4372', true],
    ['f2f-4372', true],
    ['4372', true],
    ['  4372 ', true],
    ['asha', true],
    ['402', true],
    ['B 402', true],
    ['B-402', true],
    ['98765', true],
    ['', true],
    ['4373', false],
    ['ravi', false],
  ])('%s → %s', (q, hit) => expect(matchesSearch(x, q)).toBe(hit));
  it('copes with an order missing its address', () => {
    expect(matchesSearch({ orderNumber: 'F2F-9' }, '9')).toBe(true);
    expect(matchesSearch({ orderNumber: 'F2F-9' }, 'flat')).toBe(false);
  });
});
