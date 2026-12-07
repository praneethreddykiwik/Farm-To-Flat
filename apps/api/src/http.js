/**
 * HTTP helpers. Every error the client sees is `{ error: { code, message, details? } }` — the
 * frozen contract shape. Never leak a stack trace, a SQL string, or an internal field.
 */

/** An error the router is allowed to surface to the client, with an HTTP status + contract code. */
export class ApiError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   * @param {object} [details]
   */
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const fail = (status, code, message, details) =>
  new ApiError(status, code, message, details);

/** Wrap an async route so a thrown ApiError (or anything) reaches the error handler. */
export const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

/**
 * Does saving this change nothing? True when every field the request sends already holds that
 * value on the stored record (a field left out, or sent as undefined, is not being changed; null
 * and a missing value are the same "nothing"). A route that gets true answers with the record as
 * it is and writes, audits and notifies nothing — Save pressed on an untouched form is not an
 * edit (tracker 4 Dec 2026 #5, and the sweep of 8 Dec 2026 that applied it everywhere).
 *
 * Errs towards "changed": anything it cannot tell is the same is saved as before.
 * @param {object|null|undefined} stored
 * @param {object} patch
 */
export function changesNothing(stored, patch) {
  if (!stored) return false;
  const text = (v) => JSON.stringify(v ?? null);
  return Object.entries(patch || {}).every(
    ([k, v]) => v === undefined || text(stored[k]) === text(v),
  );
}

/** Send the contract error envelope. */
export function sendError(res, status, code, message, details) {
  res.status(status).json({ error: { code, message, ...(details ? { details } : {}) } });
}
