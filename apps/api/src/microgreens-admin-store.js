/**
 * The admin-editable side of the microgreens catalogue (M2) and the subscription settings (M3).
 *
 * The packs, sizes and greens ship as code (data/microgreens-packs.js); this store layers the
 * owner's edits over them — per-size prices, whether a pack is on sale, and which communities it is
 * offered in (R21) — plus the handful of numbers that drive the whole module (lead/cadence/notice
 * days, the skip and pause limits, the capacity caps, R3/R5/R6/R20). It is the authority the
 * customer plan endpoints resolve against, so an owner's price or settings change is what a
 * household then sees and pays.
 *
 * In-memory for phase 1 (durable persistence via the optional-table pattern comes with the rest of
 * the write-behind layer); money is integer paise.
 */
import { DEFAULTS } from './lib/subscription-math.js';
import { PACKS, PACK_BY_ID, GREENS, GREEN_BY_KEY, packView } from './data/microgreens-packs.js';
import { listCommunities } from './store.js';
import { putOpsSoft, listOps, removeOps } from './ops-store.js';

/** M3 settings — the spec's starting values plus the two capacity caps (R20). */
let settings = {
  boxesTotal: DEFAULTS.boxesTotal,
  cadenceDays: DEFAULTS.cadenceDays,
  leadDays: DEFAULTS.leadDays,
  noticeDays: DEFAULTS.noticeDays,
  maxSkipsPerMonth: DEFAULTS.maxSkipsPerMonth,
  maxPauseWeeks: DEFAULTS.maxPauseWeeks,
  capNewPerDay: 10, // most new subscriptions a day; 0 = no limit
  capActive: 100, // most active subscriptions at once; 0 = no limit
  addOnNoMinimum: true, // M11/R15: on a delivery day a subscriber may add veg with no ₹200 minimum
  nonDeliveryWeekdays: [], // R3: weekdays Fooducia never delivers on (0 = Sun … 6 = Sat)
  nonDeliveryDates: [], // R3: specific non-delivery dates (holidays), ISO 'YYYY-MM-DD'
  growDays: 8, // M16: days from sowing to delivery — drives the grower's daily sowing list
};

/** packId -> { prices:{single,couple,family}|null, isActive:bool, communities:string[]|null, image }. */
const overrides = new Map();

/** greenKey -> uploaded photo URL (the real M14a photography the owner adds in admin). */
const greenImages = new Map();

const ov = (id) => overrides.get(id) || {};

/**
 * Durable persistence (25 Dec 2026). `settings`, `overrides` and `greenImages` used to be
 * memory-only, so every API restart or deploy silently reset the owner's prices, availability and
 * photos to defaults — a real data-loss bug even on one server. They now write through to the
 * OpsRecord table (kind 'microgreensAdmin') on the SOFT, retried path — so an admin save is never
 * blocked by the table being momentarily unreachable — and hydrateMicrogreensAdmin() lays them back
 * over the code defaults at boot. Ids: 'settings', 'pack:<packId>', 'green:<greenKey>'.
 */
const MG = 'microgreensAdmin';
const persist = (id, data) => {
  try {
    putOpsSoft(MG, id, data);
  } catch {
    /* persistence must never break an admin edit */
  }
};
const forget = (id) => {
  try {
    removeOps(MG, id)?.catch?.(() => {});
  } catch {
    /* ignore */
  }
};

/** Lay the saved admin edits back over the code defaults. Call once at boot, after loadOps(). */
export function hydrateMicrogreensAdmin() {
  for (const rec of listOps(MG)) {
    const { id, ...data } = rec;
    if (id === 'settings') settings = { ...settings, ...data };
    else if (id.startsWith('pack:')) overrides.set(id.slice(5), data);
    else if (id.startsWith('green:') && data.image) greenImages.set(id.slice(6), data.image);
  }
}

/** The owner's uploaded photo for a green, or null (then the app draws its designed leaf tile). */
export const resolveGreenImage = (key) => greenImages.get(key) ?? null;

/** The owner's pack photos, in order: the override's list wins, then the base's, then the single
 * `image` as a one-item list. Always an array (possibly empty). */
function resolvePackImages(o, base) {
  const raw =
    (o.images && o.images.length ? o.images : null) ??
    (base.images && base.images.length ? base.images : null);
  if (raw && raw.length) return [...raw];
  const single = o.image ?? base.image ?? null;
  return single ? [single] : [];
}

/** A pack with the owner's edits applied, in the same shape as the static catalogue. */
export function resolvedPack(id) {
  const base = PACK_BY_ID[id];
  if (!base) return null;
  const o = ov(id);
  const prices = o.prices || {};
  const images = resolvePackImages(o, base);
  return {
    ...base,
    isActive: o.isActive !== false, // default on
    communities: o.communities ?? null, // null = offered everywhere
    image: o.image ?? base.image ?? images[0] ?? null, // the owner's pack photo (M14a)
    images, // every owner photo, in order (carousel)
    sizes: base.sizes.map((s) => ({ ...s, pricePaise: prices[s.key] ?? s.pricePaise })),
  };
}

/** The customer-facing view of one pack (greens, nutrition, storage, medicine line). */
export function resolvedPackView(id) {
  const p = resolvedPack(id);
  if (!p) return null;
  const v = packView(p);
  // Overlay each green's owner-uploaded photo (the pack's own `image` is already resolved above).
  v.greens = v.greens.map((g) => ({ ...g, image: resolveGreenImage(g.key) ?? g.image ?? null }));
  return v;
}

/** Effective per-size price in paise, for enrollment and change maths. */
export function resolvedPrice(id, sizeKey) {
  const p = resolvedPack(id);
  return p?.sizes.find((s) => s.key === sizeKey)?.pricePaise ?? null;
}

/** The settings object subscription-math/-store read (a copy, so callers cannot mutate it). */
export const effectiveSettings = () => ({ ...settings });

/** The packs a household may subscribe to: active only (R21 community filtering is applied by the
 * customer route once it knows the caller's community). */
export function customerPacks() {
  return PACKS.map((p) => p.id)
    .filter((id) => resolvedPack(id).isActive)
    .map(resolvedPackView);
}

/** Is this pack on sale, and offered in this community? (R21) */
export function packOfferedTo(id, communityId) {
  const p = resolvedPack(id);
  if (!p || !p.isActive) return false;
  if (!p.communities) return true; // offered everywhere
  return !communityId || p.communities.includes(communityId);
}

/** The full admin catalogue: every pack (active or not), every green, the settings, and communities. */
export function adminCatalog() {
  const communities = listCommunities().map((c) => ({ id: c.id, name: c.name }));
  const packs = PACKS.map((p) => {
    const r = resolvedPack(p.id);
    return {
      id: r.id,
      name: r.name,
      summary: r.summary,
      taxRatePct: r.taxRatePct,
      isActive: r.isActive,
      image: r.image, // the owner's pack photo, or null
      images: r.images, // every owner photo, in order
      greensProvisional: !!r.provisional,
      communities: r.communities, // null = everywhere
      sizes: r.sizes.map((s) => ({
        key: s.key,
        label: s.label,
        gramsPerWeek: s.gramsPerWeek,
        pricePaise: s.pricePaise,
      })),
    };
  });
  // The twelve greens, so the owner can add a photo to each (the M14a photography).
  const greens = GREENS.map((g) => ({
    key: g.key,
    name: g.name,
    names: g.names,
    image: resolveGreenImage(g.key),
  }));
  return { packs, greens, settings: effectiveSettings(), communities };
}

const clampInt = (v, min, max, fallback) => {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

/** Edit a pack (M2). Returns the updated admin pack, or null if the pack is unknown. */
export function updatePack(id, patch = {}) {
  const base = PACK_BY_ID[id];
  if (!base) return null;
  const cur = ov(id);
  const next = { ...cur };
  if (patch.isActive != null) next.isActive = !!patch.isActive;
  if (patch.communities !== undefined) {
    next.communities = patch.communities == null ? null : [...new Set(patch.communities)];
  }
  if (patch.prices && typeof patch.prices === 'object') {
    const prices = { ...(cur.prices || {}) };
    for (const s of base.sizes) {
      const p = patch.prices[s.key];
      if (p != null) prices[s.key] = clampInt(p, 0, 100000000, s.pricePaise); // ≤ ₹10,00,000
    }
    next.prices = prices;
  }
  // Multiple photos (carousel). An array replaces the set; [] clears it. The single `image` is kept
  // in step with the first photo so older clients and the admin thumbnail still work.
  if (patch.images !== undefined) {
    const arr = Array.isArray(patch.images) ? patch.images.filter(Boolean).slice(0, 8) : [];
    next.images = arr;
    next.image = arr[0] ?? null;
  }
  if (patch.image !== undefined) {
    next.image = patch.image || null; // '' / null both clear the photo
    // A single-photo edit (no images given) keeps the carousel list in step.
    if (patch.images === undefined) next.images = patch.image ? [patch.image] : [];
  }
  overrides.set(id, next);
  persist(`pack:${id}`, next);
  return adminCatalog().packs.find((p) => p.id === id);
}

/** Set (or clear) a green's photo (M14a). Returns the updated green, or null if the key is unknown. */
export function updateGreen(key, patch = {}) {
  const base = GREEN_BY_KEY[key];
  if (!base) return null;
  if (patch.image) {
    greenImages.set(key, patch.image);
    persist(`green:${key}`, { image: patch.image });
  } else {
    greenImages.delete(key);
    forget(`green:${key}`);
  }
  return { key, name: base.name, names: base.names, image: resolveGreenImage(key) };
}

/** Edit the settings (M3). Each field clamped to a sane range; returns the new settings. */
export function updateSettings(patch = {}) {
  const s = { ...settings };
  if (patch.boxesTotal != null) s.boxesTotal = clampInt(patch.boxesTotal, 1, 12, s.boxesTotal);
  if (patch.cadenceDays != null) s.cadenceDays = clampInt(patch.cadenceDays, 1, 30, s.cadenceDays);
  if (patch.leadDays != null) s.leadDays = clampInt(patch.leadDays, 1, 60, s.leadDays);
  if (patch.noticeDays != null) s.noticeDays = clampInt(patch.noticeDays, 0, 60, s.noticeDays);
  if (patch.maxSkipsPerMonth != null)
    s.maxSkipsPerMonth = clampInt(patch.maxSkipsPerMonth, 0, 4, s.maxSkipsPerMonth);
  if (patch.maxPauseWeeks != null)
    s.maxPauseWeeks = clampInt(patch.maxPauseWeeks, 1, 12, s.maxPauseWeeks);
  if (patch.capNewPerDay != null)
    s.capNewPerDay = clampInt(patch.capNewPerDay, 0, 100000, s.capNewPerDay);
  if (patch.capActive != null) s.capActive = clampInt(patch.capActive, 0, 1000000, s.capActive);
  if (patch.addOnNoMinimum != null) s.addOnNoMinimum = !!patch.addOnNoMinimum;
  if (patch.growDays != null) s.growDays = clampInt(patch.growDays, 1, 30, s.growDays);
  if (Array.isArray(patch.nonDeliveryWeekdays)) {
    s.nonDeliveryWeekdays = [
      ...new Set(patch.nonDeliveryWeekdays.map((d) => Math.round(Number(d)))),
    ].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  }
  if (Array.isArray(patch.nonDeliveryDates)) {
    s.nonDeliveryDates = [...new Set(patch.nonDeliveryDates.map(String))].filter((d) =>
      /^\d{4}-\d{2}-\d{2}$/.test(d),
    );
  }
  settings = s;
  persist('settings', settings);
  return effectiveSettings();
}

/** Test seam: restore defaults between tests. */
export function _reset() {
  overrides.clear();
  greenImages.clear();
  settings = {
    boxesTotal: DEFAULTS.boxesTotal,
    cadenceDays: DEFAULTS.cadenceDays,
    leadDays: DEFAULTS.leadDays,
    noticeDays: DEFAULTS.noticeDays,
    maxSkipsPerMonth: DEFAULTS.maxSkipsPerMonth,
    maxPauseWeeks: DEFAULTS.maxPauseWeeks,
    capNewPerDay: 10,
    capActive: 100,
    addOnNoMinimum: true,
    nonDeliveryWeekdays: [],
    nonDeliveryDates: [],
    growDays: 8,
  };
}
