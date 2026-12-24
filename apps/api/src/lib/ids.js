/**
 * Prefixed ids. In the real (Prisma) build these become uuid PKs; here we use a short
 * url-safe token from node:crypto so the API runs with zero extra dependencies.
 */
import { randomInt } from 'node:crypto';

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** e.g. shortId(8) -> "a1B2c3D4" */
export function shortId(len = 10) {
  let out = '';
  // `randomInt` rejection-samples, so every character is uniform over the 62-char alphabet. The old
  // `randomBytes[i] % 62` biased indices 0–7 ('0'–'7') ~25% high (256 is not a multiple of 62) — a
  // small entropy loss on the access / refresh / session-family tokens this builds. Removed.
  for (let i = 0; i < len; i += 1) out += ALPHABET[randomInt(ALPHABET.length)];
  return out;
}

/** Prefixed id, e.g. id('ord') -> "ord_a1B2c3D4e5" */
export const id = (prefix, len = 10) => `${prefix}_${shortId(len)}`;
