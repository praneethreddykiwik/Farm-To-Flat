/**
 * Public catalog — the frozen contract. Matches apps/customer/src/api/mock/server.js field-for-field:
 *   GET /catalog            categories + products
 *   GET /catalog/search?q=  alias search with misspelling tolerance
 *   GET /catalog/:id        one product
 *   GET /catalog/:id/knowledge   what we say about it: computed nutrition statements, its story,
 *                                how to keep it, and a recipe (see lib/knowledge.js)
 * Public routes never require auth and never emit cost/margin.
 */
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, fail } from '../http.js';
import { gateAllows } from '../lib/category-gates.js';
import { validateQuery } from '../validate.js';
import { categoryPublic, dietOf, productPublic } from '../serialize.js';
import { getProduct, listCategories, listProducts, rawProducts } from '../store.js';
import { search } from '../lib/search.js';
import { knowledgeFor } from '../lib/knowledge.js';
import { productName } from '../lib/i18n.js';

export const catalogRouter = Router();

// Optional customer filters, shared by list + search:
//   diet=VEG|NONVEG   only veg or only non-veg items
//   seasonal=1        only items marked "in season now"
const dietFilter = (diet) => (diet ? (p) => dietOf(p) === diet : () => true);
const seasonalFilter = (seasonal) => (seasonal ? (p) => !!p.isSeasonal : () => true);

const ListQuery = z.object({
  diet: z.enum(['VEG', 'NONVEG']).optional(),
  seasonal: z.enum(['0', '1']).optional(),
});

/**
 * The catalogue is the same for everyone and is the largest thing the API sends, and it used to be
 * filtered, mapped and turned into JSON again for every single request. Under load that was the
 * first thing to slow down. The finished text is now kept for a few seconds per filter, so a
 * thousand people opening the app in the same moment cost one build, not a thousand.
 *
 * Five seconds, on purpose: a price or stock change in the console shows within that time, and the
 * basket and checkout never read this copy — they price and check stock from the live data.
 */
// Read per call so it can be tuned without a deploy; off under test unless a test turns it on, so
// the suite keeps seeing every change at once.
const catalogTtl = () =>
  Number(process.env.CATALOG_CACHE_MS ?? (process.env.NODE_ENV === 'test' ? 0 : 5000));
/** @type {Map<string, { at: number, body: string }>} */
const catalogCache = new Map();
/** For tests and for anything that must see a change at once. */
export const clearCatalogCache = () => catalogCache.clear();

function catalogBody(diet, seasonal) {
  const key = `${diet || ''}|${seasonal || ''}`;
  const now = Date.now();
  const hit = catalogCache.get(key);
  const ttl = catalogTtl();
  if (hit && ttl > 0 && now - hit.at < ttl) return hit.body;
  const body = JSON.stringify({
    categories: listCategories()
      .sort((a, b) => a.order - b.order)
      .map(categoryPublic),
    products: listProducts()
      .filter((p) => p.isActive !== false && gateAllows(p))
      .filter(dietFilter(diet))
      .filter(seasonalFilter(seasonal === '1'))
      .map(productPublic),
    generatedAt: new Date(now).toISOString(),
  });
  catalogCache.set(key, { at: now, body });
  return body;
}

catalogRouter.get(
  '/',
  validateQuery(ListQuery),
  asyncHandler(async (req, res) => {
    // validatedQuery is attached by validateQuery
    const { diet, seasonal } = req.validatedQuery;
    res.type('application/json').send(catalogBody(diet, seasonal));
  }),
);

const SearchQuery = z.object({
  q: z.string().max(100).optional(),
  diet: z.enum(['VEG', 'NONVEG']).optional(),
  seasonal: z.enum(['0', '1']).optional(),
});
catalogRouter.get(
  '/search',
  validateQuery(SearchQuery),
  asyncHandler(async (req, res) => {
    // validatedQuery is attached by validateQuery
    const { q, diet, seasonal } = req.validatedQuery;
    const results = search(rawProducts(), q)
      .filter((p) => p.isActive !== false && gateAllows(p))
      .filter(dietFilter(diet))
      .filter(seasonalFilter(seasonal === '1'));
    res.json({ products: results.map(productPublic) });
  }),
);

catalogRouter.get(
  '/:id/knowledge',
  asyncHandler(async (req, res) => {
    const product = getProduct(req.params.id);
    if (!product || product.isActive === false || !gateAllows(product))
      throw fail(404, 'NOT_FOUND', 'Product not found');
    // null (not 404) when we simply have nothing written yet — the page then shows no section.
    // A minute, not an hour: this text is now edited in the admin console, and an operator who
    // fixes a recipe should see it in the app when they look, not after lunch.
    res.set('Cache-Control', 'public, max-age=60');
    const knowledge = knowledgeFor(product);
    // WP-12: the story card names the item in English, Telugu and Hindi, and "Goes with" carries
    // what the app needs to add each item in one tap (only items on sale today).
    if (knowledge?.storyCard) {
      knowledge.storyCard.names = {
        en: product.name,
        te: productName(product, 'te'),
        hi: productName(product, 'hi'),
      };
      knowledge.storyCard.goesWith = knowledge.storyCard.goesWith
        .map((id) => getProduct(id))
        .filter(
          (p) =>
            p &&
            p.isActive !== false &&
            (p.availability || 'AVAILABLE') === 'AVAILABLE' &&
            gateAllows(p),
        )
        .map(productPublic);
    }
    res.json({ productId: product.id, knowledge });
  }),
);

catalogRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const product = getProduct(req.params.id);
    if (!product || product.isActive === false || !gateAllows(product))
      throw fail(404, 'NOT_FOUND', 'Product not found');
    res.json({ product: productPublic(product) });
  }),
);
