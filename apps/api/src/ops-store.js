/**
 * The operating records the business asked for in the 17 Nov 2026 review — one table, many kinds.
 *
 *   promoter       a person at a community stall, and the code that credits them with an order
 *   attribution    how a customer first heard of us, and who (promoter / neighbour) brought them
 *   orderAttr      the promoter code entered on one particular order
 *   referral       "my neighbour invited me": who referred whom, and whether the reward was paid
 *   refCode        a customer's own invite code → the customer it belongs to
 *   waitlist       a community we do not serve yet but plan to — pre-loaded, or asked for by a customer
 *   waitlistJoin   one customer waiting for one waitlist community
 *   review         a customer's rating of a delivered order, and our reply
 *   expense        a business cost that is not produce: transport, fuel, salaries, hosting, marketing…
 *   wastage        for one product on one delivery day: how much of the buffer was used, how much thrown
 *   communityMeta  per-community numbers that have no column of their own (orders it can take a morning)
 *   delay          why a late delivery was late
 *   reminder       when a "order before the cut-off" reminder went out, so its effect can be measured
 *   event          one tracking event (lib/events.js)
 *   installSource  the tag a customer's Android install arrived with (Play Install Referrer)
 *   counterSession a stall at a community, with its time window and promoters
 *   linkClick      anonymous daily count of clicks on a tagged link
 *   tagLink        a saved /go link (counter QR, WhatsApp post, flyer) made in the admin
 *   deletion       an account scheduled for deletion, and when the 60-day grace period ends
 *   settings       small documents of switches: referral reward, waitlist threshold, tax rate
 *   adminRevoked   an operator session that was signed out, kept until the token's own expiry
 *   currentSource  "Where do you buy vegetables today?" — one household's answer (lib/current-source.js)
 *   nudgeState     a customer's reminder / tomorrow's-basket choices and one-time offer pop-ups
 *
 * ONE generic table rather than a dozen, because this project creates tables by hand on the
 * production database (no migrations run on deploy) and every new table is a step the owner has to
 * take before a feature works. A missing table must never stop the shop opening, so loading it is
 * caught and reported as "not set up"; the admin console then shows the single statement to run.
 *
 * Writes from the console are DURABLE — awaited, and they throw — for the same reason as
 * demand-db.js: an operator who saves an expense has been told it is saved. Writes made on a
 * customer's path (recording where an order came from) are SOFT: a reporting table must never be
 * the reason someone could not buy their vegetables. They are kept in memory and retried once.
 */
import { prisma } from './db.js';
import { persistEnabled, persistenceOn, trackWrite } from './persistence.js';
import { fail } from './http.js';

export const OPS_KINDS = [
  'promoter',
  'attribution',
  'orderAttr',
  'referral',
  'refCode',
  'waitlist',
  'waitlistJoin',
  'review',
  'expense',
  'wastage',
  'communityMeta',
  'delay',
  'reminder',
  'settings',
  'deletion',
  'event',
  'installSource',
  'counterSession',
  'linkClick',
  'tagLink',
  // reviews published elsewhere: App Store, Google Play, or typed in (lib/store-reviews.js)
  'storeReview',
  'ticket',
  'deletionConsent',
  'mealPlan',
  'mealLog',
  // review #4 (21 Nov 2026): reconcile problems used to live in memory and vanished on restart
  'reconcileException',
  'adminRevoked',
  // DPDP (21 Nov 2026): consent to the privacy notice + 18+ confirmation, and the one-year
  // security record of sign-ins, account changes and consents (Rules 3, 6(1)(e), 8(3), 10)
  'consent',
  'securityEvent',
  // 3 Dec 2026: the buyer's "already bought" ticks and the prices actually paid used to live in a
  // Map and vanished on every deploy, taking the morning's work and the approval queue with them
  'procuredMark',
  'procurementCost',
  // 3 Dec 2026: what the operators were told (a failed refund, a cancellation request, a
  // complaint) used to exist only as a push on a phone — nowhere to read it again, and nothing to
  // say whether anyone had dealt with it. And a failed refund's tries and Razorpay's reason lived
  // in memory, so every deploy started the count again and re-sent "Refund needs a human".
  'staffAlert',
  'refundState',
  // Rapture7 row 8 (9 Dec 2026): the meal planner's "Just me" / "My family" choice, per account —
  // the mode and two counts only (lib/planner-household.js)
  'plannerHousehold',
  // Rapture7 Build List row 25 (9 Dec 2026): "Where do you buy vegetables today?", one per household
  'currentSource',
  // Community leaderboard (WP-17, Leaderboard Strategy v4): a household's opt-in and display name,
  // a community's unlock state and admin override, a month's winners awaiting approval, and the
  // households an operator excluded by hand (the agency, a staff member's family).
  'leaderboardProfile',
  'leaderboardCommunity',
  'leaderboardMonth',
  'leaderboardExclusion',
  // Rapture7 rows 9, 10, 17, 22 (9 Dec 2026): one row per customer holding their nudge choices
  // (reminders muted, "tomorrow's basket" off) and what they have already been shown once (the
  // second-order pop-up, the delivered-offer line). No name, number or flat in it.
  'nudgeState',
  // Rapture7 Build List rows 4 + 5 (9 Dec 2026): reusable bags, refund reasons, on-time at the door.
  //   bagCount       one order's bags: packed, handed over, collected back (id = order id)
  //   bagAdjust      an admin's correction of a household's bag count, with the note why
  //   refundReason   why money (or a replacement) went back on an order, from the reasons list
  //   deliveryTiming when the door code was entered and whether that was by the window's end
  'bagCount',
  'bagAdjust',
  'refundReason',
  'deliveryTiming',
  // Rapture7 WP-7 (9 Dec 2026): an operator's test / not-test mark on an order or a household
  // (lib/test-data.js). Staff numbers and app-review numbers are test without a mark.
  'testMark',
  // Rapture7 WP-6: a customer's consent to the meal planner and tracker (lib/planner-access.js).
  'plannerConsent',
  // Rapture7 WP-9: the reminder design (A/B) a household was placed on.
  'reminderDesign',
  // Rapture7 WP-9: which win-back steps a lapsed household has had, for its last delivery.
  'winBack',
  // Rapture7 WP-13: a farm batch tapped "Harvested" for a morning; a running-late message sent.
  'harvestBatch',
  // Rapture7 WP-14: an item on a 4-week trial, then the keep / reprice / drop decision.
  'itemTrial',
  'lateNotice',
  // 14 Dec 2026: every AI model call (ours and Groq's), one record per IST day (lib/ai-usage.js)
  'aiUsage',
  // 17 Dec 2026: a household's recurring weekly basket — items + chosen weekdays, one per customer
  // (routes/standing-orders.js). No order is placed automatically; the app fills the cart from it.
  'standingOrder',
  // 25 Dec 2026: microgreens admin edits (per-size prices, on-sale, per-community availability, the
  // M3 settings, uploaded green photos) used to live only in memory and reset on every restart /
  // deploy — a genuine data-loss bug. Now written through here (microgreens-admin-store.js).
  'microgreensAdmin',
];

/**
 * Word for word what the operator is told to run. `IF NOT EXISTS`: safe to run twice. Row-level
 * security ON with no policy = nobody but the database owner (the API) can read it — the public
 * REST endpoint Supabase puts in front of every table sees nothing.
 */
export const OPS_SETUP_SQL =
  'CREATE TABLE IF NOT EXISTS "OpsRecord" ("kind" TEXT NOT NULL, "id" TEXT NOT NULL, ' +
  '"data" JSONB NOT NULL DEFAULT \'{}\'::jsonb, ' +
  '"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, ' +
  '"updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, ' +
  'PRIMARY KEY ("kind", "id")); ' +
  'ALTER TABLE "OpsRecord" ENABLE ROW LEVEL SECURITY;';

/** kind → (id → record). Records are plain objects; `id` is always set on them. */
const mem = new Map(OPS_KINDS.map((k) => [k, new Map()]));

/** 'memory' (no database configured), 'ok', or 'missing' (database there, table not created yet). */
let state = persistEnabled ? 'missing' : 'memory';

const isMissingTable = (e) =>
  e?.code === 'P2021' || /table\b.*\bdoes not exist/i.test(String(e?.message || ''));

const delegate = () => {
  const m = /** @type {any} */ (prisma).opsRecord;
  if (!m)
    throw Object.assign(new Error('OpsRecord is not in the generated client.'), { code: 'P2021' });
  return m;
};

const assertKind = (kind) => {
  if (!mem.has(kind)) throw new Error(`ops-store: unknown kind ${kind}`);
};

const clone = (x) => (x == null ? x : JSON.parse(JSON.stringify(x)));

/** Load every record at boot. Never throws: a missing table leaves the store empty and 'missing'. */
export async function loadOps() {
  if (!persistEnabled) return;
  try {
    const rows = await delegate().findMany();
    for (const m of mem.values()) m.clear();
    for (const r of rows) {
      if (!mem.has(r.kind)) continue; // a kind a newer deploy wrote; ignore rather than crash
      mem.get(r.kind).set(r.id, { ...(r.data || {}), id: r.id });
    }
    state = 'ok';
  } catch (e) {
    state = 'missing';
    // eslint-disable-next-line no-console
    console.error(
      '[ops] OpsRecord table unavailable — run OPS_SETUP_SQL (see admin console).',
      e?.message,
    );
  }
}

/** Is the table there NOW? Re-checked when the console asks, so creating it needs no restart. */
export async function opsStatus() {
  if (state === 'missing' && persistEnabled && persistenceOn()) await loadOps();
  return {
    ready: state !== 'missing',
    mode: state,
    sql: state === 'missing' ? OPS_SETUP_SQL : null,
  };
}

/**
 * Is the table there? While it is missing this also nudges a re-check (at most once a minute, in
 * the background), so the owner creating the table takes effect without a restart and without
 * anyone having to open an admin page first. The answer for THIS call is still the current state.
 */
export const opsReady = () => {
  if (state === 'missing') recheckSoon();
  return state !== 'missing';
};

const RECHECK_MS = 60_000;
let lastRecheck = 0;
let rechecking = false;
function recheckSoon() {
  if (!persistEnabled || rechecking || Date.now() - lastRecheck < RECHECK_MS) return;
  lastRecheck = Date.now();
  rechecking = true;
  Promise.resolve()
    .then(() => (persistenceOn() ? loadOps() : null))
    .catch(() => {})
    .finally(() => {
      rechecking = false;
    });
}

/**
 * Keep looking for the table every five minutes while it is missing. Started once at boot; the
 * timer stops itself once the table is found and never holds the process open.
 */
let recheckTimer = null;
export function startOpsRecheck(everyMs = 5 * 60_000) {
  if (!persistEnabled || state !== 'missing' || recheckTimer) return recheckTimer;
  recheckTimer = setInterval(() => {
    if (state !== 'missing') {
      clearInterval(recheckTimer);
      recheckTimer = null;
      return;
    }
    recheckSoon();
  }, everyMs);
  recheckTimer.unref?.();
  return recheckTimer;
}

const setupNeeded = () =>
  fail(
    503,
    'SETUP_NEEDED',
    'This needs a one-time database step before it can save. Run the SQL shown at the top of this page in Supabase.',
    { sql: OPS_SETUP_SQL },
  );

async function writeRow(kind, id, data) {
  if (state === 'memory') return;
  if (!persistenceOn())
    throw fail(503, 'DB_UNAVAILABLE', 'The database is unreachable. Try again shortly.');
  try {
    const { id: _drop, ...body } = data;
    await delegate().upsert({
      where: { kind_id: { kind, id } },
      create: { kind, id, data: body },
      update: { data: body },
    });
    state = 'ok';
  } catch (e) {
    if (isMissingTable(e)) {
      state = 'missing';
      throw setupNeeded();
    }
    throw e;
  }
}

async function deleteRow(kind, id) {
  if (state === 'memory') return;
  if (!persistenceOn())
    throw fail(503, 'DB_UNAVAILABLE', 'The database is unreachable. Try again shortly.');
  try {
    await delegate().deleteMany({ where: { kind, id } });
  } catch (e) {
    if (isMissingTable(e)) {
      state = 'missing';
      throw setupNeeded();
    }
    throw e;
  }
}

/** Records held in memory, per kind — counts only, no copies (review #16). */
export function opsSizes() {
  const out = {};
  for (const [kind, m] of mem) out[kind] = m.size;
  return out;
}

/** Every record of a kind (copies). */
export function listOps(kind) {
  assertKind(kind);
  return [...mem.get(kind).values()].map(clone);
}

/** How many records of a kind match — WITHOUT cloning the table (for hot paths). */
export function countOps(kind, pred) {
  assertKind(kind);
  let n = 0;
  for (const r of mem.get(kind).values()) if (!pred || pred(r)) n += 1;
  return n;
}

/** One record, or null. */
export function getOps(kind, id) {
  assertKind(kind);
  const r = mem.get(kind).get(String(id));
  return r ? clone(r) : null;
}

/**
 * Save a record durably: the database first, then memory. Throws SETUP_NEEDED (503) when the
 * table has not been created, so the console can say exactly what to do.
 * @param {string} kind
 * @param {string} id
 * @param {object} data
 */
export async function putOps(kind, id, data) {
  assertKind(kind);
  const rec = { ...clone(data), id: String(id) };
  if (state === 'missing') {
    // One more look: the owner may have just created it.
    await opsStatus();
    if (state === 'missing') throw setupNeeded();
  }
  await writeRow(kind, String(id), rec);
  mem.get(kind).set(String(id), rec);
  return clone(rec);
}

/**
 * Save without ever failing the caller — for the customer's path. Memory is updated at once; the
 * database write is attempted and, if it fails, logged (the record still counts until a restart).
 */
export function putOpsSoft(kind, id, data) {
  assertKind(kind);
  const rec = { ...clone(data), id: String(id) };
  mem.get(kind).set(String(id), rec);
  // Tracked so the shutdown drain waits for it like any other write (review #15, 21 Nov 2026).
  if (state !== 'memory')
    trackWrite(
      writeRow(kind, String(id), rec).catch((e) =>
        // eslint-disable-next-line no-console
        console.error(`[ops] soft write ${kind}/${id} not saved:`, e?.message || e),
      ),
    );
  return clone(rec);
}

/** Delete durably. Returns true when something was there. */
export async function removeOps(kind, id) {
  assertKind(kind);
  const had = mem.get(kind).has(String(id));
  if (state === 'missing') throw setupNeeded();
  await deleteRow(kind, String(id));
  mem.get(kind).delete(String(id));
  return had;
}

/** Test helper: forget everything. */
export function __resetOps() {
  for (const m of mem.values()) m.clear();
  state = persistEnabled ? 'missing' : 'memory';
}

// ── settings documents, with their defaults ─────────────────────────────────

/** What each settings document holds when nobody has changed it. */
export const SETTINGS_DEFAULTS = {
  growth: {
    // ₹30 to the neighbour who invited, once the new customer's first order is delivered.
    referralEnabled: true,
    referrerRewardPaise: 3000,
    // Optional welcome credit for the person who was invited. Off until the business decides.
    // Both sides get ₹30 (Rapture7 brief, 19 Nov 2026) — the invited neighbour as a welcome credit.
    refereeRewardPaise: 3000,
    // At most this many invite rewards paid to one inviter in an IST calendar month (was fixed at 20).
    referralMonthlyCap: 20,
    // A waitlist community "opens" for planning when this many households are waiting.
    waitlistOpenAt: 20,
    // Ask "How did you hear about us?" before the first order.
    askHeardFrom: true,
    // Accept a neighbour's 10-digit mobile number as the referral code (iPhone has no install link).
    mobileReferral: true,
    // The invited household's first order must be at least this much (before discount) for the
    // rewards to be paid. The approved offer says ₹300 (Build List row 17); 0 = no minimum. Set in
    // the admin — kept at 0 in code so live behaviour changes only when the owner changes it.
    referralMinOrderPaise: 0,
  },
  // The "How did you hear about Fooducia?" question — answers editable in the admin. Keys are what
  // reports group by, so an answer is switched off rather than deleted once it has been used.
  sourceQuestion: {
    required: true,
    options: [
      { key: 'COUNTER', label: 'A Fooducia stall in my community', enabled: true },
      { key: 'WHATSAPP', label: 'The Fooducia WhatsApp channel', enabled: true },
      { key: 'NEIGHBOUR', label: 'A neighbour or friend', enabled: true },
      { key: 'RESIDENT_GROUP', label: 'My residents’ group', enabled: true },
      // Rapture7 WP-11 (item 18).
      { key: 'SOCIAL_AD', label: 'An Instagram or Facebook ad', enabled: true },
      { key: 'OTHER', label: 'Somewhere else', enabled: true },
    ],
  },
  // Rapture7 Build List row 25: "Where do you buy vegetables today?", asked once after a customer
  // registers into their community (lib/current-source.js). Keys are what the report groups by.
  currentSource: {
    enabled: true,
    options: [
      { key: 'COMMUNITY_VENDOR', label: 'The vendor in my community', enabled: true },
      { key: 'VEG_APP', label: 'A vegetable app', enabled: true },
      { key: 'SUPERMARKET', label: 'A supermarket or market', enabled: true },
      { key: 'OTHER', label: 'Somewhere else', enabled: true },
    ],
  },
  // Which tracking events are recorded (all of them unless switched off here).
  tracking: {
    enabled: true,
    disabledEvents: [],
  },
  // The two Home-screen nudges in the app.
  appNudges: {
    countdown: true,
    countdownHours: 12,
    repeatBasket: true,
  },
  // Build list row 30: "about how much a week" for the household, per product. OFF until Praneeth
  // decides launch or after. `weekly` is what ONE adult eats of a product in a week, in the
  // product's own unit (kg, bunch, piece…); a product with no figure shows nothing. The household
  // size itself never leaves the phone (features/household): the app multiplies there.
  quantityGuidance: {
    enabled: false,
    weekly: {},
  },
  // Rapture7 brief, launch offer rules — approved (Build List row 17), but OFF until the owner
  // switches it on in the admin: the owner asked that values are changed there, not forced in code.
  launchOffer: {
    enabled: false,
    // The global window — used for any community without its own launch date below.
    startDate: '2026-12-05',
    endDate: '2027-01-17',
    // Per community: { [communityId]: 'YYYY-MM-DD' } — the offer runs for `windowWeeks` weeks from
    // that community's launch date. A community not listed falls back to the global dates.
    communityStartDates: {},
    windowWeeks: 6,
    firstOrderPct: 5,
    secondOrderWithinDays: 7,
    secondOrderThresholdPaise: 40000,
    secondOrderPct: 10,
    secondOrderCapPaise: 5000,
    secondOrderLowPct: 5,
    // Free greens with the first order: a product and quantity added at ₹0. Off until chosen.
    freeItemEnabled: false,
    freeItemProductId: null,
    freeItemQuantity: 1,
    // How the second-order offer is shown (row 10): a one-time pop-up after the first order, a
    // home-screen banner with the days left, and a line on the "Delivered" push.
    popupEnabled: true,
    bannerEnabled: true,
    deliveredPushEnabled: true,
  },
  // LEGACY: the single 5 PM reminder this replaced (kept so a saved document still reads; nothing
  // sends from it any more). See `cutoffReminders`.
  reminders: {
    enabled: false,
    time: '17:00',
    title: 'Order by 9 PM for tomorrow morning',
    body: 'Harvested overnight, packed at dawn, at your door in the morning.',
  },
  // Cut-off reminders (Build List row 22, 9 Dec 2026): in-app at lunch, evening snack and before
  // dinner, the same for everyone, ON — the owner asked to switch them on at these times. Each slot
  // has its own switch, time and wording in the admin. Keys are fixed (reports group by them).
  cutoffReminders: {
    enabled: true,
    slots: [
      {
        key: 'lunch',
        time: '13:00',
        enabled: true,
        title: 'Tomorrow’s vegetables: order by 9 PM',
        body: 'Harvested overnight, packed at dawn, at your door in the morning.',
      },
      {
        key: 'tea',
        time: '17:00',
        enabled: true,
        title: 'Order by 9 PM for tomorrow morning',
        body: 'Fill your basket now — at your door 7 to 11 AM.',
      },
      {
        key: 'evening',
        time: '20:00',
        enabled: true,
        title: 'One hour left: order by 9 PM',
        body: 'Your vegetables for tomorrow morning, at your door 7 to 11 AM.',
      },
    ],
    // At most this many Fooducia reminder pushes a day per household (server-sent ones).
    maxPerDay: 3,
    // Nothing between these times (IST). A slot set inside them is not sent.
    quietFrom: '21:30',
    quietTo: '07:00',
    // After this many days in a row of reminders with no tap and no order, only `lastOnlySlot`.
    // 0 switches the rule off.
    ignoredDays: 3,
    lastOnlySlot: 'evening',
    // Carry the second-order offer (when the household has one) in each reminder (row 10).
    includeOffer: true,
    // WhatsApp last call — only if no order and no reminder opened that day, only to households
    // that agreed to WhatsApp messages, only once the template env var is set.
    whatsappEnabled: true,
    whatsappTime: '20:30',
    whatsappMaxPerWeek: 2,
    // Minutes after a slot's time it may still go out (a restart at 1:20 PM still sends lunch; at
    // 6 PM it does not).
    graceMinutes: 45,
    // Reminder test A/B (row 11, WP-9) — see lib/reminders.js reminderTest().
    abTestEnabled: false,
    abTestStartedAt: null,
    abWinner: null,
    designBLastCall: true,
  },
  // Rapture7 WP-9 win-back: day 7 in-app, day 14 WhatsApp (template needed), nothing after day 30.
  // Rapture7 WP-14: what the item scorecard's suggested groups are measured against.
  itemScorecard: { targetMarginPct: 25, repeatSharePct: 40, trialWeeks: 4 },
  winBack: {
    enabled: true,
    time: '11:00',
    day7Push: true,
    day7Title: 'Fresh vegetables tomorrow?',
    day7Body:
      'It’s been a week. Order by 9 PM and it’s at your door by 11 AM tomorrow, harvested overnight.',
    day14WhatsApp: true,
  },
  // "Your days" — tomorrow's basket (Build List row 9). The in-app sheet is on; the evening push is
  // off until the owner switches it on.
  tomorrowBasket: {
    enabled: true,
    homeCard: true,
    pushEnabled: false,
    // WP-8: the push for households that chose their mornings (they asked for it).
    pushForChosenDays: true,
    pushTime: '18:30',
  },
  // Counter / capacity numbers the Friday report reads.
  report: {
    capacityKgPerMorning: 100,
    // Rapture7 WP-15: flag a morning at 80% of capacity; alert staff once at 27 orders.
    capacityFlagPct: 80,
    ordersAlertPerMorning: 27,
    // Average kilos per unit for items not sold by the kg (an estimate; editable).
    unitKg: { BUNCH: 0.25, PIECE: 0.5, DOZEN: 0.6, PACK: 0.25 },
  },
  // Community leaderboard (WP-17, 29a–29i). Every number here is the business's to change.
  leaderboard: {
    // Master switch: off hides the board (and its icon) in every community.
    enabled: true,
    // A community's board opens by itself once it reaches this many households (29d).
    unlockAt: 30,
    // What is counted: REGISTERED = households with a saved address in the community (the owner's
    // words, 9 Dec); ORDERING = households with a delivered order in the last 30 days (the
    // strategy document). Shown side by side in the admin either way.
    unlockBasis: 'REGISTERED',
    // Rows shown on each board (the strategy: top 10).
    topN: 10,
    // A household that has not joined: ANONYMOUS shows "A neighbour in Tower C"; OMIT leaves the
    // row out (its place is still counted).
    hiddenRows: 'ANONYMOUS',
    // The tower picture inside a community (29f) and the community-against-community view.
    towerBoard: true,
    compareBoard: true,
    // 29i: free greens for every household that ordered in all four weeks. Proposal, so off.
    rewardEveryone: false,
    // What each place wins (gifts only — no cash, wallet credit or discount). Fooducia decides.
    giftFirst: '',
    giftSecond: '',
    giftThird: '',
  },
  // Rapture7 Build List row 4 (9 Dec 2026): reusable bags. The driver's "bags handed over / bags
  // collected back" at the door, and the packer's count. Optional everywhere; never blocks delivery.
  bags: {
    enabled: true,
    // What the stepper starts at when the packer has not said how many bags went in.
    defaultPerOrder: 1,
  },
  // Rapture7 Build List row 5 (9 Dec 2026): the reasons an operator picks from whenever money (or a
  // replacement) goes back. Keys are what reports group by, so one that has been used is switched
  // off rather than deleted (the admin refuses the deletion). `noteRequired`: a short note is needed.
  refundReasons: {
    options: [
      { key: 'DAMAGED', label: 'Damaged / poor quality', enabled: true },
      { key: 'ITEM_MISSING', label: 'Item missing', enabled: true },
      { key: 'WRONG_ITEM', label: 'Wrong item', enabled: true },
      { key: 'SHORT_WEIGHT', label: 'Short weight', enabled: true },
      { key: 'LATE_DELIVERY', label: 'Late delivery', enabled: true },
      { key: 'CUSTOMER_CANCELLED', label: 'Cancelled by customer', enabled: true },
      { key: 'WE_CANCELLED', label: 'Cancelled by us', enabled: true },
      { key: 'PAYMENT_PROBLEM', label: 'Payment problem', enabled: true },
      { key: 'OTHER', label: 'Other', enabled: true, noteRequired: true },
    ],
  },
  // Rapture7 WP-3: how long after delivery a problem can be reported, and whether a photo is
  // needed. The Terms say 3 hours with a photo; change both together.
  complaints: {
    windowHours: 3,
    photoRequired: true,
  },
  // Rapture7 WP-3: "Hand it to me / Leave at the door" at checkout.
  handover: {
    doorEnabled: true,
  },
  finance: {
    // Estimated income tax on profit, for the "after tax" line. An estimate, not tax advice.
    incomeTaxPct: 25,
  },
  // Rapture7 row 8 (9 Dec 2026): a family meal plan's shopping list counts each child as this
  // share of an adult portion (lib/planner-household.js). 0.3 to 1.
  planner: {
    childPortion: 0.6,
    // WP-6: open the meal planner and tracker to customers (each must accept the consent first).
    // OFF until the owner has the nutritionist review and is ready — see lib/planner-access.js.
    openToCustomers: false,
  },
};

export function getSettings(name) {
  const base = SETTINGS_DEFAULTS[name] || {};
  const saved = getOps('settings', name) || {};
  const { id: _id, ...rest } = saved;
  const out = { ...base, ...rest };
  // WP-11: a source answer list saved before "An Instagram or Facebook ad" existed gets it added
  // (before "Somewhere else"). Once the admin saves the list again (`socialAdOffered`), their list
  // stands as saved, with or without it.
  if (name === 'sourceQuestion' && Array.isArray(rest.options) && !rest.socialAdOffered) {
    const add = base.options.find((o) => o.key === 'SOCIAL_AD');
    if (add && !rest.options.some((o) => o?.key === 'SOCIAL_AD')) {
      const i = rest.options.findIndex((o) => o?.key === 'OTHER');
      const list = [...rest.options];
      list.splice(i < 0 ? list.length : i, 0, { ...add });
      out.options = list;
    }
  }
  return out;
}

export async function saveSettings(name, patch) {
  const next = { ...getSettings(name), ...patch };
  await putOps('settings', name, next);
  return next;
}
