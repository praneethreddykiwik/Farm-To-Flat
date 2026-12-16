/**
 * Procurement — the buy list. Aggregates every open order's line items by product so the operator
 * knows exactly how much to procure for a delivery run: ordered quantity, a per-item buffer
 * (spoilage/trim/short-weight headroom, editable), the rounded-up quantity to actually buy, and the
 * cost of buying it. Grouped by category, summarised by farm/source, exportable as a purchase CSV.
 *
 *   GET  /admin/procurement?date=&window=&status=&bufferPct=   buy list (bufferPct overrides for the run)
 *   GET  /admin/procurement/export.csv?...                     purchase CSV
 *   POST /admin/procurement/mark  { productId, date?, procured } mark a line bought (shared checklist)
 *
 * "Open" = orders that still need buying for. Default CONFIRMED + PACKING; filter to a delivery date
 * to build one run's list. Operator-only (uses cost).
 */
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../http.js';
import { validateBody } from '../../validate.js';
import {
  decideProcurementCost,
  getProcurementRecord,
  getProcurementSettings,
  getProduct,
  isProcured,
  listCategories,
  listCommunities,
  listOrders,
  listProcurementRecords,
  setProcured,
  submitProcurementCost,
  updateProcurementSettings,
} from '../../store.js';
import { planProcurement } from '../../lib/procure.js';
import { notifyBufferExceeded } from '../../lib/staff-notify.js';
import { money, formatINR } from '../../lib/money.js';
import { csvEscape } from '../../lib/csv.js';
import { todayISO } from '../../lib/dates.js';
import { LEGACY_WINDOWS, communityWindows } from '../../lib/windows.js';
import {
  CSV_HEADERS,
  LANGS,
  RUN_DETAILS,
  SHEET_NAMES,
  YES,
  categoryName,
  productName,
  unitLabel,
} from '../../lib/i18n.js';
import { buildWorkbook, rupees, sendWorkbook } from '../../lib/xlsx.js';

export const adminProcurementRouter = Router();

const DEFAULT_STATUSES = ['CONFIRMED', 'PACKING'];

// The shared "already bought" checklist lives in the ops table (store.js isProcured/setProcured),
// so it survives a deploy.
// The 'already bought' checklist is keyed per run, and 'all' is its own bucket.
const dateKeyOf = (query) => query.date || 'all';

/** "OUT_FOR_DELIVERY" → "Out for delivery": a stored code as words, for a sheet people read. */
const inWords = (code) =>
  String(code)
    .replace(/[_-]+/g, ' ')
    .toLowerCase()
    .replace(/^./, (c) => c.toUpperCase());

/** "EVENING" → "Evening", "LATE_NIGHT" → "Late night": a window key as words, for a slot no
 *  community lists any more (its own label went with it). */
const retiredWindowName = (key) => LEGACY_WINDOWS.find((w) => w.key === key)?.label || inWords(key);

function collect(query) {
  const statuses = query.status ? String(query.status).split(',') : DEFAULT_STATUSES;
  const orders = listOrders().filter((o) => {
    if (!statuses.includes(o.status)) return false;
    // 'all' is the explicit opt-in to every date at once. See resolveDate below for why that has
    // to be asked for rather than inherited.
    if (query.date && query.date !== 'all' && o.deliveryDate !== query.date) return false;
    if (query.window && o.window !== query.window) return false;
    if (query.communityId && o.address?.communityId !== query.communityId) return false;
    return true;
  });

  const agg = new Map();
  for (const o of orders) {
    for (const it of o.items) {
      const cur = agg.get(it.productId) || {
        productId: it.productId,
        name: it.name,
        unit: it.unit,
        categoryId: it.categoryId,
        qty: 0,
        orders: new Set(),
      };
      cur.qty += Number(it.quantity);
      cur.orders.add(o.id);
      agg.set(it.productId, cur);
    }
  }
  return { orders, agg, statuses };
}

/** Turn one aggregated product into a full procurement line (buffer, round-up, cost, checked state). */
function toLine(a, { override, dateKey }) {
  const product = getProduct(a.productId);
  const bufferPct = override != null ? override : (product?.bufferPct ?? 10);
  const unitCost = product?.costPaise ?? 0;
  const plan = planProcurement(a.qty, bufferPct, a.unit);
  const procureCost = Math.round(plan.procureQty * unitCost);
  // Actual-cost record (if procurement has entered what they paid) drives the approval state.
  const rec = getProcurementRecord(a.productId, dateKey);
  return {
    productId: a.productId,
    name: a.name,
    unit: a.unit,
    categoryId: a.categoryId,
    farm: product?.farm || '—',
    orders: a.orders.size,
    requiredQty: plan.requiredQty.toFixed(3),
    bufferPct,
    bufferQty: plan.bufferQty.toFixed(3),
    procureQty: plan.procureQty.toFixed(3),
    unitCostPaise: money(unitCost),
    procureCostPaise: money(procureCost),
    // cost-buffer approval: null until procurement enters the price actually paid
    actualCostPaise: rec ? money(rec.actualCostPaise) : null,
    variancePct: rec ? rec.variancePct : null,
    approvalStatus: rec ? rec.status : null, // AUTO_APPROVED | NEEDS_APPROVAL | APPROVED | REJECTED
    procured: isProcured(dateKey, a.productId),
    _procureCost: procureCost,
  };
}

/**
 * Which delivery date this buy list is for.
 *
 * A buy list is per RUN. Defaulting to every date at once summed orders from every delivery day
 * that still had an open order — on live data that was 28 orders across 13 dates going back three
 * weeks, against 3 orders for the actual next run. An operator who trusted the default would have
 * bought roughly nine times the vegetables needed, and the number looked perfectly plausible.
 *
 * So the default is the next run with something to buy for: the earliest delivery date that has
 * not passed. Every date at once is still available, but it has to be asked for by name.
 *
 * @param {any} query
 * @param {string[]} available every delivery date with open orders, ascending
 * @param {string} [today] injectable so the test does not depend on the clock
 */
export function resolveDate(query, available, today = todayISO()) {
  if (query.date === 'all') return 'all';
  if (query.date) return query.date;
  return available.find((d) => d >= today) || available[available.length - 1] || today;
}

/**
 * Category, then name. A line whose product has no category (deleted, or never given one) sorts
 * first instead of throwing — `undefined.localeCompare` turned the whole export into an error page.
 */
const byCategoryThenName = (a, b) =>
  String(a.categoryId || '').localeCompare(String(b.categoryId || '')) ||
  String(a.name || '').localeCompare(String(b.name || ''));

/**
 * The run a price or a decision belongs to when the request names no date: the SAME run GET
 * /procurement shows when it is asked for none (resolveDate over every date with an open order).
 *
 * The buyer's screen in the app loads the list without a date and posts the price without one.
 * The list was for the next run; the price was judged against every open order on every date and
 * filed under "all" — so the variance, and with it auto-approve or "needs approval", came from a
 * different quantity than the one on screen, and the price vanished from the list on the next
 * refresh (sweep 8 Dec 2026).
 */
function runDateFor(asked) {
  const everyDate = [...new Set(collect({ date: 'all' }).orders.map((o) => o.deliveryDate))].sort();
  return resolveDate({ date: asked }, everyDate);
}

/** run-level buffer override, 0..100, or null */
function overrideOf(query) {
  if (query.bufferPct == null || query.bufferPct === '') return null;
  const n = Number(query.bufferPct);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
}

adminProcurementRouter.get(
  '/procurement',
  asyncHandler(async (req, res) => {
    // Every delivery date that has an open order, independent of the filters — both to pick the
    // default from and to populate the date chips, which otherwise collapse to the one date already
    // selected (the same trap the communities/windows comment below describes).
    const everyDate = [
      ...new Set(collect({ ...req.query, date: 'all' }).orders.map((o) => o.deliveryDate)),
    ].sort();
    const date = resolveDate(req.query, everyDate);
    const query = { ...req.query, date };
    const { orders, agg, statuses } = collect(query);
    const categories = listCategories();
    const dateKey = dateKeyOf(query);
    const override = overrideOf(req.query);
    const lines = [...agg.values()].map((a) => toLine(a, { override, dateKey }));

    const byCategory = categories
      .map((c) => ({
        categoryId: c.id,
        name: c.name,
        tint: c.tint,
        items: lines
          .filter((l) => l.categoryId === c.id)
          .sort((a, b) => a.name.localeCompare(b.name)),
      }))
      .filter((g) => g.items.length > 0)
      .map((g) => ({
        ...g,
        subtotalPaise: money(g.items.reduce((s, i) => s + i._procureCost, 0)),
      }));

    const farmMap = new Map();
    for (const l of lines) {
      const cur = farmMap.get(l.farm) || { farm: l.farm, items: 0, cost: 0 };
      cur.items += 1;
      cur.cost += l._procureCost;
      farmMap.set(l.farm, cur);
    }
    const bySource = [...farmMap.values()]
      .map((f) => ({ farm: f.farm, items: f.items, procureCostPaise: money(f.cost) }))
      .sort((a, b) => Number(b.procureCostPaise) - Number(a.procureCostPaise));

    const totalCost = lines.reduce((s, l) => s + l._procureCost, 0);
    const dates = everyDate;
    // The filter options come from the CONFIGURATION, not from the rows the current filters left
    // behind. Deriving them from the rows meant the lists shrank as you used them: a community with
    // no open orders was simply absent, and — worse — picking Evening rebuilt the slot list from
    // evening-only rows, so Morning vanished and there was no way back to it without reloading.
    // `allOrders` below only ever neutralised `communityId`, so `date` and `window` still narrowed
    // both lists. Options are now fixed; the counts beside them are what varies.
    const { orders: allOrders } = collect({
      ...query,
      communityId: undefined,
      window: undefined,
      date: 'all',
    });
    const covered = new Set(allOrders.map((o) => o.address?.communityId).filter(Boolean));
    const all = listCommunities();
    const communities = all
      // Retired communities stay listed only while they still have orders to buy for.
      .filter((c) => c.isActive !== false || covered.has(c.id))
      .map((c) => ({ id: c.id, name: c.name }))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    // Windows are per-community and operator-defined, so the list is the union of every community's
    // configured windows, labelled from the community that owns them so it reads "Afternoon", not
    // "AFTERNOON". A slot with no orders today is still offered — picking it says "nothing here",
    // which is an answer, and keeps the other slots reachable.
    const labelFor = new Map();
    for (const c of all) for (const w of communityWindows(c)) labelFor.set(w.key, w.label);
    // A window an order still references but no community configures any more (renamed or removed)
    // must stay selectable, or that order's items become unbuyable through the filter.
    // It is named in words, and as what it is. It used to be listed by its raw key — "EVENING"
    // beside "Morning" — which read as a slot the Communities page had lost (tracker 4 Dec 2026,
    // #23), when it is a slot that was removed while orders placed against it are still open.
    for (const o of allOrders)
      if (o.window && !labelFor.has(o.window))
        labelFor.set(o.window, `${retiredWindowName(o.window)} (no longer offered)`);
    const windows = [...labelFor.entries()]
      .map(([key, label]) => ({ key, label }))
      .sort((a, b) => String(a.label).localeCompare(String(b.label)));

    res.json({
      generatedAt: new Date().toISOString(),
      filters: {
        statuses,
        date: date === 'all' ? 'all' : date,
        window: req.query.window || null,
        communityId: req.query.communityId || null,
        bufferOverride: override,
      },
      dates,
      communities,
      windows,
      orderCount: orders.length,
      skuCount: lines.length,
      procuredCount: lines.filter((l) => l.procured).length,
      settings: getProcurementSettings(),
      needsApprovalCount: lines.filter((l) => l.approvalStatus === 'NEEDS_APPROVAL').length,
      totalProcureCostPaise: money(totalCost),
      byCategory: byCategory.map((g) => ({
        ...g,
        items: g.items.map(({ _procureCost, ...rest }) => rest),
      })),
      bySource,
    });
  }),
);

adminProcurementRouter.post(
  '/procurement/mark',
  validateBody(
    z.object({ productId: z.string().min(1), date: z.string().optional(), procured: z.boolean() }),
  ),
  asyncHandler(async (req, res) => {
    setProcured(req.body.date || 'all', req.body.productId, req.body.procured);
    res.json({ ok: true, productId: req.body.productId, procured: req.body.procured });
  }),
);

// ── cost-buffer settings (admin) ────────────────────────────────────────────
adminProcurementRouter.get(
  '/procurement/settings',
  asyncHandler(async (_req, res) => {
    res.json({ settings: getProcurementSettings() });
  }),
);

adminProcurementRouter.patch(
  '/procurement/settings',
  validateBody(
    z.object({
      costBufferPct: z.number().min(0).max(100).optional(),
      autoApprove: z.boolean().optional(),
    }),
  ),
  asyncHandler(async (req, res) => {
    res.json({ settings: await updateProcurementSettings(req.body) });
  }),
);

// Procurement enters the price actually paid for a line. Server auto-approves within the buffer,
// otherwise marks it as needing admin approval, and returns the decision.
adminProcurementRouter.post(
  '/procurement/cost',
  validateBody(
    z.object({
      productId: z.string().min(1),
      date: z.string().optional(),
      actualCostPaise: z.number().int().nonnegative(),
      // The run-level buffer the list was showing, if one was set — so the price is judged
      // against the estimate the buyer was looking at. Same bounds as the list's own override.
      bufferPct: z.number().min(0).max(100).optional(),
    }),
  ),
  asyncHandler(async (req, res) => {
    const product = getProduct(req.body.productId);
    if (!product)
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Unknown product.' } });
    // No date sent means the run on screen, not every date at once — see runDateFor.
    const date = runDateFor(req.body.date);
    const dateKey = dateKeyOf({ date });
    // The same price for the same line, sent again (a double tap, a retry): the record stands.
    // It used to be rebuilt — which threw away an admin's Approve or Reject and pushed "buffer
    // exceeded" to every admin a second time.
    const stored = getProcurementRecord(req.body.productId, dateKey);
    if (stored && Number(stored.actualCostPaise) === req.body.actualCostPaise)
      return res.json({ record: stored, unchanged: true });
    // Re-derive the estimate for this line from the current open orders, so it can't be spoofed.
    const { agg } = collect({ date });
    const a = agg.get(req.body.productId);
    const override = req.body.bufferPct ?? overrideOf(req.query);
    const line = a ? toLine(a, { override, dateKey }) : null;
    const estCostPaise = line ? Number(line.procureCostPaise) : Math.round(product.costPaise ?? 0);
    const record = submitProcurementCost({
      productId: req.body.productId,
      dateKey,
      estCostPaise,
      actualCostPaise: req.body.actualCostPaise,
    });
    // If the paid price broke the buffer, ping every admin right away with the exact jump so they can
    // accept or reject without watching the console. Fire-and-forget — never blocks the response.
    notifyBufferExceeded(record, product.name);
    res.status(201).json({ record });
  }),
);

// Everything currently waiting on the admin, newest first.
adminProcurementRouter.get(
  '/procurement/approvals',
  asyncHandler(async (req, res) => {
    const records = listProcurementRecords(req.query.date ? String(req.query.date) : undefined)
      .filter((r) => r.status === 'NEEDS_APPROVAL')
      .map((r) => {
        const p = getProduct(r.productId);
        return {
          ...r,
          estCostPaise: money(r.estCostPaise),
          actualCostPaise: money(r.actualCostPaise),
          name: p?.name || r.productId,
          unit: p?.unit || null,
        };
      })
      .sort((a, b) => (a.submittedAt < b.submittedAt ? 1 : -1));
    res.json({ approvals: records, count: records.length });
  }),
);

/**
 * Which cost record a decision is about. The date sent, when one is; otherwise the run the list
 * shows (as POST /cost files it). The console's approvals list sends no date and may be answering
 * an earlier run — or a price filed under "all" before 8 Dec 2026 — so failing that, it is the
 * product's price still waiting on a decision, newest first.
 */
function recordKeyFor(productId, asked) {
  if (asked) return asked;
  const run = dateKeyOf({ date: runDateFor() });
  if (getProcurementRecord(productId, run)) return run;
  const waiting = listProcurementRecords()
    .filter((r) => r.productId === productId && r.status === 'NEEDS_APPROVAL')
    .sort((a, b) => (a.submittedAt < b.submittedAt ? 1 : -1))[0];
  return waiting?.dateKey || run;
}

adminProcurementRouter.post(
  '/procurement/approve',
  validateBody(
    z.object({
      productId: z.string().min(1),
      date: z.string().optional(),
      decision: z.enum(['APPROVE', 'REJECT']),
    }),
  ),
  asyncHandler(async (req, res) => {
    const record = decideProcurementCost({
      productId: req.body.productId,
      dateKey: recordKeyFor(req.body.productId, req.body.date),
      decision: req.body.decision,
    });
    if (!record)
      return res
        .status(404)
        .json({ error: { code: 'NOT_FOUND', message: 'No submitted cost for that line.' } });
    res.json({ record });
  }),
);

adminProcurementRouter.get(
  '/procurement/export.csv',
  asyncHandler(async (req, res) => {
    const lang = LANGS.includes(String(req.query.lang)) ? String(req.query.lang) : 'en';
    const everyDate = [
      ...new Set(collect({ ...req.query, date: 'all' }).orders.map((o) => o.deliveryDate)),
    ].sort();
    const query = { ...req.query, date: resolveDate(req.query, everyDate) };
    const { agg } = collect(query);
    const categories = listCategories();
    const catEnglish = (id) => categories.find((c) => c.id === id)?.name || id;
    const dateKey = dateKeyOf(query);
    const override = overrideOf(req.query);
    const lines = [...agg.values()]
      .map((a) => toLine(a, { override, dateKey }))
      .sort(byCategoryThenName);
    const esc = csvEscape; // shared, formula-injection safe
    const rows = lines.map((l) => {
      const product = getProduct(l.productId);
      return [
        categoryName(l.categoryId, catEnglish(l.categoryId), lang),
        product ? productName(product, lang) : l.name,
        l.farm,
        l.orders,
        l.requiredQty,
        unitLabel(l.unit, lang),
        l.bufferPct,
        l.procureQty,
        formatINR(l.procureCostPaise),
        l.procured ? YES[lang] : '',
      ];
    });
    // UTF-8 BOM so Excel opens Devanagari / Telugu correctly
    const csv = '﻿' + [CSV_HEADERS[lang], ...rows].map((r) => r.map(esc).join(',')).join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    // The filename date is whitelisted to ISO (never the raw query param, which could carry a
    // quote and tack extra Content-Disposition parameters on).
    const fileDay = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || ''))
      ? req.query.date
      : todayISO();
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="f2f-procurement-${lang}-${fileDay}.csv"`,
    );
    res.send(csv);
  }),
);

/**
 * The purchase list as a real spreadsheet.
 *
 * Replaces the CSV the buyer used to get: Excel mangles CSV numbers, Telugu and Hindi only survive
 * with a BOM, and a CSV shared to WhatsApp arrives as unreadable text instead of a file. This is a
 * genuine .xlsx — typed cells, a frozen filterable header, money that sums.
 *
 * Every filter the screen offers is honoured (date, window, community, status, buffer override) and
 * the active filters are written into a second sheet, so a list forwarded to the market cannot be
 * mistaken for a different day's or a different community's run.
 */
adminProcurementRouter.get(
  '/procurement/export.xlsx',
  asyncHandler(async (req, res) => {
    const lang = LANGS.includes(String(req.query.lang)) ? String(req.query.lang) : 'en';
    const everyDate = [
      ...new Set(collect({ ...req.query, date: 'all' }).orders.map((o) => o.deliveryDate)),
    ].sort();
    const query = { ...req.query, date: resolveDate(req.query, everyDate) };
    const { agg, orders, statuses } = collect(query);
    const categories = listCategories();
    const catEnglish = (id) => categories.find((c) => c.id === id)?.name || id;
    const dateKey = dateKeyOf(query);
    const override = overrideOf(req.query);
    const lines = [...agg.values()]
      .map((a) => toLine(a, { override, dateKey }))
      .sort(byCategoryThenName);

    const H = CSV_HEADERS[lang];
    const rows = lines.map((l) => {
      const product = getProduct(l.productId);
      return {
        category: categoryName(l.categoryId, catEnglish(l.categoryId), lang),
        product: product ? productName(product, lang) : l.name,
        farm: l.farm,
        orders: Number(l.orders),
        required: Number(l.requiredQty),
        unit: unitLabel(l.unit, lang),
        buffer: Number(l.bufferPct),
        procure: Number(l.procureQty),
        cost: rupees(l.procureCostPaise),
        bought: l.procured ? YES[lang] : '',
      };
    });

    const R = RUN_DETAILS[lang];
    // The community by its NAME. This read `address.community`, a field orders do not have (it is
    // `communityName`), so the sheet printed the id.
    const everyCommunity = listCommunities();
    const communityName = req.query.communityId
      ? everyCommunity.find((c) => c.id === req.query.communityId)?.name ||
        orders.find((o) => o.address?.communityId === req.query.communityId)?.address
          ?.communityName ||
        String(req.query.communityId)
      : R.allCommunities;
    // The window by the name a community gives it; one no community offers any more, in words.
    const windowLabels = new Map();
    for (const c of everyCommunity)
      for (const w of communityWindows(c)) windowLabels.set(w.key, w.label);
    const windowName = req.query.window
      ? windowLabels.get(String(req.query.window)) || retiredWindowName(req.query.window)
      : R.allWindows;

    const buf = await buildWorkbook(
      [
        {
          name: SHEET_NAMES[lang].list,
          columns: [
            { header: H[0], key: 'category', width: 18 },
            { header: H[1], key: 'product', width: 26 },
            { header: H[2], key: 'farm', width: 20 },
            { header: H[3], key: 'orders', width: 10 },
            { header: H[4], key: 'required', width: 12, qty: true },
            { header: H[5], key: 'unit', width: 10 },
            { header: H[6], key: 'buffer', width: 10 },
            { header: H[7], key: 'procure', width: 13, qty: true },
            { header: H[8], key: 'cost', width: 18, money: true },
            { header: H[9], key: 'bought', width: 10 },
          ],
          rows,
        },
        {
          name: SHEET_NAMES[lang].run,
          // Two columns of metadata — a filter here offers buttons that do nothing worth doing.
          filter: false,
          columns: [
            { header: R.field, key: 'k', width: 24 },
            { header: R.value, key: 'v', width: 40 },
          ],
          rows: [
            // When it was made, as the clock in India read it (this was a UTC timestamp).
            {
              k: R.generated,
              v: `${new Date().toLocaleString('en-IN', {
                timeZone: 'Asia/Kolkata',
                day: 'numeric',
                month: 'short',
                year: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
              })} IST`,
            },
            // The day the list is actually FOR. With no date asked for, the list is narrowed to
            // the next run above — and this row went on saying "All open days".
            { k: R.deliveryDay, v: query.date === 'all' ? R.allDays : query.date },
            { k: R.window, v: windowName },
            { k: R.community, v: communityName },
            { k: R.statuses, v: statuses.map(inWords).join(', ') },
            { k: R.bufferOverride, v: override == null ? R.perProduct : `${override}%` },
            { k: R.ordersCovered, v: orders.length },
            { k: R.distinctProducts, v: lines.length },
            { k: R.estimatedCost, v: rupees(lines.reduce((t, l) => t + l._procureCost, 0)) },
          ],
        },
      ],
      { title: R.title },
    );

    // Named for the run it holds — the resolved date, as the sheet now says inside.
    const stamp = query.date === 'all' ? todayISO() : query.date;
    const scope = req.query.communityId
      ? `-${String(req.query.communityId).replace(/[^a-z0-9]/gi, '')}`
      : '';
    sendWorkbook(res, buf, `f2f-purchase-list-${lang}-${stamp}${scope}.xlsx`);
  }),
);
