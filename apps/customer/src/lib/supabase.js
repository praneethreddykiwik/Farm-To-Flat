/**
 * Supabase, client side — read-only Storage only.
 *
 * Per the technical design the customer app talks to the /api/v1 server for everything stateful;
 * authentication and user management live there, not here. The one thing the client does directly
 * with Supabase is turn a Storage object path into a public image URL. No SDK, no auth token, no
 * writes — so there is no dependency to install and nothing secret in the bundle.
 *
 * The API already returns absolute image URLs today (Unsplash/Pexels in the mock, or a full
 * Storage URL in production), so resolveStorageImage is a no-op for those. It only does work when
 * the API hands back a bucket-relative path such as "product-images/p_palak.jpg".
 */
import { env } from './env';

/** Default bucket for product photography; overridable per call. */
const DEFAULT_BUCKET = 'product-images';

/**
 * The widths we ever ask Storage for. A short ladder on purpose: every distinct width is a separate
 * object for the CDN to cache and a separate transform for Storage to perform, so a handful of sizes
 * that many screens share beats a pixel-perfect width per device.
 *
 * Mirrors the ladder the API uses for complaint photos (apps/api/src/routes/media.js).
 */
const WIDTHS = [120, 240, 480, 960, 1536];

/** The smallest ladder width that still covers `px`. */
export function snapWidth(px) {
  const want = Math.ceil(Number(px) || 0);
  return WIDTHS.find((w) => w >= want) || WIDTHS[WIDTHS.length - 1];
}

const OBJECT_MARKER = '/storage/v1/object/public/';

/**
 * Ask Storage to render an image at a given width instead of serving the original.
 *
 * Why this exists: the API stores what `getPublicUrl()` returns, which is an absolute
 * `/object/public/` URL pointing at the file exactly as uploaded — originals up to 5 MB. Every
 * catalogue scroll was pulling those at full resolution to paint them into tiles a couple of
 * hundred pixels wide. That is the customer's mobile data, their battery, and our bandwidth bill,
 * for pixels nobody can see.
 *
 * Only our own Storage URLs are rewritten. Anything else — a stock photo in the mock catalogue, a
 * CDN URL once product images move to S3 — is returned untouched, because we cannot know that an
 * arbitrary host understands these parameters.
 *
 * @param {string|null|undefined} url
 * @param {number} width target width in device pixels; snapped to the ladder
 * @returns {string|null|undefined} the rendering URL, or the input unchanged
 */
/**
 * Turn a stored product image into a URL the app should actually load.
 *
 * It routes through our OWN API (api.fooducia.in/api/v1/img/...), not supabase.co, and that is not
 * an optimisation — it is the fix for a real outage. Indian ISPs (observed: ACT Fibernet / Beam)
 * transparently hijack DNS for *.supabase.co and proxy it through a TLS endpoint that closes the
 * connection during Android's okhttp handshake. Every product image failed on real devices
 * (SSLHandshakeException) while text and prices loaded, because the API is behind Cloudflare and is
 * not intercepted. Pointing images at the same Cloudflare-fronted domain removes the dependency on
 * supabase.co entirely; the API fetches from Supabase server-side and streams the (WebP, resized)
 * bytes back. See apps/api/src/routes/img.js.
 *
 * Falls back to the original URL when it is not a Supabase object URL (already proxied, a data URI,
 * or an absolute URL from somewhere else).
 */
export function renderedUrl(url, width) {
  if (!url) return url;
  // The API now sends images already pointed at our proxy, with a fixed `w=480`. Left alone, that
  // meant EVERY image — including the full-screen product photo — loaded at 480 px and was stretched,
  // which is why product photos looked blurry. Re-size our own proxy URLs to the width we draw.
  const proxied = ownProxyKey(url);
  if (proxied) return proxyUrl(proxied, width);
  if (!env.supabaseUrl || !String(url).startsWith(env.supabaseUrl)) return url;
  const i = String(url).indexOf(OBJECT_MARKER);
  if (i === -1) return url; // already a render URL, or a private object path
  const objectPath = String(url).slice(i + OBJECT_MARKER.length); // e.g. "product-images/abc.png"
  // Our proxy addresses by key within the fixed bucket, so drop the bucket segment.
  const key = objectPath.replace(/^product-images\//, '');
  return proxyUrl(key, width);
}

/** Same filename rule as the proxy (apps/api/src/routes/img.js KEY_RE). */
const KEY_RE = /^[A-Za-z0-9._-]+\.(png|jpe?g|webp|avif)$/;

/** The object key when `url` is one of our own `/api/v1/img/<key>` URLs, else null. */
function ownProxyKey(url) {
  const base = String(env.apiUrl || '').replace(/\/$/, '');
  if (!base) return null;
  const prefix = `${base}/api/v1/img/`;
  const s = String(url);
  if (!s.startsWith(prefix)) return null;
  const key = s.slice(prefix.length).split('?')[0];
  return KEY_RE.test(key) ? key : null;
}

/** Our proxy URL for a key at a ladder width. */
function proxyUrl(key, width) {
  const w = snapWidth(width);
  // `v` is a cache epoch (the server ignores it). v=3: from this version on the proxy renders the 1536 px
  // widths at a higher quality, so the app moves to fresh URLs rather than the year-cached v=2 copies.
  return `${env.apiUrl}/api/v1/img/${key}?w=${w}&v=3`;
}

/** True for values the client should use as-is (already a full URL, or a data/blob URI). */
function isAbsolute(value) {
  return /^(https?:|data:|blob:|file:)/i.test(value);
}

/**
 * Public URL for an object in a public Storage bucket.
 * @param {string} path object path, optionally prefixed with the bucket (e.g. "product-images/x.jpg")
 * @param {string} [bucket] bucket name when `path` is not already prefixed
 * @returns {string|null} the public URL, or null if Supabase is not configured
 */
export function storagePublicUrl(path, bucket = DEFAULT_BUCKET) {
  if (!path || !env.supabaseUrl) return null;
  const clean = String(path).replace(/^\/+/, '');
  // Allow either "bucket/key" or a bare "key" with the bucket passed separately.
  const full = clean.includes('/') ? clean : `${bucket}/${clean}`;
  return `${env.supabaseUrl}/storage/v1/object/public/${full}`;
}

/**
 * Resolve whatever the API put in a product's `image` field to something <Image> can load.
 * Absolute URLs pass through unchanged; a Storage path becomes a public URL; anything unusable
 * (empty, or a path with Supabase unconfigured) returns null so the caller shows its fallback.
 * @param {string|null|undefined} value
 * @param {string} [bucket]
 * @param {number} [width]  device pixels the image is drawn at; omitted serves the original
 * @returns {string|null}
 */
export function resolveStorageImage(value, bucket = DEFAULT_BUCKET, width) {
  if (!value) return null;
  const url = isAbsolute(value) ? value : storagePublicUrl(value, bucket);
  // A width is optional so existing callers keep working; without one the original is served.
  return width ? renderedUrl(url, width) : url;
}
