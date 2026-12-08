/**
 * Meal planner "Just me" / "My family" (Rapture7 row 8): portion scaling, rounding to sale units,
 * the per-order limit, and the missing-items calculation against the basket.
 */
import { describe, expect, it } from 'vitest';
import {
  cleanPlannerHousehold,
  missingItems,
  planHousehold,
  planShoppingLines,
  portionFactor,
  roundUpToStep,
} from '../lib/familyPlan';

// Real nutrition rows (src/lib/nutrition.js): tomato 95% edible, sold by the kg; palak 250 g a
// bunch, 80% edible; eggs 600 g a dozen.
const P = {
  p_tomato: { id: 'p_tomato', unit: 'KG', increment: '0.25', pricePaise: '4000' },
  p_palak: { id: 'p_palak', unit: 'BUNCH', increment: '1', pricePaise: '2500' },
  p_eggs: { id: 'p_eggs', unit: 'DOZEN', increment: '1', pricePaise: '9000' },
};
const shopping = [
  { productId: 'p_tomato', grams: 300 },
  { productId: 'p_palak', grams: 200 },
];
const byId = (lines) => Object.fromEntries(lines.map((l) => [l.p.id, l]));

describe('portion factor', () => {
  it('just me is 1; a child is 0.6 of an adult unless the server says otherwise', () => {
    expect(portionFactor({ mode: 'personal', adults: 4, children: 2 })).toBe(1);
    expect(portionFactor({ mode: 'family', adults: 2, children: 2 })).toBe(3.2);
    expect(portionFactor({ mode: 'family', adults: 4, children: 0 })).toBe(4);
    expect(portionFactor({ mode: 'family', adults: 2, children: 2 }, 0.5)).toBe(3);
    expect(portionFactor({ mode: 'family', adults: 2, children: 2, childPortion: 0.75 })).toBe(3.5);
  });

  it('cleans counts: whole, at least one adult, at most twelve; unknown is just me', () => {
    expect(cleanPlannerHousehold(undefined)).toEqual({ mode: 'personal' });
    expect(cleanPlannerHousehold({ mode: 'family', adults: 0, children: 40 })).toEqual({
      mode: 'family',
      adults: 1,
      children: 12,
    });
    expect(planHousehold({ mode: 'family', adults: 2, children: 1 })).toEqual({
      mode: 'family',
      adults: 2,
      children: 1,
      childPortion: 0.6,
      portionFactor: 2.6,
    });
  });
});

describe('rounding to sale units', () => {
  it('rounds up to the next step, and a hair under a step is that step', () => {
    expect(roundUpToStep(0.3, P.p_tomato)).toBe(0.5);
    expect(roundUpToStep(0.25000001, P.p_tomato)).toBe(0.25);
    expect(roundUpToStep(2.2, P.p_palak)).toBe(3);
    expect(roundUpToStep(0, P.p_palak)).toBe(0);
  });

  it('just me: the plan’s own grams, rounded up to what can be bought', () => {
    const l = byId(planShoppingLines(shopping, P));
    // 300 g edible ÷ 0.95 = 316 g as sold → 0.5 kg
    expect(l.p_tomato).toMatchObject({ grams: 300, familyGrams: 300, qty: 0.5 });
    // 200 g ÷ 0.8 = 250 g = one bunch
    expect(l.p_palak).toMatchObject({ familyGrams: 200, qty: 1 });
  });

  it('a family of 2 adults + 2 children buys for 3.2 portions', () => {
    const l = byId(planShoppingLines(shopping, P, { portionFactor: 3.2 }));
    // 960 g edible → 1,011 g as sold → 1.25 kg
    expect(l.p_tomato).toMatchObject({ familyGrams: 960, qty: 1.25, paise: 5000 });
    // 640 g edible → 800 g as sold → 3.2 bunches → 4
    expect(l.p_palak).toMatchObject({ familyGrams: 640, qty: 4 });
  });

  it('never asks for more than one order may hold', () => {
    const capped = { ...P, p_tomato: { ...P.p_tomato, dailyCap: '1' } };
    const l = byId(planShoppingLines(shopping, capped, { portionFactor: 3.2 }));
    expect(l.p_tomato).toMatchObject({ qty: 1, capped: true, addTo: 1 });
  });

  it('drops products the catalog no longer has, and survives empty input', () => {
    expect(planShoppingLines([{ productId: 'p_gone', grams: 100 }], P)).toEqual([]);
    expect(planShoppingLines(undefined, P)).toEqual([]);
    expect(missingItems(undefined)).toEqual([]);
  });
});

describe('missing items', () => {
  it('is what the plan needs minus what the basket holds, rounded up to sale units', () => {
    const lines = planShoppingLines(shopping, P, {
      portionFactor: 3.2,
      cartItems: [
        { productId: 'p_tomato', quantity: '0.500' },
        { productId: 'p_palak', quantity: '4.000' },
        { productId: 'p_eggs', quantity: '1.000' },
      ],
    });
    const miss = missingItems(lines);
    expect(miss.map((l) => l.p.id)).toEqual(['p_tomato']);
    expect(miss[0]).toMatchObject({ have: 0.5, missingQty: 0.75, addTo: 1.25 });
  });

  it('an empty basket misses everything; a fuller one misses nothing', () => {
    const empty = missingItems(planShoppingLines(shopping, P, { portionFactor: 3.2 }));
    // Dearest first, as the list is shown: palak ₹100, tomato ₹50.
    expect(empty.map((l) => [l.p.id, l.missingQty, l.addTo])).toEqual([
      ['p_palak', 4, 4],
      ['p_tomato', 1.25, 1.25],
    ]);
    const full = planShoppingLines(shopping, P, {
      portionFactor: 3.2,
      cartItems: [
        { productId: 'p_tomato', quantity: '3' },
        { productId: 'p_palak', quantity: '6' },
      ],
    });
    expect(missingItems(full)).toEqual([]);
    // More in the basket than the plan needs is never taken away.
    expect(full.every((l) => l.addTo >= l.have)).toBe(true);
  });

  it('no line ever shows NaN, whatever the basket says', () => {
    const lines = planShoppingLines(shopping, P, {
      portionFactor: 2,
      cartItems: [{ productId: 'p_tomato', quantity: 'abc' }],
    });
    for (const l of lines)
      for (const k of ['grams', 'familyGrams', 'qty', 'have', 'missingQty', 'addTo', 'paise'])
        expect(Number.isFinite(l[k])).toBe(true);
  });
});
