// Supabase Storage — product images, and the photographs customers send when something in the bag
// is wrong. Uses the SERVER-side service-role key (never the app), so uploads are controlled by the
// API rather than exposed to the client. No-op-safe when Storage isn't configured.
import { shortId } from './ids.js';
import { createClient } from '@supabase/supabase-js';
import { mediaUrl } from './media.js';
import { s3Delete, s3Enabled, s3Get, s3Put } from './s3.js';
import { stripImageMetadata } from './strip-metadata.js';

/**
 * Which object store is in use.
 *
 * Everything the platform stores is referenced by PATH, never by a provider URL, and every read now
 * goes out through this API rather than straight to the provider — so moving to S3 changes these
 * three functions and nothing else: no stored row, no client, no deployed app build. Set
 * STORAGE_DRIVER=s3 with the AWS credentials and the objects migrated (scripts/migrate-storage.mjs).
 */
const DRIVER = (process.env.STORAGE_DRIVER || 'supabase').toLowerCase();
const useS3 = () => DRIVER === 's3' && s3Enabled();

const URL = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const BUCKET = 'product-images';
// A customer's complaint photo is evidence about a specific order, not catalog art — its own bucket
// keeps the two from being confused, and lets the retention rules differ later.
const ISSUE_BUCKET = 'order-issues';
const MEAL_BUCKET = 'meal-photos';

export const storageEnabled = !!(URL && KEY) || (DRIVER === 's3' && s3Enabled());
// Only when Supabase itself is configured. Keyed off `storageEnabled` instead, an S3-only setup
// (STORAGE_DRIVER=s3, no SUPABASE_URL) called createClient with no URL and the API died at boot.
const supabase = URL && KEY ? createClient(URL, KEY, { auth: { persistSession: false } }) : null;

const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif' };
export const allowedImageTypes = Object.keys(EXT);

/**
 * Prove the bytes are the image the caller claims they are, by their file signature.
 *
 * Both upload endpoints validate the DECLARED contentType against the whitelist, but a declaration
 * is not evidence — a caller can label anything `image/png`. The practical risk here is already
 * small (SVG is not on the whitelist, objects are served from a separate origin with a
 * server-controlled content-type, and both endpoints are authenticated), so this is defence in
 * depth rather than a patched hole: it stops the store being used as a general file host and makes
 * the stored content-type a fact rather than a promise.
 *
 * Magic numbers:
 *   JPEG  FF D8 FF
 *   PNG   89 50 4E 47 0D 0A 1A 0A
 *   WEBP  "RIFF" .... "WEBP"
 *   AVIF  box at offset 4: "ftyp" then a brand containing "avif"/"avis"
 */
export function sniffImageType(buffer) {
  if (!buffer || buffer.length < 12) return null;
  const b = buffer;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (
    b[0] === 0x89 &&
    b[1] === 0x50 &&
    b[2] === 0x4e &&
    b[3] === 0x47 &&
    b[4] === 0x0d &&
    b[5] === 0x0a &&
    b[6] === 0x1a &&
    b[7] === 0x0a
  )
    return 'image/png';
  const ascii = (i, n) => b.slice(i, i + n).toString('latin1');
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return 'image/webp';
  if (ascii(4, 4) === 'ftyp') {
    const brand = ascii(8, 4);
    if (brand.startsWith('avi')) return 'image/avif'; // avif, avis
  }
  return null;
}

/**
 * Validate a buffer against the declared type, or throw a 422. Call this before any upload.
 * The declared type must be on the whitelist AND the bytes must actually be that type.
 */
export function assertRealImage(buffer, declaredType) {
  if (!allowedImageTypes.includes(declaredType)) {
    const e = new Error(`Unsupported image type ${declaredType}`);
    e.status = 422;
    e.code = 'VALIDATION';
    throw e;
  }
  const actual = sniffImageType(buffer);
  if (actual !== declaredType) {
    const e = new Error(
      actual
        ? `That file is a ${actual}, not a ${declaredType}.`
        : 'That file is not a recognised image.',
    );
    e.status = 422;
    e.code = 'NOT_AN_IMAGE';
    throw e;
  }
}

/** Upload one image buffer, return its public URL. */
export async function uploadProductImage({ buffer, contentType }) {
  const ext = EXT[contentType] || 'jpg';
  const name = `${Date.now()}-${shortId(6)}.${ext}`;
  if (useS3()) {
    await s3Put(`${BUCKET}/${name}`, buffer, contentType);
    // Public bucket or CDN in front of it; S3_PUBLIC_BASE is whichever one serves them.
    const base = (process.env.S3_PUBLIC_BASE || '').replace(/\/$/, '');
    if (!base) throw new Error('S3_PUBLIC_BASE is required to serve product images from S3');
    return `${base}/${BUCKET}/${name}`;
  }
  if (!supabase) throw new Error('Storage not configured');
  const { error } = await supabase.storage.from(BUCKET).upload(name, buffer, {
    contentType,
    upsert: false,
  });
  if (error) throw error;
  return supabase.storage.from(BUCKET).getPublicUrl(name).data.publicUrl;
}

/**
 * Upload one photograph attached to an order complaint, and return its OBJECT PATH — not a URL.
 *
 * Complaint photographs are private. They are taken inside someone's home or at their door, and they
 * are attached to a named order with an address on it. They used to land in a PUBLIC bucket and be
 * stored as permanent public URLs, so anyone holding a link could fetch one with no login at all,
 * forever. Storing the path instead means the only way to see a photo is to ask the API for a
 * short-lived signed link, which it hands out only to the customer who sent it and to the operator.
 *
 * Filed under the order so a reviewer can tell at a glance which delivery it belongs to.
 */
export async function uploadIssuePhoto({ buffer: raw, contentType, orderId }) {
  // No GPS, time or device details leave with the photo (review #36).
  const buffer = stripImageMetadata(raw);
  const ext = EXT[contentType] || 'jpg';
  const name = `${orderId}/${Date.now()}-${shortId(6)}.${ext}`;
  if (useS3()) return s3Put(`${ISSUE_BUCKET}/${name}`, buffer, contentType).then(() => name);
  if (!supabase) throw new Error('Storage not configured');
  let { error } = await supabase.storage
    .from(ISSUE_BUCKET)
    .upload(name, buffer, { contentType, upsert: false });
  if (error && /not found/i.test(error.message || '')) {
    // Created private, with the same limits the product bucket gets from storage-setup.mjs. The
    // first version of this created it `public: true` with no limits at all.
    await supabase.storage
      .createBucket(ISSUE_BUCKET, {
        public: false,
        fileSizeLimit: '6MB',
        allowedMimeTypes: allowedImageTypes,
      })
      .catch(() => {});
    ({ error } = await supabase.storage
      .from(ISSUE_BUCKET)
      .upload(name, buffer, { contentType, upsert: false }));
  }
  if (error) throw error;
  return name;
}

/**
 * Upload a meal-adherence photo, returning its OBJECT PATH (not a URL). Private for the same reason
 * complaint photos are: it's a photo from inside someone's kitchen, tied to a named account. Filed
 * under the customer so a reviewer can tell whose meal it is. Mirrors uploadIssuePhoto.
 */
export async function uploadMealPhoto({ buffer: raw, contentType, customerId }) {
  // No GPS, time or device details leave with the photo (review #36).
  const buffer = stripImageMetadata(raw);
  const ext = EXT[contentType] || 'jpg';
  const name = `${customerId}/${Date.now()}-${shortId(6)}.${ext}`;
  if (useS3()) return s3Put(`${MEAL_BUCKET}/${name}`, buffer, contentType).then(() => name);
  if (!supabase) throw new Error('Storage not configured');
  let { error } = await supabase.storage
    .from(MEAL_BUCKET)
    .upload(name, buffer, { contentType, upsert: false });
  if (error && /not found/i.test(error.message || '')) {
    await supabase.storage
      .createBucket(MEAL_BUCKET, {
        public: false,
        fileSizeLimit: '6MB',
        allowedMimeTypes: allowedImageTypes,
      })
      .catch(() => {});
    ({ error } = await supabase.storage
      .from(MEAL_BUCKET)
      .upload(name, buffer, { contentType, upsert: false }));
  }
  if (error) throw error;
  return name;
}

/**
 * Delete meal photos by storage key. Best-effort and never throws: used when a customer deletes a
 * meal log or their account, and by the retention sweep. A file that is already gone is a success.
 */
export async function deleteMealPhotos(keys) {
  const list = (keys || []).filter(Boolean);
  if (!list.length) return 0;
  try {
    if (useS3()) {
      // One request per object. Relying on a bucket lifecycle rule meant a deleted meal or a deleted
      // account left its photos behind until whatever rule the bucket happened to have, if any.
      const gone = await Promise.all(
        list.map((k) => s3Delete(`${MEAL_BUCKET}/${k}`).catch(() => false)),
      );
      return gone.filter(Boolean).length;
    }
    if (!supabase) return 0;
    const { error } = await supabase.storage.from(MEAL_BUCKET).remove(list);
    return error ? 0 : list.length;
  } catch {
    return 0;
  }
}

/**
 * How long a complaint-photo link lives. Long enough to look at it, short enough to be useless if
 * it leaks out of the panel into a chat or a screenshot.
 *
 * An hour was too short for the way the panel is actually used. The complaints queue is a screen an
 * operator leaves open while working through the day, and every photograph on it broke silently
 * once the signatures aged out — the rows still listed photos, so the page showed broken thumbnails
 * rather than anything that explained itself. A working day covers a shift without making a leaked
 * link useful tomorrow; the panel also refetches on a broken image, so an aged link repairs itself.
 */
const ISSUE_URL_TTL_SECONDS = 8 * 60 * 60;

/**
 * An already-stored photo reference → the object path inside the issues bucket.
 *
 * Photos uploaded before this change were stored as full public URLs. Rather than rewrite those rows
 * (and break every one of them if the rewrite half-ran), the path is recovered from the URL. Anything
 * that is already a bare path is returned untouched.
 */
export function issuePhotoPath(ref) {
  const s = String(ref || '');
  if (!s.startsWith('http')) return s;
  const marker = `/${ISSUE_BUCKET}/`;
  const at = s.indexOf(marker);
  return at === -1 ? '' : decodeURIComponent(s.slice(at + marker.length).split('?')[0]);
}

/**
 * The content-type we are willing to put on bytes read back from storage, or null.
 *
 * Security pentest 21 Nov 2026: the readers below (and the public /img proxy) used to relay
 * whatever type storage answered with — so an object stored as text/html would be served as HTML
 * from api.fooducia.in. Only the raster image types we upload are passed through; anything else is
 * the caller's to neutralise (a fixed image type, or a download).
 */
const SAFE_IMAGE_TYPES = new Map([
  ['image/png', 'image/png'],
  ['image/jpeg', 'image/jpeg'],
  ['image/jpg', 'image/jpeg'],
  ['image/webp', 'image/webp'],
  ['image/avif', 'image/avif'],
]);
export function safeImageType(contentType) {
  const base = String(contentType || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  return SAFE_IMAGE_TYPES.get(base) || null;
}

/** A stored photo with its type reduced to a safe image type (else a plain download). */
const asSafeFile = (file) =>
  file && { ...file, contentType: safeImageType(file.contentType) || 'application/octet-stream' };

/**
 * Read one stored object back, so the API can serve it itself.
 *
 * This is the ONE read path for complaint photographs now, which is also what makes moving to S3 a
 * small change rather than a rewrite: the browser never talks to the storage provider, so swapping
 * the provider swaps this function and the upload beside it, and nothing else.
 *
 * @returns {Promise<{ buffer: Buffer, contentType: string } | null>}
 */
export async function downloadIssuePhoto(path, width) {
  if (!path) return null;
  if (useS3()) return asSafeFile(await s3Get(`${ISSUE_BUCKET}/${path}`));
  if (!supabase) return null;

  // Thumbnails. These are photographs straight off a phone — the queue was pulling 1080x2400
  // originals, about 100 KB each and thirteen of them, to paint 104px squares. Storage can resize
  // on the way out, so ask it to. Falls through to the original if the transform is unavailable
  // (it is a plan feature), because a slow photograph beats a missing one.
  if (width) {
    try {
      const safePath = String(path).split('/').map(encodeURIComponent).join('/');
      const res = await fetch(
        `${URL}/storage/v1/render/image/authenticated/${ISSUE_BUCKET}/${safePath}?width=${width}&quality=70&resize=contain`,
        { headers: { Authorization: `Bearer ${KEY}`, apikey: KEY } },
      );
      if (res.ok)
        return asSafeFile({
          buffer: Buffer.from(await res.arrayBuffer()),
          contentType: res.headers.get('content-type') || 'image/jpeg',
        });
    } catch {
      /* fall through to the original */
    }
  }

  const { data, error } = await supabase.storage.from(ISSUE_BUCKET).download(path);
  if (error || !data) {
    // eslint-disable-next-line no-console
    console.error(`[storage] could not read ${path}: ${error?.message || 'no body'}`);
    return null;
  }
  return asSafeFile({
    buffer: Buffer.from(await data.arrayBuffer()),
    contentType: data.type || 'application/octet-stream',
  });
}

/**
 * Rewrite the photo references on an already-serialised order — or a list of them — into links the
 * browser can actually load: our own media route, not the storage provider's.
 *
 * This used to mint Supabase signed URLs, which meant every photograph only appeared if the reader's
 * network could reach Supabase. On at least one large Indian ISP it cannot (see lib/media.js), so
 * the whole complaints queue showed broken thumbnails. Pointing at this API instead removes that
 * dependency entirely — and, incidentally, removes a network round trip per response, because
 * minting a token is local work where signing was a call to the provider.
 *
 * Serialisers are synchronous, so this runs in the route once the shape is built.
 *
 * @template {{ issues?: any[], doorPhoto?: any, tracker?: any }} T
 * @param {T|T[]} orders
 * @param {string} baseUrl  the origin this request arrived on
 * @returns {T|T[]} the same object(s), mutated
 */
export function linkOrderIssuePhotos(orders, baseUrl) {
  const list = Array.isArray(orders) ? orders : [orders];
  for (const o of list) {
    // WP-3: the photo of a bag left at the door, readable by the same two people.
    if (o && typeof o.doorPhoto === 'string' && o.doorPhoto) {
      const path = issuePhotoPath(o.doorPhoto);
      o.doorPhoto = path ? mediaUrl(baseUrl, path) : null;
    }
    // WP-13: the harvest batch photo on the tracker.
    if (o?.tracker?.harvest?.photo) {
      const path = issuePhotoPath(o.tracker.harvest.photo);
      o.tracker.harvest.photo = path ? mediaUrl(baseUrl, path) : null;
    }
    for (const i of o?.issues || []) {
      if (!i?.photos?.length) continue;
      i.photos = i.photos
        .map(issuePhotoPath)
        .filter(Boolean)
        .map((path) => mediaUrl(baseUrl, path));
    }
  }
  return orders;
}
