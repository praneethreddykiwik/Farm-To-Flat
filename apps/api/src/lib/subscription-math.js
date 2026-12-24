/**
 * Microgreens subscription maths — pure, dateless-of-timezone, and the single source of the rules
 * in Part 2 of the spec (R1–R8). Everything here is a pure function of its inputs so it can be
 * tested by class, not by spot: no clock, no store, no I/O. Dates are ISO day strings 'YYYY-MM-DD'.
 * Money is integer paise.
 */

/** Admin-editable settings (M3) with the spec's starting values. */
export const DEFAULTS = Object.freeze({
  boxesTotal: 4, // boxes per subscription = one month
  cadenceDays: 7, // same weekday, every week
  leadDays: 10, // subscribe → first box (no cut-off, R1)
  noticeDays: 10, // a box within this many days is locked in — delivered (R4)
  maxSkipsPerMonth: 2, // R5
  maxPauseWeeks: 4, // R6
});

/**
 * Box statuses (R28) and the tracker (M12). A box walks the forward flow as the grower/admin marks
 * it; Scheduled is where it starts, Delivered where it ends. Skipped / Moved / Refunded are
 * off-flow outcomes. "Growing" is never stored — it is what a Sown box shows until it is Harvested
 * ("Growing is set by date", M12). Everything here is a pure label/derivation; the store applies it.
 */
export const BOX_STAGE = Object.freeze({
  SCHEDULED: 'Scheduled',
  SOWN: 'Sown',
  HARVESTED: 'Harvested',
  ON_WAY: 'OnWay',
  DELIVERED: 'Delivered',
  SKIPPED: 'Skipped',
  MOVED: 'Moved',
  REFUNDED: 'Refunded',
});

/** The forward path a box is walked along in the tracker (M12), in order. */
export const TRACKER_FLOW = ['Scheduled', 'Sown', 'Harvested', 'OnWay', 'Delivered'];

/** Stored stage -> the words shown to people. 'Growing' is a derived display, never stored. */
export const STAGE_LABELS = Object.freeze({
  Scheduled: 'Scheduled',
  Sown: 'Sown',
  Growing: 'Growing',
  Harvested: 'Harvested',
  OnWay: 'On its way',
  Delivered: 'Delivered',
  Skipped: 'Skipped',
  Moved: 'Moved',
  Refunded: 'Refunded',
});

/** A box not yet delivered, skipped or refunded — i.e. still owed to the household. */
export const PENDING_STAGES = new Set(['Scheduled', 'Sown', 'Harvested', 'OnWay']);

/** The next forward stage in the tracker, or null at the end / for an off-flow stage. */
export const nextStage = (stage) => {
  const i = TRACKER_FLOW.indexOf(stage);
  return i >= 0 && i < TRACKER_FLOW.length - 1 ? TRACKER_FLOW[i + 1] : null;
};

/** Is `stage` reachable from the box's current one by walking the flow forward? (guards a jump). */
export const canAdvanceTo = (from, to) => {
  const a = TRACKER_FLOW.indexOf(from);
  const b = TRACKER_FLOW.indexOf(to);
  return a >= 0 && b > a;
};

/** The label to show for a box: a Sown box that is not yet harvested reads as "Growing" (M12). */
export function displayStage(box) {
  if (box.stage === 'Sown') return 'Growing';
  return STAGE_LABELS[box.stage] || box.stage;
}

const MS_DAY = 86400000;

/** Parse an ISO day to a UTC-midnight epoch; throws on a bad string so callers fail loudly. */
function dayMs(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso));
  if (!m) throw new Error(`Not an ISO day: ${iso}`);
  return Date.UTC(+m[1], +m[2] - 1, +m[3]);
}

/** ISO day string from a UTC-midnight epoch. */
function msDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/** 'YYYY-MM-DD' + n days (n may be negative). */
export const addDays = (iso, n) => msDay(dayMs(iso) + n * MS_DAY);

/** Weekday of an ISO day, 0 = Sunday … 6 = Saturday (UTC, matching the dateless day maths here). */
export const weekdayOf = (iso) => new Date(dayMs(iso)).getUTCDay();

/**
 * Is this a day Fooducia delivers on? (R3) Off-days are the owner's weekly non-delivery weekdays
 * (e.g. [0] = no Sunday deliveries) and any specific non-delivery dates (holidays). Everything else
 * is a delivery day.
 */
export function isDeliveryDay(iso, settings = {}) {
  const offWeekdays = settings.nonDeliveryWeekdays || [];
  const offDates = settings.nonDeliveryDates || [];
  return !offWeekdays.includes(weekdayOf(iso)) && !offDates.includes(iso);
}

/** The first delivery day on or after `iso` (R3: a box that lands on an off-day moves forward). */
export function shiftToDeliveryDay(iso, settings = {}) {
  let d = iso;
  for (let guard = 0; guard < 60 && !isDeliveryDay(d, settings); guard += 1) d = addDays(d, 1);
  return d;
}

/** Whole days from `from` to `to` (to − from); negative if `to` is earlier. */
export const daysBetween = (from, to) => Math.round((dayMs(to) - dayMs(from)) / MS_DAY);

/**
 * The four box dates for a new subscription (R1, R2). First box = startDate + leadDays, then every
 * cadenceDays. No cut-off: the hour of the day never matters, only the day.
 * @returns {{ boxNumber:number, deliveryDate:string }[]}
 */
export function computeSchedule(startDate, settings = {}) {
  const { leadDays, cadenceDays, boxesTotal } = { ...DEFAULTS, ...settings };
  const first = addDays(startDate, leadDays);
  return Array.from({ length: boxesTotal }, (_, i) => ({
    boxNumber: i + 1,
    // Keep the weekly rhythm (cadence from the first box), then nudge any box that lands on a
    // non-delivery day to the next delivery day (R3).
    deliveryDate: shiftToDeliveryDay(addDays(first, i * cadenceDays), settings),
  }));
}

/** One box's share of the month, monthly ÷ boxesTotal, rounded to paise (R7, R8, R13). */
export const perBoxPaise = (pricePaise, settings = {}) =>
  Math.round(pricePaise / { ...DEFAULTS, ...settings }.boxesTotal);

/**
 * Is this box inside the notice window as of `today`? A box due in fewer than noticeDays is locked:
 * it cannot be skipped, changed or refunded — it is delivered (R4). A box already in the past is
 * also locked.
 */
export function isLocked(deliveryDate, today, settings = {}) {
  const { noticeDays } = { ...DEFAULTS, ...settings };
  return daysBetween(today, deliveryDate) < noticeDays;
}

/** The boxes still open to change as of `today` — outside the notice window and not yet handled. */
export function openBoxes(boxes, today, settings = {}) {
  return boxes.filter((b) => b.stage === 'Scheduled' && !isLocked(b.deliveryDate, today, settings));
}

/**
 * Can box `boxNumber` be skipped as of `today`? (R5) — must be outside the notice window and the
 * month's skip allowance (default 2) not yet spent.
 * @returns {{ ok:boolean, code?:string, message?:string }}
 */
export function canSkip(boxes, boxNumber, today, { skipsUsed = 0, ...settings } = {}) {
  const { maxSkipsPerMonth } = { ...DEFAULTS, ...settings };
  const box = boxes.find((b) => b.boxNumber === boxNumber);
  if (!box) return { ok: false, code: 'NOT_FOUND', message: 'No such box.' };
  if (box.stage !== 'Scheduled')
    return { ok: false, code: 'BOX_NOT_OPEN', message: 'That box can no longer change.' };
  if (isLocked(box.deliveryDate, today, settings))
    return {
      ok: false,
      code: 'INSIDE_NOTICE',
      message: `This box is within ${{ ...DEFAULTS, ...settings }.noticeDays} days and is on its way.`,
    };
  if (skipsUsed >= maxSkipsPerMonth)
    return {
      ok: false,
      code: 'SKIP_LIMIT',
      message: `You can skip up to ${maxSkipsPerMonth} boxes a month.`,
    };
  return { ok: true };
}

/**
 * Skip a box: it is not lost — it moves to cadenceDays after the current last box, so the household
 * still gets all its boxes (R5). Returns a NEW boxes array (the input is not mutated).
 */
export function applySkip(boxes, boxNumber, settings = {}) {
  const { cadenceDays } = { ...DEFAULTS, ...settings };
  const lastDate = boxes.reduce(
    (max, b) => (b.deliveryDate > max ? b.deliveryDate : max),
    boxes[0].deliveryDate,
  );
  return boxes
    .map((b) =>
      b.boxNumber === boxNumber
        ? { ...b, deliveryDate: addDays(lastDate, cadenceDays), movedFromSkip: true }
        : { ...b },
    )
    .sort((a, b) =>
      a.deliveryDate < b.deliveryDate
        ? -1
        : a.deliveryDate > b.deliveryDate
          ? 1
          : a.boxNumber - b.boxNumber,
    );
}

/**
 * Cancel maths (R8, R13): boxes inside the notice window are still delivered; boxes outside it are
 * refunded to the Fooducia wallet at monthly ÷ 4 each. Returns the split and the refund total.
 * @returns {{ deliver:object[], refund:object[], refundPaise:number }}
 */
export function cancelPlan(boxes, today, pricePaise, settings = {}) {
  const per = perBoxPaise(pricePaise, settings);
  const scheduled = boxes.filter((b) => b.stage === 'Scheduled');
  const deliver = scheduled.filter((b) => isLocked(b.deliveryDate, today, settings));
  const refund = scheduled.filter((b) => !isLocked(b.deliveryDate, today, settings));
  return { deliver, refund, refundPaise: refund.length * per };
}

/**
 * Resume from a pause (R6): the next box is resumeDate + leadDays (the weekday may change), and the
 * remaining unsown boxes follow at the weekly cadence. `remaining` is how many boxes are still owed.
 * @returns {{ boxNumber:number, deliveryDate:string }[]}
 */
export function resumeSchedule(resumeDate, remaining, startBoxNumber, settings = {}) {
  const { leadDays, cadenceDays } = { ...DEFAULTS, ...settings };
  const first = addDays(resumeDate, leadDays);
  return Array.from({ length: remaining }, (_, i) => ({
    boxNumber: startBoxNumber + i,
    deliveryDate: shiftToDeliveryDay(addDays(first, i * cadenceDays), settings),
  }));
}

/** Renew-by day (R12): next month's first delivery − noticeDays (falls between box 3 and 4). */
export function renewByDate(lastDeliveryDate, settings = {}) {
  const { cadenceDays, noticeDays } = { ...DEFAULTS, ...settings };
  const nextFirst = addDays(lastDeliveryDate, cadenceDays);
  return addDays(nextFirst, -noticeDays);
}
