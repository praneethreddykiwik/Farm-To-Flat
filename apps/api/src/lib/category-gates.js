/**
 * Sections that may only go on sale once their checks are met: dairy (build list row 36) and meat
 * (row 40).
 *
 * The Phase 1 Roadmap puts milk in from week 3 or 4 and meat on hold until a week-6 decision, each
 * only "once its checks are met":
 *   dairy — an FSSAI licence that covers dairy, a chilled chain to the door, a true source line;
 *   meat  — an FSSAI licence from a licensed unit, chilled to the door (4 °C), sourcing stated
 *           honestly, and it pays in rupees after chilled packing.
 *
 * A gated section is shut until every check is ticked in Admin → Catalogue → "Dairy and meat".
 * While it is shut, none of its products can be put on sale, and the catalogue, search, product
 * page and checkout leave them out even if one was on sale before the gate existed (the meat
 * products are hidden today because there is no approval to sell meat; this keeps it that way).
 *
 * Both sections are chilled: the packing sheet flags their lines, and the app never calls them
 * "harvested" — the Roadmap's banned-word list forbids "harvested" for milk or meat.
 *
 * Stored in OpsRecord settings ('categoryGates'), so no database change is needed.
 */
import { getSettings, saveSettings } from '../ops-store.js';

export const GATE_KINDS = {
  DAIRY: {
    label: 'Milk and dairy',
    categoryId: 'cat_dairy',
    categoryName: 'Milk & dairy',
    when: 'From week 3 or 4 of the launch (Phase 1 Roadmap)',
    checks: [
      ['fssai', 'Our FSSAI licence covers dairy'],
      ['chilledChain', 'Chilled from the dairy to the door'],
      ['sourceLine', 'The source line below is true (who supplies it, and where)'],
    ],
  },
  MEAT: {
    label: 'Meat and fish',
    categoryId: 'cat_meat',
    categoryName: 'Meat & fish',
    when: 'Week 6 decision (Phase 1 Roadmap)',
    checks: [
      ['fssai', 'FSSAI licence, and the meat comes from a licensed unit'],
      ['chilledChain', 'Chilled to the door, at 4 °C or below'],
      ['sourcing', 'Where it comes from is stated honestly'],
      ['paysInRupees', 'It pays in rupees after chilled packing'],
    ],
  },
};

const stored = () => getSettings('categoryGates');

/** One gate as the admin sees it: its checks, its source line, and whether it is open. */
export function gateState(kind) {
  const def = GATE_KINDS[kind];
  const saved = stored()[kind] || {};
  const checks = Object.fromEntries(def.checks.map(([k]) => [k, saved.checks?.[k] === true]));
  const sourceLine = String(saved.sourceLine || '').trim();
  const open = def.checks.every(([k]) => checks[k]) && (kind !== 'DAIRY' || sourceLine.length >= 3);
  return {
    kind,
    label: def.label,
    when: def.when,
    categoryId: def.categoryId,
    checks: def.checks.map(([key, label]) => ({ key, label, done: checks[key] })),
    sourceLine,
    open,
    openedAt: open ? saved.openedAt || null : null,
  };
}

/** The gate a category belongs to, or null for ordinary produce. */
export function gateForCategory(categoryId) {
  for (const [kind, def] of Object.entries(GATE_KINDS))
    if (def.categoryId === categoryId) return gateState(kind);
  return null;
}

/** False when the product sits in a gated section whose checks are not all met. */
export const gateAllows = (p) => {
  const g = p && gateForCategory(p.category);
  return !g || g.open;
};

/**
 * Why a product cannot be put on sale, or null if it can.
 * @param {string} categoryId
 * @param {{ isActive?: boolean, availability?: string }} next
 */
export function saleRefusal(categoryId, next) {
  const g = gateForCategory(categoryId);
  if (!g || g.open) return null;
  const onSale = next.availability ? next.availability !== 'HIDDEN' : next.isActive !== false;
  if (!onSale) return null;
  const left = g.checks.filter((c) => !c.done).map((c) => c.label);
  return `${g.label} cannot go on sale yet. Tick its checks first in Catalogue → Dairy and meat${
    left.length ? ` (still open: ${left.join('; ')})` : ''
  }${g.kind === 'DAIRY' && !g.sourceLine ? '; and write the source line' : ''}.`;
}

/** What a customer-facing product carries for a gated (chilled) section. */
export function gateTraits(p) {
  const g = p && gateForCategory(p.category);
  if (!g) return null;
  return { chilled: true, harvested: false, sourceLine: p.farm || g.sourceLine || null };
}

/**
 * Save a gate. Returns the new state. When the save leaves the gate shut, the caller hides
 * whatever in that section is still on sale (see routes/admin/category-gates.js).
 * @param {string} kind
 * @param {{ checks?: Record<string, boolean>, sourceLine?: string }} patch
 */
export async function saveGate(kind, patch) {
  const all = stored();
  const was = gateState(kind);
  const prev = all[kind] || {};
  const next = {
    ...prev,
    checks: { ...(prev.checks || {}), ...(patch.checks || {}) },
    ...(patch.sourceLine !== undefined ? { sourceLine: patch.sourceLine } : {}),
  };
  await saveSettings('categoryGates', { [kind]: next });
  const now = gateState(kind);
  if (now.open && !was.open)
    await saveSettings('categoryGates', {
      [kind]: { ...next, openedAt: new Date().toISOString() },
    });
  return gateState(kind);
}
