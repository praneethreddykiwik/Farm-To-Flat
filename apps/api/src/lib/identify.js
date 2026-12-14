/**
 * "What am I looking at?" — turn a photograph of produce into a product in OUR catalogue.
 *
 * Two layers, because a model's answer is a suggestion and the catalogue is the truth:
 *
 *   1. We hand the model the catalogue (id, name, aliases) and ask it to name the produce AND pick
 *      the matching id. Giving it the list is far more reliable than free-text matching, because
 *      "that bundle of greens" becomes a choice between twelve known greens rather than an open
 *      vocabulary problem.
 *   2. Whatever id comes back is VALIDATED against the real catalogue. A model can invent an id
 *      that looks plausible, and shipping an unvalidated one would put a product in someone's
 *      basket that does not exist. If the id does not resolve, we fall back to running the model's
 *      plain-language label through the same alias search the search bar uses — so "tamata",
 *      "టమాటా" and "tomato" all land on p_tomato.
 *
 * The model never sees prices, stock or anything about the customer. It sees a photograph and a
 * list of names.
 */
import { visionJSON } from './ai-providers.js';
import { search } from './search.js';

/** Groq's vision model (the first choice for photos). Kept here for older imports. */
export { GROQ_VISION_MODEL as VISION_MODEL, isRateLimited } from './ai-providers.js';

/**
 * The catalogue as the model sees it: id, name, aliases. Compact on purpose — this is sent with
 * every photograph, so it is the per-call cost we pay forever.
 */
export function catalogueForPrompt(products) {
  return products
    .map((p) => {
      // Romanised names only (21 Nov 2026). Telugu and Devanagari script cost several tokens a
      // letter on every photo, and the model recognises the photograph from the English and
      // romanised names; a script-only label it returns still resolves through search() below.
      const alt = (p.aliases || []).filter((a) => /^[\x20-\x7E]+$/.test(a)).join(', ');
      return `${p.id}\t${p.name}${alt ? ` (${alt})` : ''}`;
    })
    .join('\n');
}

/** At most this many items are read from one photograph. */
export const MAX_ITEMS = 4;
/** Each item offers up to this many related products from the catalogue. */
export const RELATED = 4;

export function systemPrompt(products) {
  return [
    'You identify fruit and vegetables in a photograph for an Indian grocery app.',
    '',
    'Below is the ENTIRE catalogue, one product per line as "id<TAB>name (other names it goes by)".',
    'Other names are Telugu and Hindi names written in English letters.',
    '',
    catalogueForPrompt(products),
    '',
    `List EVERY separate fruit or vegetable you can see (at most ${MAX_ITEMS}), the biggest or`,
    'nearest first. Answer with JSON only:',
    '{"items": [{"label": "<what it is, in plain English, 1-3 words, like raw mango>",',
    '  "productId": "<the id from the list if it is that product, or null>",',
    '  "related": ["<up to 4 ids from the list that look similar or could be meant>"],',
    '  "confidence": <0.0 to 1.0>}]}',
    '',
    'Rules:',
    '- Every id MUST be copied exactly from the list above. Never invent one.',
    '- Produce we do not stock: give its real name as the label and null for productId.',
    '- Indian varieties count: dosakaya is a round yellow cucumber; a raw green mango is a mango.',
    '- Not produce at all (a person, a document, a pet, a laptop): leave it out. If nothing in',
    '  the photograph is produce, answer {"items": []}.',
  ].join('\n');
}

/**
 * Ask a vision model about one photograph and get its text back.
 *
 * Which service answers is decided in lib/ai-providers.js: Groq first, as always, then any other
 * service that has a key and a model that reads images. An answer that is not a JSON object with
 * something in it sends the question to the next service; if none does better, the poor answer is
 * returned and the lenient parsers below treat it as "nothing recognised", as they always have.
 */
export function callVision({ prompt, dataUrl, signal, maxTokens = 512 }) {
  return visionJSON(
    { prompt, dataUrl, maxTokens },
    {
      signal,
      lenient: true,
      accept: (text) => {
        const o = JSON.parse(text);
        if (!o || typeof o !== 'object' || !Object.keys(o).length) throw new Error('empty reply');
        return text;
      },
    },
  );
}

/** Parse the model's JSON without letting a malformed reply throw. */
export function parseReply(text) {
  try {
    const o = JSON.parse(text);
    return {
      label: typeof o.label === 'string' ? o.label.slice(0, 60) : '',
      productId: typeof o.productId === 'string' ? o.productId : null,
      confidence: Number.isFinite(o.confidence) ? Math.min(1, Math.max(0, o.confidence)) : 0,
    };
  } catch {
    return { label: '', productId: null, confidence: 0 };
  }
}

/**
 * Resolve the model's answer against the real catalogue.
 * @returns {{ product: any|null, alternatives: any[], label: string, confidence: number, via: 'id'|'search'|'none' }}
 */
export function resolve(products, reply) {
  const byId = reply.productId ? products.find((p) => p.id === reply.productId) : null;
  if (byId) {
    // Near neighbours from the label, so "looks like spinach, or maybe amaranth" is offerable.
    const alts = (reply.label ? search(products, reply.label) : []).filter((p) => p.id !== byId.id);
    return {
      product: byId,
      alternatives: alts.slice(0, 3),
      label: reply.label,
      confidence: reply.confidence,
      via: 'id',
    };
  }
  // The id was absent or invented. Fall back to the alias search the search bar already uses.
  const hits = reply.label ? search(products, reply.label) : [];
  if (hits.length)
    return {
      product: hits[0],
      alternatives: hits.slice(1, 4),
      label: reply.label,
      // A search hit is a weaker claim than the model naming the id outright.
      confidence: Math.min(reply.confidence, 0.6),
      via: 'search',
    };
  return { product: null, alternatives: [], label: reply.label, confidence: 0, via: 'none' };
}

/**
 * Parse the model's list of items without letting a malformed reply throw. Also accepts the older
 * one-item reply ({label, productId, confidence}), so a cached prompt or another service still works.
 * @returns {{ label: string, productId: string|null, related: string[], confidence: number }[]}
 */
export function parseItems(text) {
  let o;
  try {
    o = JSON.parse(text);
  } catch {
    return [];
  }
  const list = Array.isArray(o?.items) ? o.items : o && (o.label || o.productId) ? [o] : [];
  return list
    .filter((x) => x && typeof x === 'object')
    .slice(0, MAX_ITEMS)
    .map((x) => ({
      label: typeof x.label === 'string' ? x.label.slice(0, 60) : '',
      productId: typeof x.productId === 'string' ? x.productId : null,
      related: Array.isArray(x.related)
        ? x.related.filter((id) => typeof id === 'string').slice(0, 8)
        : [],
      confidence: Number.isFinite(x.confidence) ? Math.min(1, Math.max(0, x.confidence)) : 0,
    }))
    .filter((x) => x.label || x.productId);
}

/**
 * Up to `n` catalogue products related to an item: the ids suggested first (the model's own picks,
 * then our model's guesses), then products whose names match the label, then others from the same
 * category, so the customer always has a few close choices. Never the item's own product, never twice.
 */
export function relatedFor(products, product, { ids = [], label = '' } = {}, n = RELATED) {
  const byId = new Map(products.map((p) => [p.id, p]));
  const out = [];
  const seen = new Set(product ? [product.id] : []);
  const add = (p) => {
    if (p && !seen.has(p.id) && out.length < n) {
      seen.add(p.id);
      out.push(p);
    }
  };
  for (const id of ids) add(byId.get(id));
  if (label) for (const p of search(products, label)) add(p);
  // The store calls it `category`; the public shape `categoryId`.
  const cat = (p) => p?.categoryId ?? p?.category;
  if (cat(product)) for (const p of products) if (cat(p) === cat(product)) add(p);
  return out;
}

/**
 * Every item the model listed, each resolved against the real catalogue with its related products.
 * `ownIds` are our own model's likeliest products for the whole photo; they go into the first item's
 * related list, so a wrong outside answer still has our model's guess one tap away. Two items that
 * resolve to the same product are shown once.
 */
export function resolveItems(products, items, ownIds = []) {
  const out = [];
  const shown = new Set();
  items.forEach((it, i) => {
    // The model said plainly that we do not stock it (no id): keep it unmatched rather than let a
    // name search turn "green mango" into green grapes. Its lookalikes still come as related.
    const one = it.productId
      ? resolve(products, it)
      : { product: null, label: it.label, confidence: it.confidence, via: 'none' };
    // The same thing listed twice is shown once; two different things that both look like one
    // product (a yellow dosakaya and a green mango both read as guava) each keep their own section.
    const key = `${one.product?.id || ''}|${String(it.label).trim().toLowerCase()}`;
    if (shown.has(key)) return;
    shown.add(key);
    const related = relatedFor(products, one.product, {
      ids: [...it.related, ...(i === 0 ? ownIds : [])],
      label: it.label,
    });
    out.push({ ...one, label: it.label || one.label, alternatives: related, related });
  });
  return out;
}
