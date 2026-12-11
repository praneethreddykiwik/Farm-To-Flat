/**
 * The general Dynamic Island card and its first user, the meal-time reminder (8 Dec 2026): what a
 * card may contain, where its links may go, which meals get a card, which keep their notification,
 * and what is recorded when a card is answered. The rule that matters most: wherever a card cannot
 * be promised (Android, older iPhones, an older build, not a super admin) the notifications
 * scheduled are exactly the ones scheduled before the card existed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ANSWER_KEEP_MS,
  ISLAND_PUSH,
  MAX_WAITING_CARDS,
  answerIsGenuine,
  cardSig,
  cleanAnswers,
  decideCards,
  handlerFor,
  normaliseCard,
  pruneSaved,
  resolveIslandLink,
  routeFor,
  unpackRoute,
} from '../lib/islandCard';
import {
  MEAL_CARD_MS,
  MEAL_ISLAND_ROLES,
  MEAL_KIND,
  cardToShowNow,
  logBodyForAnswer,
  mealCard,
  mealCardId,
  mealDayHasCome,
  mealIslandRoleOk,
  parseMealCardId,
  plannedLogFields,
  splitReminders,
} from '../lib/mealIsland';
import { SLOT_TIMES, planReminders, slotInstant } from '../lib/mealReminders';

// (vi.hoisted and vi.mock are lifted above the imports.)

const h = vi.hoisted(() => ({
  os: 'ios',
  native: /** @type {any} */ (null),
  scheduled: /** @type {any[]} */ ([]),
  store: new Map(),
}));

vi.mock('react-native', () => ({
  Platform: {
    get OS() {
      return h.os;
    },
  },
}));
vi.mock('expo', () => ({ requireOptionalNativeModule: () => h.native }));
vi.mock('../lib/kv', () => ({
  KV_KEYS: { islandCards: 'island.cards.v1', islandAnswers: 'island.answers.v1' },
  kv: {
    getJSON: (k) => (h.store.has(k) ? JSON.parse(h.store.get(k)) : null),
    setJSON: (k, v) => h.store.set(k, JSON.stringify(v)),
    remove: (k) => h.store.delete(k),
  },
}));
vi.mock('expo-notifications', () => ({
  getPermissionsAsync: async () => ({ status: 'granted' }),
  setNotificationChannelAsync: async () => {},
  getAllScheduledNotificationsAsync: async () => h.scheduled.map((n) => ({ ...n })),
  cancelScheduledNotificationAsync: async (id) => {
    h.scheduled = h.scheduled.filter((n) => n.identifier !== id);
  },
  getPresentedNotificationsAsync: async () => [],
  dismissNotificationAsync: async () => {},
  scheduleNotificationAsync: async (n) => {
    h.scheduled = h.scheduled.filter((x) => x.identifier !== n.identifier).concat([n]);
  },
  SchedulableTriggerInputTypes: { DATE: 'date' },
  AndroidImportance: { DEFAULT: 3 },
}));

const TODAY = '2026-12-08';
const TOMORROW = '2026-12-09';
const DAY3 = '2026-12-10';
const ist = (s) => new Date(`${s}+05:30`);
const dates = [TODAY, TOMORROW, DAY3];
const mealsByDate = {
  [TODAY]: [
    { slot: 'breakfast', name: 'Poha', kcal: 310.4 },
    { slot: 'lunch', name: 'Dal Rice', kcal: 520 },
    { slot: 'dinner', name: 'Tomato Coriander Soup', kcal: 154.2 },
  ],
  [TOMORROW]: [
    { slot: 'breakfast', name: 'Idli', kcal: 240 },
    { slot: 'lunch', name: 'Rajma', kcal: 480 },
    { slot: 'dinner', name: 'Khichdi', kcal: 390 },
  ],
  [DAY3]: [{ slot: 'lunch', name: 'Curd Rice', kcal: 400 }],
};
const noon = ist(`${TODAY}T12:00:00`);
const input = (extra = {}) => ({ now: noon, dates, mealsByDate, ...extra });
const ON = { allowed: true, supported: true, canSchedule: true };

describe('when a meal is asked about', () => {
  // The clock times are easy to move while trying a card out on a phone. These are the real ones.
  it('is at 9:00, 1:30, 5:00 and 8:30 in India, never at night', () => {
    expect(SLOT_TIMES).toEqual({
      breakfast: { hour: 9, minute: 0 },
      lunch: { hour: 13, minute: 30 },
      snack: { hour: 17, minute: 0 },
      dinner: { hour: 20, minute: 30 },
    });
    expect(slotInstant('2026-12-08', 'dinner').toISOString()).toBe('2026-12-08T15:00:00.000Z');
    expect(slotInstant('2026-12-08', 'supper')).toBeNull();
  });
});

describe('who gets the card', () => {
  it('is super admin only, from one list', () => {
    expect(MEAL_ISLAND_ROLES).toEqual(['SUPER_ADMIN']);
    expect(mealIslandRoleOk('SUPER_ADMIN')).toBe(true);
    for (const role of ['ADMIN', 'PROCUREMENT', 'FULFILMENT', 'CUSTOMER', '', null, undefined])
      expect(mealIslandRoleOk(role)).toBe(false);
  });
});

describe('what a meal card says', () => {
  it('carries the dish, the calories, the three answers and the reminder’s own words', () => {
    const [r] = planReminders(input()).filter((x) => x.slot === 'dinner' && x.date === TODAY);
    const c = mealCard(r, mealsByDate);
    expect(c).toMatchObject({
      kind: 'meal',
      id: `${TODAY}_dinner`,
      title: 'Dinner time',
      body: 'Tomato Coriander Soup',
      detail: 'about 154 kcal',
      pill: 'Dinner',
      symbol: 'fork.knife',
      clearsNotification: `meal_${TODAY}_dinner`,
      alertTitle: 'Dinner time — snap your plate',
      alertBody:
        'Planned: Tomato Coriander Soup (about 154 kcal). One photo and we do the counting.',
    });
    expect(c.buttons).toEqual([
      {
        label: 'Snap my plate',
        style: 'primary',
        action: 'open',
        value: `/meal-checkin?date=${TODAY}&slot=dinner&do=snap`,
        icon: 'camera.fill',
      },
      { label: 'I had it', action: 'answer', value: 'had', done: 'Logged as planned' },
      { label: 'Skipped it', action: 'answer', value: 'skipped', done: 'Marked as skipped' },
    ]);
    expect(c.startAtMs).toBe(ist(`${TODAY}T20:30:00`).getTime());
    expect(c.timeMs).toBe(c.startAtMs);
    expect(c.endsAtMs - c.startAtMs).toBe(MEAL_CARD_MS);
  });

  it('with nothing planned, "I had it" opens the app to ask what it was', () => {
    const c = mealCard({ date: TODAY, slot: 'snack' }, mealsByDate);
    expect(c).toMatchObject({ title: 'Snack time', body: 'Snap your plate', detail: null });
    expect(c.buttons[1]).toEqual({
      label: 'I had it',
      action: 'open',
      value: `/meal-checkin?date=${TODAY}&slot=snack&do=had`,
    });
    expect(c.alertBody).toBe('Snap your plate.');
  });

  it('is a card the iPhone side accepts whole: nothing is dropped from it', () => {
    for (const slot of ['breakfast', 'lunch', 'snack', 'dinner']) {
      const n = normaliseCard(mealCard({ date: TODAY, slot }, mealsByDate));
      expect(n.buttons).toHaveLength(3);
      expect(n.staleButton).toMatchObject({ action: 'open', value: expect.any(String) });
      expect(n.tapRoute).toBe(`/meal-checkin?date=${TODAY}&slot=${slot}`);
    }
  });

  it('is nothing for a meal that does not exist', () => {
    expect(mealCard({ date: TODAY, slot: 'brunch' }, mealsByDate)).toBeNull();
  });

  it('names a meal and reads the name back', () => {
    expect(mealCardId(TODAY, 'dinner')).toBe(`${TODAY}_dinner`);
    expect(parseMealCardId(`${TODAY}_dinner`)).toEqual({ date: TODAY, slot: 'dinner' });
    for (const bad of ['', 'dinner', `${TODAY}_supper`, 'x_dinner', null])
      expect(parseMealCardId(bad)).toBeNull();
  });
});

describe('the general card: what the iPhone side is given', () => {
  const base = {
    kind: 'meal',
    id: 'a1',
    title: 'Title',
    body: 'Body',
    endsAtMs: 2e12,
    buttons: [{ label: 'Go', action: 'open', value: '/meal-checkin' }],
  };

  it('fills every field and keeps lengths short', () => {
    const n = normaliseCard({
      ...base,
      title: 'T'.repeat(100),
      body: 'B'.repeat(200),
      detail: 'D'.repeat(100),
      pill: 'P'.repeat(50),
      buttons: [{ label: 'L'.repeat(60), action: 'answer', value: 'yes', done: 'X'.repeat(90) }],
    });
    expect(n.title).toHaveLength(40);
    expect(n.body).toHaveLength(80);
    expect(n.detail).toHaveLength(40);
    expect(n.pill).toHaveLength(14);
    expect(n.buttons[0].label).toHaveLength(24);
    expect(n.buttons[0].done).toHaveLength(40);
    expect(n.symbol).toBe('bell.fill');
    expect(n).toMatchObject({ timeMs: null, afterAnswer: null, staleButton: null, tapRoute: null });
    expect(JSON.stringify(n).length).toBeLessThan(1500); // iOS allows a card about 4 KB
  });

  it('draws at most three buttons', () => {
    const b = { label: 'A', action: 'answer', value: 'a' };
    expect(normaliseCard({ ...base, buttons: [b, b, b, b, b] }).buttons).toHaveLength(3);
  });

  it.each([
    'https://evil.example/pay',
    '//evil.example',
    'tel:100',
    'f2f://meal-checkin',
    '/staff/console',
    '/checkout',
    '/meal-checkin?do=<script>',
    '',
  ])('leaves off a button that would open %s', (value) => {
    const n = normaliseCard({ ...base, buttons: [{ label: 'Go', action: 'open', value }] });
    expect(n.buttons).toEqual([]);
    expect(normaliseCard({ ...base, tapRoute: value }).tapRoute).toBeNull();
  });

  it('is not a card without a kind, an id, a title or an end', () => {
    for (const bad of [
      null,
      { ...base, kind: 'Meal Card' },
      { ...base, id: 'a b' },
      { ...base, title: '' },
      { ...base, endsAtMs: 'soon' },
    ])
      expect(normaliseCard(bad)).toBeNull();
  });

  it('has a signature that changes with the words and with nothing else', () => {
    const a = normaliseCard(base);
    expect(normaliseCard({ ...base, startAtMs: 5, alertTitle: 'x', token: 't' }).sig).toBe(a.sig);
    expect(normaliseCard({ ...base, body: 'Other' }).sig).not.toBe(a.sig);
    expect(a.sig).toBe(cardSig(a));
    expect(a.sig.length).toBeLessThan(20);
  });

  it('asking Apple for push tokens is off', () => {
    expect(ISLAND_PUSH).toBe(false);
  });
});

describe('where a link from a card may go', () => {
  const saved = { 'meal|a1': { token: 'tok', endsAtMs: 2e12 } };
  const link = (extra) => ({ kind: 'meal', id: 'a1', k: 'tok', ...extra });

  it('opens the screens on the list, with their details', () => {
    expect(routeFor(`/meal-checkin?date=${TODAY}&slot=dinner&do=snap`)).toEqual({
      pathname: '/meal-checkin',
      params: { date: TODAY, slot: 'dinner', do: 'snap' },
    });
    expect(routeFor('/order/ord_123')).toEqual({
      pathname: '/order/[id]',
      params: { id: 'ord_123' },
    });
    expect(routeFor(`/confirm/${TODAY}`)).toEqual({
      pathname: '/confirm/[date]',
      params: { date: TODAY },
    });
    expect(routeFor('/(tabs)/plan')).toEqual({ pathname: '/(tabs)/plan', params: {} });
  });

  it('with the card’s token: goes where the button says, as its own arrival', () => {
    const r = resolveIslandLink(link({ to: '/meal-checkin?slot=dinner&do=snap' }), saved, 1234);
    expect(r).toEqual({
      pathname: '/meal-checkin',
      params: { slot: 'dinner', do: 'snap', n: '1234' },
    });
  });

  it.each([
    ['no token', { k: undefined }],
    ['a wrong token', { k: 'guess' }],
    ['a card this phone never put up', { id: 'zz' }],
    ['another kind', { kind: 'order' }],
  ])('%s: opens the screen only, and does nothing on it', (_n, extra) => {
    const r = resolveIslandLink(link({ to: '/meal-checkin?slot=dinner&do=skip', ...extra }), saved);
    expect(r).toEqual({ pathname: '/meal-checkin', params: {} });
  });

  it('goes nowhere for a screen that is not on the list, token or not', () => {
    for (const to of ['/checkout', 'https://x.y', '/staff/console', undefined])
      expect(resolveIslandLink(link({ to }), saved)).toBeNull();
  });

  it.each([
    'https://evil.example/meal-checkin',
    'http://evil.example',
    '//evil.example/meal-checkin',
    'f2f://meal-checkin',
    'javascript:alert(1)',
    'tel:+911234567890',
    'meal-checkin',
    '\\\\evil.example',
    '/meal-checkin/../../staff',
    '/meal-checkin@evil.example',
    '/meal-checkin#https://evil.example',
    '/meal-checkin?next=https://evil.example',
    '/meal-checkin?next=%2F%2Fevil.example',
    '/meal-checkin?slot=%E0%A4%A',
    `/meal-checkin?slot=${'x'.repeat(300)}`,
    '',
    null,
    42,
    {},
  ])('never an outside address or an unlisted screen: %j', (to) => {
    expect(routeFor(to)).toBeNull();
    expect(resolveIslandLink(link({ to }), saved)).toBeNull();
    expect(resolveIslandLink(link({ to, k: 'guess' }), saved)).toBeNull();
  });

  // The card sends its route as base64url (IslandCardWidget.swift `packed`): sent plainly, the
  // link was decoded once on its way in and everything after the first "&" was lost, so "Snap my
  // plate" opened the tracker and did nothing (found on the simulator, 8 Dec 2026).
  const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const pack = (route) => {
    const bytes = [...unescape(encodeURIComponent(route))].map((c) => c.charCodeAt(0));
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
      const [a, b, c] = [bytes[i], bytes[i + 1], bytes[i + 2]];
      out += ABC[a >> 2] + ABC[((a & 3) << 4) | ((b ?? 0) >> 4)];
      if (b !== undefined) out += ABC[((b & 15) << 2) | ((c ?? 0) >> 6)];
      if (c !== undefined) out += ABC[c & 63];
    }
    return out;
  };

  it('reads the route the way the card sends it, whole', () => {
    const route = `/meal-checkin?date=${TODAY}&slot=breakfast&do=snap`;
    expect(pack(route)).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(unpackRoute(pack(route))).toBe(route);
    expect(resolveIslandLink(link({ to: pack(route) }), saved, 77)).toEqual({
      pathname: '/meal-checkin',
      params: { date: TODAY, slot: 'breakfast', do: 'snap', n: '77' },
    });
    // every length of padding the phone can leave off
    for (const r of ['/calendar', '/(tabs)', '/(tabs)/plan', `/confirm/${TODAY}`, '/order/ord_1'])
      expect(unpackRoute(pack(r))).toBe(r);
  });

  it('a packed route without the card’s token still only opens the screen', () => {
    const to = pack('/meal-checkin?slot=dinner&do=skip');
    expect(resolveIslandLink(link({ to, k: 'guess' }), saved)).toEqual({
      pathname: '/meal-checkin',
      params: {},
    });
  });

  it.each([
    'https://evil.example/meal-checkin',
    '//evil.example/meal-checkin',
    'f2f://meal-checkin',
    'javascript:alert(1)',
    '/checkout',
    '/staff/console',
    '/meal-checkin?next=https://evil.example',
    '/meal-checkin\n/staff',
    '/meal-checkin?slot=dinnér',
  ])('packing an outside address or an unlisted screen does not get it through: %j', (route) => {
    expect(resolveIslandLink(link({ to: pack(route) }), saved)).toBeNull();
    expect(resolveIslandLink(link({ to: pack(route), k: 'guess' }), saved)).toBeNull();
  });

  it.each(['A', 'AAAAA', '!!!!', 'a b', 'AAAA', '____', 'x'.repeat(401), 7, null, undefined, {}])(
    'text that is not a route is not read as one: %j',
    (to) => {
      const got = unpackRoute(to);
      expect(got === null || routeFor(got) === null).toBe(true);
      expect(resolveIslandLink(link({ to }), saved)).toBeNull();
    },
  );

  it('a card cannot carry a button, a tap or a last button that leaves the app', () => {
    const card = normaliseCard({
      kind: 'meal',
      id: 'a1',
      title: 'Dinner time',
      endsAtMs: 2e12,
      tapRoute: 'https://evil.example',
      staleButton: { label: 'Open', value: '//evil.example' },
      buttons: [
        { label: 'Out', action: 'open', value: 'https://evil.example' },
        { label: 'In', action: 'open', value: '/meal-checkin?slot=dinner' },
        { label: 'Other', action: 'launch', value: 'tel:123' },
        { label: 'Yes', action: 'answer', value: 'had' },
      ],
    });
    expect(card.tapRoute).toBeNull();
    expect(card.staleButton).toBeNull();
    expect(card.buttons.map((x) => x.label)).toEqual(['In', 'Yes']);
  });
});

describe('card or notification', () => {
  const reminders = planReminders(input());

  it('has something to split: six meals ahead of noon', () => {
    expect(reminders.map((r) => r.id)).toEqual([
      `meal_${TODAY}_lunch`,
      `meal_${TODAY}_dinner`,
      `meal_${TOMORROW}_breakfast`,
      `meal_${TOMORROW}_lunch`,
      `meal_${TOMORROW}_dinner`,
      `meal_${DAY3}_lunch`,
    ]);
  });

  it('iOS 26+, super admin: the soonest meals are cards, the rest stay notifications', () => {
    const { cards, notify } = splitReminders({ reminders, mealsByDate, island: ON });
    expect(MAX_WAITING_CARDS).toBe(3); // iOS allows five in all; see lib/islandCard.js
    expect(cards.map((c) => c.reminderId)).toEqual(
      reminders.slice(0, MAX_WAITING_CARDS).map((r) => r.id),
    );
    expect(notify).toEqual(reminders.slice(MAX_WAITING_CARDS));
    // never both for one meal, and nothing lost
    expect([...cards.map((c) => c.reminderId), ...notify.map((r) => r.id)].sort()).toEqual(
      reminders.map((r) => r.id).sort(),
    );
  });

  it.each([
    ['not a super admin', { ...ON, allowed: false }],
    ['iOS 17–25: cannot show a card at a set time', { ...ON, canSchedule: false }],
    ['Live Activities off, or iOS below 17', { ...ON, supported: false }],
    ['Android / older build: no island at all', undefined],
    ['a limit of none', { ...ON, max: 0 }],
  ])('%s: every reminder stays a notification, untouched', (_name, island) => {
    const out = splitReminders({ reminders, mealsByDate, island });
    expect(out.cards).toEqual([]);
    expect(out.notify).toBe(reminders); // the very same list
  });

  it('respects a smaller limit', () => {
    const { cards, notify } = splitReminders({
      reminders,
      mealsByDate,
      island: { ...ON, max: 1 },
    });
    expect(cards.map((c) => c.reminderId)).toEqual([`meal_${TODAY}_lunch`]);
    expect(notify).toHaveLength(reminders.length - 1);
  });
});

describe('what to do about the cards iOS holds', () => {
  const reminders = planReminders(input());
  const cards = splitReminders({ reminders, mealsByDate, island: ON }).cards.map((c) => ({
    ...c,
    ...normaliseCard(c),
  }));
  const now = noon.getTime();
  const live = (c, extra = {}) => ({
    activityId: `act-${c.id}`,
    kind: MEAL_KIND,
    id: c.id,
    sig: c.sig,
    endsAtMs: c.endsAtMs,
    state: 'pending',
    ...extra,
  });

  it('nothing held: every wanted card is started, none is covered yet', () => {
    expect(decideCards({ wanted: cards, live: [], now })).toEqual({
      end: [],
      start: cards,
      covered: [],
    });
  });

  it('a waiting card that still says the right thing is left alone and covers its meal', () => {
    const d = decideCards({ wanted: cards, live: cards.map((c) => live(c)), now });
    expect(d).toEqual({ end: [], start: [], covered: cards.map((c) => c.id) });
  });

  it('a waiting card with old words is replaced', () => {
    const d = decideCards({ wanted: cards, live: [live(cards[0], { sig: 'old' })], now });
    expect(d.end).toEqual([cards[0].id]);
    expect(d.start).toEqual(cards);
  });

  it('a waiting card nobody wants any more (plan removed) is taken down', () => {
    const d = decideCards({ wanted: [], live: [live(cards[1])], now });
    expect(d).toEqual({ end: [cards[1].id], start: [], covered: [] });
  });

  it('a settled card (its meal was logged) is taken down, waiting or showing, and not restarted', () => {
    for (const state of ['pending', 'active', 'stale']) {
      const d = decideCards({
        wanted: cards,
        live: [live(cards[0], { state })],
        done: [cards[0].id],
        now,
      });
      expect(d.end).toEqual([cards[0].id]);
      expect(d.start.map((c) => c.id)).not.toContain(cards[0].id);
    }
  });

  it('a card on screen stays until its end, then goes', () => {
    const c = { kind: MEAL_KIND, id: `${TODAY}_breakfast`, sig: 's', state: 'active' };
    const end = slotInstant(TODAY, 'breakfast').getTime() + MEAL_CARD_MS;
    expect(decideCards({ wanted: [], live: [{ ...c, endsAtMs: end }], now: end - 1 }).end).toEqual(
      [],
    );
    expect(
      decideCards({ wanted: [], live: [{ ...c, state: 'stale', endsAtMs: end }], now: end + 1 })
        .end,
    ).toEqual([c.id]);
  });

  it('a card put up early by hand is kept, but its meal keeps a notification too', () => {
    const d = decideCards({ wanted: cards, live: [live(cards[1], { state: 'active' })], now });
    expect(d.end).toEqual([]);
    expect(d.start.map((c) => c.id)).not.toContain(cards[1].id); // no second card
    expect(d.covered).not.toContain(cards[1].id); // so the notification is scheduled
  });

  it('a card answered a moment ago is not touched', () => {
    const d = decideCards({
      wanted: [],
      live: [live(cards[0], { state: 'active', answered: 'had' })],
      now,
    });
    expect(d.end).toEqual([]);
  });

  it('two waiting cards for one meal: one is kept, one goes', () => {
    const d = decideCards({ wanted: cards, live: [live(cards[0]), live(cards[0])], now });
    expect(d.end).toEqual([cards[0].id]);
    expect(d.covered).toContain(cards[0].id);
  });
});

describe('"Show on Dynamic Island"', () => {
  it('shows the meal whose time it is', () => {
    const c = cardToShowNow(input({ now: ist(`${TODAY}T21:10:00`) }));
    expect(c).toMatchObject({ id: `${TODAY}_dinner`, body: 'Tomato Coriander Soup' });
  });

  it('skips a meal already logged and shows the next one', () => {
    const c = cardToShowNow(
      input({ now: ist(`${TODAY}T21:10:00`), logged: { [TODAY]: ['dinner'] } }),
    );
    expect(c).toMatchObject({ id: `${TOMORROW}_breakfast`, body: 'Idli' });
  });

  it('between meals, shows the next one', () => {
    const c = cardToShowNow(input({ now: ist(`${TODAY}T16:00:00`) }));
    expect(c).toMatchObject({ id: `${TODAY}_dinner` });
  });

  it('with no plan, follows "meals a day"', () => {
    const c = cardToShowNow({ now: noon, dates, defaultSlots: ['lunch', 'dinner'] });
    expect(c).toMatchObject({ id: `${TODAY}_lunch`, body: 'Snap your plate' });
  });

  it('with no plan and nothing set, still shows the next meal by the clock', () => {
    const c = cardToShowNow({ now: noon, dates });
    expect(c).toMatchObject({ id: `${TODAY}_lunch` });
  });
});

describe('answers pressed on a card', () => {
  const now = Date.now();
  const dinner = `${TODAY}_dinner`;
  const ans = (extra = {}) => ({
    kind: 'meal',
    id: dinner,
    value: 'had',
    token: 'tok',
    at: now,
    ...extra,
  });

  it('keeps one answer per card, the last press', () => {
    const out = cleanAnswers(
      [
        ans({ value: 'skipped', at: now - 5 }),
        ans(),
        ans({ id: `${TODAY}_lunch`, value: 'skipped' }),
      ],
      now,
    );
    expect(out).toEqual([ans(), ans({ id: `${TODAY}_lunch`, value: 'skipped' })]);
  });

  it('drops anything malformed, from the future, or older than three days', () => {
    const out = cleanAnswers(
      [
        null,
        ans({ kind: 'Meal!' }),
        ans({ id: 'a b' }),
        ans({ value: '' }),
        ans({ value: 5 }),
        ans({ at: now - ANSWER_KEEP_MS - 1 }),
        ans({ at: now + 3600000 }),
      ],
      now,
    );
    expect(out).toEqual([]);
  });

  it('counts only if it carries the token of a card this phone put up', () => {
    const saved = { [`meal|${dinner}`]: { token: 'tok', endsAtMs: now } };
    expect(answerIsGenuine(ans(), saved)).toBe(true);
    expect(answerIsGenuine(ans({ token: 'other' }), saved)).toBe(false);
    expect(answerIsGenuine(ans({ token: '' }), saved)).toBe(false);
    expect(answerIsGenuine(ans({ id: `${TODAY}_lunch` }), saved)).toBe(false);
    expect(answerIsGenuine(ans(), {})).toBe(false);
  });

  it('goes to the code for its card’s kind, and to nothing else', () => {
    const meal = () => 'meal';
    const order = () => 'order';
    const handlers = { meal, order };
    const saved = {
      [`meal|${dinner}`]: { token: 'tok', endsAtMs: now },
      'order|o1': { token: 'tok2', endsAtMs: now },
      'constructor|c1': { token: 'tok3', endsAtMs: now },
    };
    expect(handlerFor(ans(), saved, handlers)).toBe(meal);
    expect(handlerFor(ans({ kind: 'order', id: 'o1', token: 'tok2' }), saved, handlers)).toBe(
      order,
    );
    // a meal's token does not open another kind's door, nor the other way round
    expect(handlerFor(ans({ kind: 'order', id: dinner }), saved, handlers)).toBeNull();
    expect(handlerFor(ans({ kind: 'order', id: 'o1' }), saved, handlers)).toBeNull();
    // right kind, wrong token: dropped
    expect(handlerFor(ans({ token: 'guess' }), saved, handlers)).toBeNull();
    // a kind this version of the app does not know (a card from a newer update): dropped
    expect(handlerFor(ans({ kind: 'survey', id: 's1' }), saved, handlers)).toBeNull();
    // a kind that is not ours but is a word JavaScript knows must not find anything to run
    const odd = ans({ kind: 'constructor', id: 'c1', token: 'tok3' });
    expect(handlerFor(odd, saved, handlers)).toBeNull();
    expect(handlerFor(null, saved, handlers)).toBeNull();
    expect(handlerFor(ans(), saved, {})).toBeNull();
  });

  it('a card is remembered until no answer for it can still be waiting', () => {
    const saved = {
      a: { token: 't', endsAtMs: now - ANSWER_KEEP_MS + 1000 },
      b: { token: 't', endsAtMs: now - ANSWER_KEEP_MS - 1000 },
    };
    expect(Object.keys(pruneSaved(saved, now))).toEqual(['a']);
  });

  it('"I had it" is the same request the tracker sends for a planned meal', () => {
    const planned = { name: 'Tomato Coriander Soup', kcal: 154.2 };
    expect(logBodyForAnswer(ans(), { loggedSlots: [], planned })).toEqual({
      date: TODAY,
      slot: 'dinner',
      ...plannedLogFields(planned),
      mode: 'planned',
    });
    expect(plannedLogFields(planned)).toEqual({
      mealName: 'Tomato Coriander Soup',
      plannedKcal: 154,
    });
    expect(plannedLogFields(null)).toEqual({});
  });

  it('"Skipped it" is recorded with or without a plan', () => {
    expect(logBodyForAnswer(ans({ value: 'skipped' }), { loggedSlots: [], planned: null })).toEqual(
      {
        date: TODAY,
        slot: 'dinner',
        mode: 'skipped',
      },
    );
  });

  it('never overwrites a meal logged some other way in the meantime', () => {
    for (const value of ['had', 'skipped'])
      expect(
        logBodyForAnswer(ans({ value }), {
          loggedSlots: ['dinner'],
          planned: { name: 'Soup', kcal: 100 },
        }),
      ).toBeNull();
  });

  it('a meal whose day has not come is never recorded (a card put up by hand can be for tomorrow)', () => {
    const planned = { name: 'Idli', kcal: 300 };
    const tomorrow = ans({ id: `${TOMORROW}_breakfast` });
    for (const value of ['had', 'skipped'])
      expect(
        logBodyForAnswer({ ...tomorrow, value }, { loggedSlots: [], planned, today: TODAY }),
      ).toBeNull();
    // Today's and yesterday's are recorded as before.
    expect(logBodyForAnswer(ans(), { loggedSlots: [], planned, today: TODAY })).toMatchObject({
      date: TODAY,
      mode: 'planned',
    });
    expect(logBodyForAnswer(ans(), { loggedSlots: [], planned, today: TOMORROW })).toMatchObject({
      date: TODAY,
      mode: 'planned',
    });
    expect(mealDayHasCome(TODAY, TODAY)).toBe(true);
    expect(mealDayHasCome(TOMORROW, TODAY)).toBe(false);
    expect(mealDayHasCome(TODAY, TOMORROW)).toBe(true);
  });

  it('"I had it" with no planned dish, an unknown answer or an unknown meal is not guessed at', () => {
    expect(logBodyForAnswer(ans(), { loggedSlots: [], planned: null })).toBeNull();
    expect(
      logBodyForAnswer(ans({ value: 'maybe' }), { loggedSlots: [], planned: null }),
    ).toBeNull();
    expect(
      logBodyForAnswer(ans({ id: 'nonsense' }), { loggedSlots: [], planned: null }),
    ).toBeNull();
  });
});

/** The scheduling itself, with the phone stood in for. */
describe('arming: what is actually scheduled', () => {
  /** A stand-in for the iPhone module that remembers what it was asked. */
  const fakeNative = ({ supported = true, canSchedule = true, limit = 99, live = [] } = {}) => {
    const n = {
      calls: /** @type {any[]} */ ([]),
      live: [...live],
      isSupported: () => supported,
      canSchedule: () => canSchedule,
      list: async () => n.live.map((l) => ({ ...l })),
      start: async (card, opts) => {
        n.calls.push(['start', card.id, opts.startAtMs, opts.push]);
        n.last = { card, opts };
        if (n.live.filter((l) => l.state === 'pending').length >= limit)
          throw new Error('Maximum number of activities for target already exists');
        const activityId = `act-${n.live.length + 1}`;
        n.live.push({
          activityId,
          kind: card.kind,
          id: card.id,
          sig: card.sig,
          token: card.token,
          endsAtMs: card.endsAtMs,
          state: opts.startAtMs ? 'pending' : 'active',
        });
        return activityId;
      },
      end: async (kind, id) => {
        n.calls.push(['end', id]);
        n.live = n.live.filter((l) => !(l.kind === kind && (id == null || l.id === id)));
      },
      endAll: async () => {
        n.live = [];
      },
      takeAnswers: async () => [],
    };
    return n;
  };

  /** Load the scheduling code fresh for one kind of phone. */
  async function phone({ os, native }) {
    vi.resetModules();
    h.os = os;
    h.native = native;
    h.scheduled = [];
    return import('../lib/mealReminders');
  }
  const ids = () => h.scheduled.map((n) => n.identifier);
  const all = planReminders(input()).map((r) => r.id);

  beforeEach(() => {
    h.store.clear();
    // The plan is fixed on TODAY, so the phone's clock must be too: saved cards are
    // pruned by Date.now(), and on a later real day they would all count as old.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(noon);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** What the app scheduled before the card existed: every reminder, as a notification. */
  async function baseline() {
    const m = await phone({ os: 'android', native: null });
    await m.armMealReminders(input());
    return JSON.stringify(h.scheduled);
  }

  it('Android: exactly the notifications as before, island flag on or off', async () => {
    const before = await baseline();
    expect(ids()).toEqual(all);
    const m = await phone({ os: 'android', native: fakeNative() }); // a module must not matter
    await m.armMealReminders(input(), { island: true });
    expect(JSON.stringify(h.scheduled)).toBe(before);
  });

  it('iPhone build without the card (an older build + an update): exactly as before', async () => {
    const before = await baseline();
    const m = await phone({ os: 'ios', native: null });
    await m.armMealReminders(input(), { island: true });
    expect(JSON.stringify(h.scheduled)).toBe(before);
  });

  it('iPhone, not a super admin: exactly as before, and no card is started', async () => {
    const before = await baseline();
    const native = fakeNative();
    const m = await phone({ os: 'ios', native });
    await m.armMealReminders(input(), { island: false });
    expect(JSON.stringify(h.scheduled)).toBe(before);
    expect(native.calls).toEqual([]);
  });

  it('iPhone on iOS 17–25: exactly as before, and no card is started', async () => {
    const before = await baseline();
    const native = fakeNative({ canSchedule: false });
    const m = await phone({ os: 'ios', native });
    await m.armMealReminders(input(), { island: true });
    expect(JSON.stringify(h.scheduled)).toBe(before);
    expect(native.calls).toEqual([]);
  });

  it('iPhone with Live Activities switched off: exactly as before', async () => {
    const before = await baseline();
    const native = fakeNative({ supported: false });
    const m = await phone({ os: 'ios', native });
    await m.armMealReminders(input(), { island: true });
    expect(JSON.stringify(h.scheduled)).toBe(before);
    expect(native.calls).toEqual([]);
  });

  it('iPhone on iOS 26+, super admin: the soonest meals are cards at their time, the rest notifications', async () => {
    const native = fakeNative();
    const m = await phone({ os: 'ios', native });
    const n = await m.armMealReminders(input(), { island: true });
    expect(n).toBe(all.length);
    expect(native.calls).toEqual([
      ['start', `${TODAY}_lunch`, ist(`${TODAY}T13:30:00`).getTime(), false],
      ['start', `${TODAY}_dinner`, ist(`${TODAY}T20:30:00`).getTime(), false],
      ['start', `${TOMORROW}_breakfast`, ist(`${TOMORROW}T09:00:00`).getTime(), false],
    ]);
    // what iOS is handed: the whole card, a token, and the reminder's words for when it opens
    expect(native.last.card).toMatchObject({
      kind: 'meal',
      id: `${TOMORROW}_breakfast`,
      title: 'Breakfast time',
      body: 'Idli',
      token: expect.stringMatching(/^.{24}$/),
    });
    expect(native.last.card).not.toHaveProperty('startAtMs');
    expect(native.last.opts).toMatchObject({ alertTitle: 'Breakfast time — snap your plate' });
    // the phone remembers each card's token, so its links and answers can be told from a fake
    const saved = JSON.parse(h.store.get('island.cards.v1'));
    expect(Object.keys(saved).sort()).toEqual(
      [`meal|${TODAY}_dinner`, `meal|${TODAY}_lunch`, `meal|${TOMORROW}_breakfast`].sort(),
    );
    expect(saved[`meal|${TOMORROW}_breakfast`].token).toBe(native.last.card.token);
    // every other meal is a notification, with the reminder's own words and buttons
    expect(ids()).toEqual(all.slice(MAX_WAITING_CARDS));
    expect(h.scheduled[0]).toMatchObject({
      identifier: `meal_${TOMORROW}_lunch`,
      content: {
        title: 'Lunch time — snap your plate',
        data: { kind: 'MEAL_CHECKIN', slot: 'lunch', date: TOMORROW },
        categoryIdentifier: 'mealcheckin',
      },
    });
  });

  it('arming again changes nothing: no card is started twice', async () => {
    const native = fakeNative();
    const m = await phone({ os: 'ios', native });
    await m.armMealReminders(input(), { island: true });
    native.calls.length = 0;
    await m.armMealReminders(input(), { island: true });
    expect(native.calls).toEqual([]);
    expect(ids()).toEqual(all.slice(MAX_WAITING_CARDS));
  });

  it('iOS refuses a card: that meal and the later ones keep their notifications', async () => {
    const native = fakeNative({ limit: 1 });
    const m = await phone({ os: 'ios', native });
    await m.armMealReminders(input(), { island: true });
    expect(native.live.map((l) => l.id)).toEqual([`${TODAY}_lunch`]);
    expect(ids()).toEqual(all.slice(1));
    // and a card iOS refused is not remembered
    expect(Object.keys(JSON.parse(h.store.get('island.cards.v1')))).toEqual([
      `meal|${TODAY}_lunch`,
    ]);
  });

  it('a meal logged in the app: its waiting card is ended and nothing replaces it', async () => {
    const native = fakeNative();
    const m = await phone({ os: 'ios', native });
    await m.armMealReminders(input(), { island: true });
    native.calls.length = 0;
    await m.armMealReminders(input({ logged: { [TODAY]: ['lunch'] } }), { island: true });
    expect(native.calls[0]).toEqual(['end', `${TODAY}_lunch`]);
    expect(native.live.some((l) => l.id === `${TODAY}_lunch`)).toBe(false);
    expect(ids()).not.toContain(`meal_${TODAY}_lunch`);
  });

  it('settling a meal ends its card', async () => {
    const native = fakeNative();
    const m = await phone({ os: 'ios', native });
    await m.armMealReminders(input(), { island: true });
    await m.settleMealReminder(TODAY, 'dinner');
    await new Promise((r) => setTimeout(r, 0));
    expect(native.live.some((l) => l.id === `${TODAY}_dinner`)).toBe(false);
  });

  it('super admin role taken away: waiting cards go, notifications return', async () => {
    const before = await baseline();
    const native = fakeNative();
    const m = await phone({ os: 'ios', native });
    await m.armMealReminders(input(), { island: true });
    await m.armMealReminders(input(), { island: false });
    expect(native.live).toEqual([]);
    expect(JSON.stringify(h.scheduled)).toBe(before);
  });

  it('two armings at once do not put one meal up twice', async () => {
    const native = fakeNative();
    const m = await phone({ os: 'ios', native });
    await Promise.all([
      m.armMealReminders(input(), { island: true }),
      m.armMealReminders(input(), { island: true }),
    ]);
    const keys = native.live.map((l) => l.id);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toHaveLength(MAX_WAITING_CARDS);
  });
});
