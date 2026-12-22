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
import { PACKS, PACK_BY_ID, packView } from './data/microgreens-packs.js';
import { listCommunities } from './store.js';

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
};

/** packId -> { prices:{single,couple,family}|null, isActive:bool, communities:string[]|null }. */
const overrides = new Map();

const ov = (id) => overrides.get(id) || {};

/** A pack with the owner's edits applied, in the same shape as the static catalogue. */
export function resolvedPack(id) {
  const base = PACK_BY_ID[id];
  if (!base) return null;
  const o = ov(id);
  const prices = o.prices || {};
  return {
    ...base,
    isActive: o.isActive !== false, // default on
    communities: o.communities ?? null, // null = offered everywhere
    sizes: base.sizes.map((s) => ({ ...s, pricePaise: prices[s.key] ?? s.pricePaise })),
  };
}

/** The customer-facing view of one pack (greens, nutrition, storage, medicine line). */
export function resolvedPackView(id) {
  const p = resolvedPack(id);
  return p && packView(p);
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

/** The full admin catalogue: every pack (active or not), the settings, and the community list. */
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
      greensProvisional: !!r.provisional,
      communities: r.communities, // null = everywhere
      sizes: r.sizes.map((s) => ({ key: s.key, label: s.label, gramsPerWeek: s.gramsPerWeek, pricePaise: s.pricePaise })),
    };
  });
  return { packs, settings: effectiveSettings(), communities };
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
  overrides.set(id, next);
  return adminCatalog().packs.find((p) => p.id === id);
}

/** Edit the settings (M3). Each field clamped to a sane range; returns the new settings. */
export function updateSettings(patch = {}) {
  const s = { ...settings };
  if (patch.boxesTotal != null) s.boxesTotal = clampInt(patch.boxesTotal, 1, 12, s.boxesTotal);
  if (patch.cadenceDays != null) s.cadenceDays = clampInt(patch.cadenceDays, 1, 30, s.cadenceDays);
  if (patch.leadDays != null) s.leadDays = clampInt(patch.leadDays, 1, 60, s.leadDays);
  if (patch.noticeDays != null) s.noticeDays = clampInt(patch.noticeDays, 0, 60, s.noticeDays);
  if (patch.maxSkipsPerMonth != null) s.maxSkipsPerMonth = clampInt(patch.maxSkipsPerMonth, 0, 4, s.maxSkipsPerMonth);
  if (patch.maxPauseWeeks != null) s.maxPauseWeeks = clampInt(patch.maxPauseWeeks, 1, 12, s.maxPauseWeeks);
  if (patch.capNewPerDay != null) s.capNewPerDay = clampInt(patch.capNewPerDay, 0, 100000, s.capNewPerDay);
  if (patch.capActive != null) s.capActive = clampInt(patch.capActive, 0, 1000000, s.capActive);
  settings = s;
  return effectiveSettings();
}

/** Test seam: restore defaults between tests. */
export function _reset() {
  overrides.clear();
  settings = {
    boxesTotal: DEFAULTS.boxesTotal, cadenceDays: DEFAULTS.cadenceDays, leadDays: DEFAULTS.leadDays,
    noticeDays: DEFAULTS.noticeDays, maxSkipsPerMonth: DEFAULTS.maxSkipsPerMonth,
    maxPauseWeeks: DEFAULTS.maxPauseWeeks, capNewPerDay: 10, capActive: 100,
  };
}
