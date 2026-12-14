/**
 * Admin catalog management. Operator-only — returns cost + margin (never sent to customers).
 *   GET    /admin/products                list (with cost/margin), plus categories
 *   POST   /admin/products                create
 *   PATCH  /admin/products/:id            edit any field incl. pricePaise / costPaise
 *   DELETE /admin/products/:id            remove
 *   GET    /admin/categories              category list
 *   POST   /admin/products/suggest-names   Hindi + Telugu name suggestions for an English name
 *
 * What the app's product page says about a product (its story, how to keep it, a recipe):
 *   GET    /admin/products/:id/knowledge           the saved text, the built-in text, and a preview
 *   POST   /admin/products/:id/knowledge/preview   what the app would show for an unsaved draft
 *   PUT    /admin/products/:id/knowledge           save — refused if the wording breaks the food rules
 *   DELETE /admin/products/:id/knowledge           back to the built-in text
 */
import { Router } from 'express';
import { GATE_KINDS, gateState, saleRefusal, saveGate } from '../../lib/category-gates.js';
import { z } from 'zod';
import { asyncHandler, fail } from '../../http.js';
import { validateBody } from '../../validate.js';
import { categoryPublic, productAdmin } from '../../serialize.js';
import {
  createCategory,
  createProduct,
  deleteProduct,
  getProduct,
  listCategories,
  listProducts,
  updateProduct,
} from '../../store.js';
import {
  allowedImageTypes,
  storageEnabled,
  uploadProductImage,
  assertRealImage,
} from '../../lib/storage.js';
import { examplesFromCatalog, suggestProductNames } from '../../lib/suggest-names.js';
import { withAi } from '../../lib/ai-usage.js';
import {
  autoReferenceFor,
  builtInKnowledgeFor,
  checkKnowledgeDraft,
  clearKnowledgeOverride,
  getKnowledgeOverride,
  knowledgeFor,
  knowledgeTableReady,
  normaliseKnowledgeDraft,
  referenceFoods,
  setKnowledgeOverride,
  setKnowledgeTableReady,
  STORY_MAX_WORDS,
  STORY_PHRASES,
} from '../../lib/knowledge.js';
import {
  deleteProductKnowledge,
  productKnowledgeTableExists,
  saveProductKnowledge,
} from '../../persistence.js';
import { recordAction } from '../../lib/audit.js';
import { findProduct, parseStorySheet } from '../../lib/story-import.js';

export const adminProductsRouter = Router();

/** @type {[string, ...string[]]} */
const UNITS = ['KG', 'BUNCH', 'PIECE', 'DOZEN', 'PACK'];
const paise = z.number().int().nonnegative();

const CreateProduct = z.object({
  name: z.string().min(1).max(80),
  category: z.string().min(1),
  aliases: z.array(z.string().max(60)).max(12).optional(),
  unit: z.enum(UNITS),
  increment: z.string().regex(/^\d+(\.\d+)?$/),
  pricePaise: paise,
  costPaise: paise.optional(),
  bufferPct: z.number().min(0).max(100).optional(),
  dailyCap: z.number().int().positive().max(100000),
  farm: z.string().max(80).optional(),
  image: z.string().url().nullable().optional(),
  variableWeight: z.boolean().optional(),
  diet: z.enum(['VEG', 'NONVEG']).optional(),
  isSeasonal: z.boolean().optional(),
  isActive: z.boolean().optional(),
  availability: z.enum(['AVAILABLE', 'SOLD_OUT', 'HIDDEN']).optional(),
});

/** Availability drives the public catalog: HIDDEN is filtered out (isActive false). */
function syncAvailability(body) {
  if (body.availability) body.isActive = body.availability !== 'HIDDEN';
  else if (body.isActive === false) body.availability = 'HIDDEN';
  else if (body.isActive === true) body.availability = 'AVAILABLE';
  return body;
}

const UpdateProduct = CreateProduct.partial();

adminProductsRouter.get(
  '/products',
  asyncHandler(async (_req, res) => {
    res.json({
      products: listProducts().map(productAdmin),
      categories: listCategories()
        .sort((a, b) => a.order - b.order)
        .map(categoryPublic),
    });
  }),
);

adminProductsRouter.post(
  '/products',
  validateBody(CreateProduct),
  asyncHandler(async (req, res) => {
    const cats = listCategories();
    if (!cats.find((c) => c.id === req.body.category))
      throw fail(422, 'VALIDATION', 'Unknown category.');
    const body = syncAvailability(req.body);
    // A new dairy or meat item starts hidden while its section's checks are not met, rather than
    // being refused: the team can prepare the items before the section opens.
    if (saleRefusal(body.category, body))
      Object.assign(body, { isActive: false, availability: 'HIDDEN' });
    const product = createProduct(body);
    res.status(201).json({ product: productAdmin(product) });
  }),
);

adminProductsRouter.patch(
  '/products/:id',
  validateBody(UpdateProduct),
  asyncHandler(async (req, res) => {
    if (!getProduct(req.params.id)) throw fail(404, 'NOT_FOUND', 'Product not found');
    if (req.body.category && !listCategories().find((c) => c.id === req.body.category))
      throw fail(422, 'VALIDATION', 'Unknown category.');
    const body = syncAvailability(req.body);
    const current = getProduct(req.params.id);
    const refusal = saleRefusal(body.category || current.category, {
      isActive: body.isActive ?? current.isActive,
      availability: body.availability ?? current.availability,
    });
    if (refusal) throw fail(409, 'SECTION_NOT_OPEN', refusal);
    const product = updateProduct(req.params.id, body);
    res.json({ product: productAdmin(product) });
  }),
);

adminProductsRouter.delete(
  '/products/:id',
  asyncHandler(async (req, res) => {
    if (!deleteProduct(req.params.id)) throw fail(404, 'NOT_FOUND', 'Product not found');
    // Its product-page text goes with it. Best-effort: an orphaned row is harmless, and a product
    // that has just been deleted must not be reported as "could not delete".
    clearKnowledgeOverride(req.params.id);
    deleteProductKnowledge(req.params.id).catch(() => {});
    res.json({ ok: true });
  }),
);

// ───────────────────────── the product page's words ─────────────────────────

const text = (max) => z.string().max(max).nullable().optional();
const KnowledgeDraft = z.object({
  story: text(700),
  best: text(120),
  keep: text(400),
  careful: text(400),
  recipe: z
    .object({
      name: text(80),
      mins: z.number().int().min(1).max(1440).nullable().optional(),
      serves: z.number().int().min(1).max(50).nullable().optional(),
      needs: z.array(z.string().max(160)).max(30).optional(),
      steps: z.array(z.string().max(500)).max(20).optional(),
    })
    .nullable()
    .optional(),
  // 'auto' — follow the built-in match · 'off' — make no nutrient statements · else a reference key
  nutrition: z.string().max(60).optional(),
  // WP-12 story card
  oneLiner: text(120),
  goodForYou: z.array(z.string().max(80)).max(6).optional(),
  cookIt: z
    .array(
      z.object({
        dish: z.string().max(60).nullable().optional(),
        mins: z.number().int().min(0).max(600).nullable().optional(),
      }),
    )
    .max(4)
    .optional(),
  goesWith: z.array(z.string().max(60)).max(6).optional(),
  harvestBadge: z.boolean().optional(),
  season: text(40),
  source: text(300),
});

const BLANK = {
  story: null,
  best: null,
  keep: null,
  careful: null,
  recipe: null,
  oneLiner: null,
  goodForYou: [],
  cookIt: [],
  goesWith: [],
  harvestBadge: true,
  season: null,
  source: null,
};

/** WP-12: "Goes with" must name other products that exist. */
function goesWithProblems(product, data) {
  return (data.goesWith || [])
    .filter((id) => id === product.id || !getProduct(id))
    .map((id) => ({
      field: 'goesWith',
      label: 'Goes with',
      message:
        id === product.id
          ? 'An item cannot go with itself.'
          : `“${id}” is not a product. Pick from the list.`,
    }));
}

/** Everything the editor needs for one product, in one response. */
function editorView(product) {
  const saved = getKnowledgeOverride(product.id);
  const original = builtInKnowledgeFor(product);
  return {
    productId: product.id,
    productName: product.name,
    // what the operator saved, if anything — with who and when
    saved: saved ? { ...saved.data, updatedAt: saved.updatedAt, updatedBy: saved.updatedBy } : null,
    // the built-in text "Reset" goes back to; null for a product we wrote nothing about
    original,
    // what the editor's fields should start from
    draft: {
      ...BLANK,
      ...(saved?.data || original || {}),
      nutrition: saved?.data?.nutrition || 'auto',
    },
    // exactly what GET /catalog/:id/knowledge sends the app right now
    preview: knowledgeFor(product),
    nutrition: { auto: autoReferenceFor(product), foods: referenceFoods() },
    // WP-12: the "Good for you" phrase list and the word limit
    storyPhrases: STORY_PHRASES,
    storyMaxWords: STORY_MAX_WORDS,
    goesWithOptions: listProducts()
      .filter((p) => p.id !== product.id && p.isActive !== false)
      .map((p) => ({ id: p.id, name: p.name }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    // false only when a database is connected but the ProductKnowledge table is missing
    canSave: knowledgeTableReady(),
  };
}

function productOr404(req) {
  const product = getProduct(req.params.id);
  if (!product) throw fail(404, 'NOT_FOUND', 'Product not found');
  return product;
}

const TABLE_MISSING =
  'Product pages cannot be edited yet: the ProductKnowledge table has not been created in the ' +
  'database. Ask whoever runs the database to create it (the SQL is in prisma/schema.prisma). ' +
  'Nothing was saved.';

const DB_DOWN =
  'The database cannot be reached right now, so nothing was saved. Try again in a minute.';

/** Prisma's "that table does not exist" — the one failure here with a known cure. */
const isMissingTable = (e) =>
  e?.code === 'P2021' || /table\b.*\bdoes not exist/i.test(String(e?.message || ''));

/**
 * Save one product's words: the database first, memory second (if the write fails, the app must
 * not start showing text that will be gone at the next restart), then the audit log. Returns false
 * when the text is what it already has — nothing stored, nothing recorded.
 */
async function storeKnowledge(product, data, staff, via) {
  const before = getKnowledgeOverride(product.id)?.data || null;
  if (before && JSON.stringify(before) === JSON.stringify(data)) return false;
  const by = staff?.email || staff?.name || null;
  try {
    await saveProductKnowledge(product.id, data, by);
  } catch (e) {
    if (isMissingTable(e)) {
      setKnowledgeTableReady(false);
      throw fail(503, 'NOT_READY', TABLE_MISSING);
    }
    if (e?.code === 'DB_UNAVAILABLE') throw fail(503, 'NOT_READY', DB_DOWN);
    throw e;
  }
  setKnowledgeTableReady(true);
  setKnowledgeOverride(product.id, data, by);
  await recordAction({
    staff,
    action: 'PRODUCT_KNOWLEDGE_UPDATED',
    target: product.id,
    details: { product: product.name, before, after: data, ...(via ? { via } : {}) },
  });
  return true;
}

// ─────────────── Rapture7 row 39b: story cards from the Product Story Sheet ───────────────

const StoryImport = z.object({
  // The "Stories" tab, copied with its header row: tab-separated, as a spreadsheet copies it.
  text: z.string().min(1).max(200_000),
  // false (the default): check every row and say what would happen. true: save the ready rows.
  apply: z.boolean().optional(),
});

adminProductsRouter.post(
  '/products/knowledge/import',
  validateBody(StoryImport),
  asyncHandler(async (req, res) => {
    const parsed = parseStorySheet(req.body.text);
    if (parsed.error) throw fail(422, 'VALIDATION', parsed.error);
    if (parsed.rows.length > 200) throw fail(422, 'VALIDATION', 'At most 200 rows at a time.');
    const products = listProducts().filter((p) => p.isActive !== false);
    const seen = new Set();
    const results = [];
    for (const row of parsed.rows) {
      const out = { line: row.line, item: row.item, status: 'ready', problems: [] };
      results.push(out);
      if (!row.approved) {
        out.status = 'skipped';
        out.problems.push('Not approved yet: “Approved by” is empty.');
        continue;
      }
      const hit = findProduct(row.item, products);
      if (!hit.product) {
        out.status = 'problem';
        out.problems.push(hit.problem);
        continue;
      }
      const product = hit.product;
      out.productId = product.id;
      out.productName = product.name;
      if (seen.has(product.id)) {
        out.status = 'problem';
        out.problems.push(`${product.name} is on an earlier row too.`);
        continue;
      }
      seen.add(product.id);
      const goesWith = [];
      for (const name of row.goesWithNames) {
        const g = findProduct(name, products);
        if (g.product) goesWith.push(g.product.id);
        else out.problems.push(`Goes with: ${g.problem}`);
      }
      // What the editor would start from, with the sheet's filled cells on top.
      const base = getKnowledgeOverride(product.id)?.data || builtInKnowledgeFor(product) || {};
      const data = normaliseKnowledgeDraft({
        ...BLANK,
        ...base,
        ...row.fields,
        ...(row.goesWithNames.length ? { goesWith } : {}),
      });
      out.problems.push(
        ...[...checkKnowledgeDraft(data), ...goesWithProblems(product, data)].map(
          (p) => `${p.label}: ${p.message}`,
        ),
      );
      if (out.problems.length) {
        out.status = 'problem';
        continue;
      }
      out.preview = knowledgeFor(product, data);
      if (!req.body.apply) continue;
      out.status = (await storeKnowledge(product, data, req.staff, 'story sheet'))
        ? 'saved'
        : 'unchanged';
    }
    const count = (s) => results.filter((r) => r.status === s).length;
    res.json({
      applied: !!req.body.apply,
      counts: {
        ready: count('ready'),
        saved: count('saved'),
        unchanged: count('unchanged'),
        problem: count('problem'),
        skipped: count('skipped'),
      },
      rows: results,
    });
  }),
);

adminProductsRouter.get(
  '/products/:id/knowledge',
  asyncHandler(async (req, res) => {
    const product = productOr404(req);
    // Boot found no table? Look again — it may have been created since, and nobody should have to
    // restart the API to be allowed to save.
    if (!knowledgeTableReady()) setKnowledgeTableReady(await productKnowledgeTableExists());
    res.json(editorView(product));
  }),
);

// Nothing is stored. The console calls this as the operator types, so the phone-shaped preview and
// the wording problems are the server's own answer — the same code the app is served by — rather
// than a second copy of the rules in the browser that could drift from it.
adminProductsRouter.post(
  '/products/:id/knowledge/preview',
  validateBody(KnowledgeDraft),
  asyncHandler(async (req, res) => {
    const product = productOr404(req);
    const data = normaliseKnowledgeDraft(req.body);
    res.json({
      preview: knowledgeFor(product, data),
      problems: [...checkKnowledgeDraft(data), ...goesWithProblems(product, data)],
    });
  }),
);

adminProductsRouter.put(
  '/products/:id/knowledge',
  validateBody(KnowledgeDraft),
  asyncHandler(async (req, res) => {
    const product = productOr404(req);
    const data = normaliseKnowledgeDraft(req.body);
    const problems = [...checkKnowledgeDraft(data), ...goesWithProblems(product, data)];
    if (problems.length)
      throw fail(422, 'VALIDATION', problems[0].message, {
        problems,
      });

    if (!(await storeKnowledge(product, data, req.staff)))
      return res.json({ ...editorView(product), unchanged: true });
    res.json(editorView(product));
  }),
);

adminProductsRouter.delete(
  '/products/:id/knowledge',
  asyncHandler(async (req, res) => {
    const product = productOr404(req);
    const before = getKnowledgeOverride(product.id)?.data || null;
    if (before) {
      try {
        await deleteProductKnowledge(product.id);
      } catch (e) {
        if (e?.code === 'DB_UNAVAILABLE') throw fail(503, 'NOT_READY', DB_DOWN);
        if (!isMissingTable(e)) throw e; // no table means there was never a row to remove
      }
      clearKnowledgeOverride(product.id);
      await recordAction({
        staff: req.staff,
        action: 'PRODUCT_KNOWLEDGE_RESET',
        target: product.id,
        details: { product: product.name, before },
      });
    }
    res.json(editorView(product));
  }),
);

/**
 * Upload a product image to Supabase Storage and return its public URL. The admin sends the file as
 * base64; the URL then goes into the product's `image` field (create/edit). Server-side upload keeps
 * the storage key off the browser.
 */
// Suggestions only: this never touches the product. The operator clicks what they want and it
// lands in the aliases field, which is what productName() reads for Hindi and Telugu.
const SuggestNames = z.object({
  name: z.string().min(1).max(80),
  category: z.string().max(60).optional(),
});

adminProductsRouter.post(
  '/products/suggest-names',
  validateBody(SuggestNames),
  asyncHandler(async (req, res) => {
    res.json(
      await withAi('names', req, () =>
        suggestProductNames({ ...req.body, examples: examplesFromCatalog(listProducts()) }),
      ),
    );
  }),
);

const UploadImage = z.object({
  contentType: z.enum(/** @type {any} */ (allowedImageTypes)),
  dataBase64: z.string().min(1),
});
adminProductsRouter.post(
  '/products/upload-image',
  validateBody(UploadImage),
  asyncHandler(async (req, res) => {
    if (!storageEnabled)
      throw fail(
        501,
        'STORAGE_OFF',
        'Image storage is not configured (set SUPABASE_URL + service key).',
      );
    const buffer = Buffer.from(req.body.dataBase64, 'base64');
    if (buffer.length === 0) throw fail(422, 'VALIDATION', 'Empty image.');
    if (buffer.length > 5 * 1024 * 1024) throw fail(413, 'TOO_LARGE', 'Image must be under 5 MB.');
    // The declared contentType is not evidence — verify the bytes actually are that image type.
    assertRealImage(buffer, req.body.contentType);
    const url = await uploadProductImage({ buffer, contentType: req.body.contentType });
    res.status(201).json({ url });
  }),
);

adminProductsRouter.get(
  '/categories',
  asyncHandler(async (_req, res) => {
    res.json({
      categories: listCategories()
        .sort((a, b) => a.order - b.order)
        .map(categoryPublic),
    });
  }),
);

// ── Dairy and meat: sections that open only once their checks are met (rows 36 and 40) ─────────
//   GET  /admin/products/sections            both sections: checks, source line, open or shut
//   PUT  /admin/products/sections/:kind      { checks?, sourceLine? } — shutting a section hides
//                                            whatever in it is still on sale
//   POST /admin/products/sections/:kind/create   add the section's category (empty, so harmless)
const GateKind = z.enum(/** @type {[string, ...string[]]} */ (Object.keys(GATE_KINDS)));
const sectionView = (kind) => {
  const g = gateState(kind);
  const items = listProducts().filter((p) => p.category === g.categoryId);
  return {
    ...g,
    exists: listCategories().some((c) => c.id === g.categoryId),
    items: items.length,
    onSale: items.filter((p) => p.isActive !== false && p.availability !== 'HIDDEN').length,
  };
};

adminProductsRouter.get(
  '/products/sections',
  asyncHandler(async (_req, res) => {
    res.json({ sections: Object.keys(GATE_KINDS).map(sectionView) });
  }),
);

adminProductsRouter.put(
  '/products/sections/:kind',
  validateBody(
    z.object({
      checks: z.record(z.string(), z.boolean()).optional(),
      sourceLine: z.string().trim().max(120).optional(),
    }),
  ),
  asyncHandler(async (req, res) => {
    const kind = GateKind.safeParse(req.params.kind);
    if (!kind.success) throw fail(404, 'NOT_FOUND', 'No such section.');
    const known = new Set(GATE_KINDS[kind.data].checks.map(([k]) => k));
    const checks = Object.fromEntries(
      Object.entries(req.body.checks || {}).filter(([k]) => known.has(k)),
    );
    const g = await saveGate(kind.data, { checks, sourceLine: req.body.sourceLine });
    let hidden = 0;
    if (!g.open)
      for (const p of listProducts().filter((x) => x.category === g.categoryId))
        if (p.isActive !== false && p.availability !== 'HIDDEN') {
          updateProduct(p.id, { isActive: false, availability: 'HIDDEN' });
          hidden += 1;
        }
    await recordAction({
      staff: req.staff,
      action: 'SECTION_CHECKS_SAVED',
      target: kind.data,
      details: { open: g.open, checks: g.checks.filter((c) => c.done).map((c) => c.key), hidden },
    });
    res.json({ section: sectionView(kind.data), hidden });
  }),
);

adminProductsRouter.post(
  '/products/sections/:kind/create',
  asyncHandler(async (req, res) => {
    const kind = GateKind.safeParse(req.params.kind);
    if (!kind.success) throw fail(404, 'NOT_FOUND', 'No such section.');
    const def = GATE_KINDS[kind.data];
    if (!listCategories().some((c) => c.id === def.categoryId)) {
      const r = createCategory({
        id: def.categoryId,
        name: def.categoryName,
        tint: 'sky',
        order: undefined,
      });
      if (r.error) throw fail(r.error.status, r.error.code, r.error.message);
      await recordAction({ staff: req.staff, action: 'CATEGORY_CREATED', target: def.categoryId });
    }
    res.json({ section: sectionView(kind.data) });
  }),
);
