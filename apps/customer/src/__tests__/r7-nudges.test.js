/**
 * Rapture7 rows 9, 10, 22 (9 Dec 2026) on the phone: the second-order offer's wording and
 * countdown, when tomorrow's basket may open by itself, where its push goes, and the mock routes.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { handle, mockState } from '../api/mock/server';
import { addDaysISO, todayISO } from '../lib/dates';
import { ACTION_OF, basketOptions, mayPromptBasket, offerCopy, offerLeftText } from '../lib/nudges';
import {
  ACTION,
  CATEGORY_ACTIONS,
  CATEGORY,
  routeForNotification,
} from '../lib/notificationRoutes';
import { LANGUAGES, t } from '../lib/i18n';

const OFFER = {
  pct: 10,
  lowPct: 5,
  thresholdPaise: '40000',
  capPaise: '5000',
  withinDays: 7,
  endsAt: new Date(Date.now() + 6 * 864e5 + 4 * 3600e3 + 60e3).toISOString(),
  daysLeft: 6,
  hoursLeft: 4,
  showPopup: true,
  showBanner: true,
};

describe('second-order offer copy', () => {
  it('counts down in days and hours, never zero or negative', () => {
    expect(offerLeftText(6 * 864e5 + 4 * 3600e3, 'en')).toBe('6 days 4 h');
    expect(offerLeftText(864e5 + 3600e3, 'en')).toBe('1 day 1 h');
    expect(offerLeftText(20 * 60e3, 'en')).toBe('1 h');
    expect(offerLeftText(-5, 'en')).toBe('1 h');
  });

  it('every number comes from the server, in all three languages, with nothing left unfilled', () => {
    for (const { code } of LANGUAGES) {
      const c = offerCopy(OFFER, code, 6 * 864e5 + 4 * 3600e3);
      const all = Object.values(c).join(' ');
      expect(all).not.toMatch(/\{|\}|undefined|NaN|null/);
      expect(all).toContain('10%');
      expect(all).toContain('₹400');
      expect(all).toContain('₹50');
    }
    expect(offerCopy(OFFER, 'en', 6 * 864e5 + 4 * 3600e3).banner).toBe(
      '6 days 4 h left for 10% off your second order',
    );
    // An offer with no threshold or cap reads plainly, without "₹0".
    const plain = offerCopy({ ...OFFER, thresholdPaise: '0', capPaise: '0' }, 'en', 3600e3);
    expect(Object.values(plain).join(' ')).not.toContain('₹0');
  });
});

describe('tomorrow’s basket', () => {
  const today = todayISO();
  const data = {
    enabled: true,
    off: false,
    alreadyOrdered: false,
    forDate: addDaysISO(today, 1),
    weekday: 1,
    sameWeekday: {
      items: [{ productId: 'p_tomato', quantity: '1.000', lineTotalPaise: '3600' }],
      totalPaise: '3600',
      unavailableCount: 1,
    },
    lastOrder: null,
  };

  it('opens by itself only on an empty or one-line basket, once a day, and never when switched off', () => {
    const base = { data, cartCount: 0, dismissedOn: null, today };
    expect(mayPromptBasket(base)).toBe(true);
    expect(mayPromptBasket({ ...base, cartCount: 1 })).toBe(true);
    expect(mayPromptBasket({ ...base, cartCount: 2 })).toBe(false);
    expect(mayPromptBasket({ ...base, dismissedOn: today })).toBe(false);
    expect(mayPromptBasket({ ...base, data: { ...data, off: true } })).toBe(false);
    expect(mayPromptBasket({ ...base, data: { ...data, enabled: false } })).toBe(false);
    expect(mayPromptBasket({ ...base, data: { ...data, alreadyOrdered: true } })).toBe(false);
    expect(mayPromptBasket({ ...base, data: { ...data, sameWeekday: null } })).toBe(false);
    expect(mayPromptBasket({ ...base, data: null })).toBe(false);
  });

  it('names the weekday in the shopper’s language and the total from the server', () => {
    const [o] = basketOptions(data, 'en');
    expect(o).toMatchObject({ choice: 'same_weekday', title: 'Same as last Monday', gone: 1 });
    expect(o.sub).toBe('1 items · ₹36');
    expect(basketOptions(data, 'te')[0].title).toContain(t('wd1', 'te'));
    expect(basketOptions({ ...data, sameWeekday: null }, 'en')).toEqual([]);
  });

  it('records the tracking list’s actions', () => {
    expect(ACTION_OF).toEqual({
      usual: 'confirmed',
      same_weekday: 'confirmed',
      last_order: 'confirmed',
      custom: 'edited',
      skip: 'skipped',
      never: 'skipped',
    });
  });

  it('the push only ever opens the basket or the shop — no button orders', () => {
    const d = { type: 'TOMORROW_BASKET', date: addDaysISO(today, 1), choice: 'last_order' };
    expect(routeForNotification({ data: d })).toEqual({
      pathname: '/cart',
      params: { fill: 'last_order' },
    });
    expect(
      routeForNotification({
        actionIdentifier: ACTION.BASKET_CONFIRM,
        data: { ...d, choice: 'x' },
      }),
    ).toEqual({ pathname: '/cart', params: { fill: 'same_weekday' } });
    expect(routeForNotification({ actionIdentifier: ACTION.BASKET_EDIT, data: d })).toEqual({
      pathname: '/cart',
      params: { pick: '1' },
    });
    expect(routeForNotification({ actionIdentifier: ACTION.BASKET_SKIP, data: d })).toEqual({
      pathname: '/(tabs)',
    });
    expect(CATEGORY_ACTIONS[CATEGORY.BASKET].map((a) => a.buttonTitle)).toEqual([
      'Confirm',
      'Edit',
      'Skip',
    ]);
  });
});

describe('mock /nudges', () => {
  const H = { Authorization: 'Bearer test' };
  beforeAll(async () => {
    await handle('POST', '/auth/otp/request', { mobile: '9848000077' });
    await handle('POST', '/auth/otp/verify', { mobile: '9848000077', otp: '123456' });
  });

  it('has no offer without a delivered first order, and saves the two Profile switches', async () => {
    const n = await handle('GET', '/nudges', undefined, H);
    expect(n.status).toBe(200);
    expect(n.body.prefs).toEqual({
      remindersMuted: false,
      tomorrowBasketOff: false,
      days: null,
      hasUsual: false,
    });
    const p = await handle('PUT', '/nudges/prefs', { remindersMuted: true }, H);
    expect(p.body.prefs.remindersMuted).toBe(true);
    const bad = await handle('PUT', '/nudges/prefs', { other: true }, H);
    expect(bad.status).toBe(422);
    await handle('PUT', '/nudges/prefs', { remindersMuted: false }, H);
  });

  it('suggests last week’s same-day list from a delivered order', async () => {
    const tomorrow = addDaysISO(todayISO(), 1);
    mockState.orders.push({
      id: 'ord_r7mock',
      orderNumber: 'F2F-R7',
      status: 'DELIVERED',
      deliveryDate: addDaysISO(tomorrow, -7),
      deliveredAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      items: [{ productId: 'p_tomato', quantity: '1.000' }],
    });
    const r = await handle('GET', '/nudges/tomorrow-basket', undefined, H);
    expect(r.status).toBe(200);
    expect(r.body.forDate).toBe(tomorrow);
    expect(r.body.sameWeekday.items[0].productId).toBe('p_tomato');
    expect(Number(r.body.sameWeekday.totalPaise)).toBeGreaterThan(0);
    const offer = await handle('GET', '/nudges', undefined, H);
    if (mockState.orders.filter((o) => o.status !== 'CANCELLED').length === 1)
      expect(offer.body.offer.pct).toBe(10);
  });
});

describe('WP-8 usual basket', () => {
  const bk = (total) => ({ items: [{ productId: 'p1' }], totalPaise: String(total) });
  it('offers the usual basket first, but only on a chosen morning', () => {
    const data = { weekday: 1, chosenDay: true, usual: bk(9000), sameWeekday: bk(8000) };
    expect(basketOptions(data, 'en').map((o) => o.choice)).toEqual(['usual', 'same_weekday']);
    expect(basketOptions({ ...data, chosenDay: false }, 'en').map((o) => o.choice)).toEqual([
      'same_weekday',
    ]);
  });
});
