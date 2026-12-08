/**
 * API client. Talks to the platform API at /api/v1 — in dev the Vite server proxies /api to
 * http://localhost:4000 (see vite.config.js), so there is no CORS and no base URL to configure.
 * Every non-2xx response carries the contract envelope { error: { code, message } }, which we
 * surface as a thrown ApiError so screens can show the operator a real message.
 */
// In dev the Vite proxy handles /api → localhost:4000, so no base URL is needed. In production set
// VITE_API_URL (e.g. https://api.farmtoflat.in) so the built site calls the live API directly.
const BASE = `${import.meta.env.VITE_API_URL || ''}/api/v1`;

// The credential comes from the signed-in operator's browser, never from the build. It used to be
// `import.meta.env.VITE_ADMIN_TOKEN`, which Vite inlines as a literal — so the token shipped inside
// the public bundle and anyone with the URL had full admin access. `authHeader()` is read per
// request (not once at module load), so signing in or out takes effect immediately, and so that
// a Google session and the shared token each send the header the API expects.
import { authHeader, clearToken, getOperator } from './auth.js';

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message || 'Request failed');
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * A refused form used to say only "Invalid request." — the operator could not tell which box was
 * wrong (tracker 4 Dec 2026, #15). The API already sends which field failed and why; say that.
 * Only wording changes here: the server still refuses exactly what it refused before.
 */
function readable(e) {
  const issue = e?.code === 'VALIDATION' && Array.isArray(e.details) ? e.details[0] : null;
  if (!issue?.message) return e?.message;
  const kind = issue.origin || issue.type; // what was measured: a string, a list, a number
  let why = issue.message;
  if (issue.code === 'too_big')
    why =
      kind === 'string'
        ? `it is too long (at most ${issue.maximum} characters)`
        : kind === 'array'
          ? `there are too many (at most ${issue.maximum})`
          : `it is too big (at most ${issue.maximum})`;
  else if (issue.code === 'too_small')
    why =
      kind === 'string'
        ? issue.minimum > 1
          ? `it is too short (at least ${issue.minimum} characters)`
          : 'it is empty'
        : `it is too small (at least ${issue.minimum})`;
  else if (issue.code === 'invalid_type') why = 'it is missing, or not the kind of value expected';
  const field = (issue.path || []).find((p) => typeof p === 'string');
  if (!field) return `Please check what you entered: ${why}`;
  const words = field.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  return `Please check “${words}”: ${why}`;
}

/**
 * A token the API rejects is a dead session, so drop it and let the shell show the sign-in screen.
 * Without this the panel sat there retrying with a token that would never work again — exactly what
 * happens the first time someone rotates ADMIN_TOKEN on Render.
 */
function signOutIfRejected(status) {
  // 401 only: the API answers 401 for a missing, expired or rotated sign-in. A 403 means "signed in,
  // but your role cannot do that" (an Admin opening the owner-only audit log) — signing them out
  // for it threw away a working session (20 Nov 2026).
  if (status === 401) clearToken();
}

/**
 * View only (the launch agency) cannot change anything. The server refuses every write from that
 * role anyway (routes/admin/auth.js, viewerMayAccess); refusing here too means a button that was
 * missed on some screen answers with this plain sentence instead of sending a request that comes
 * back 403 "Your role cannot do that".
 */
export const VIEW_ONLY_MESSAGE = 'You have view-only access, so nothing can be changed here.';

async function request(method, path, body) {
  if (method !== 'GET' && getOperator()?.role === 'VIEWER')
    throw new ApiError(403, 'VIEW_ONLY', VIEW_ONLY_MESSAGE);
  const headers = { ...authHeader() };
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(BASE + path, {
    method,
    headers: Object.keys(headers).length ? headers : undefined,
    body: body ? JSON.stringify(body) : undefined,
    // A Google session authenticates with the HttpOnly f2f_admin cookie — sent on same-site
    // requests (console on fooducia.in → API on api.fooducia.in). The session token is no longer
    // kept in localStorage, so there is no auth header for it; authHeader() only carries the shared
    // operator token when that (sunset) path is used.
    credentials: 'include',
  });
  const isJson = (res.headers.get('content-type') || '').includes('application/json');
  const data = isJson ? await res.json() : await res.text();
  if (!res.ok) {
    const e = isJson && data?.error ? data.error : { code: 'HTTP', message: `HTTP ${res.status}` };
    signOutIfRejected(res.status);
    throw new ApiError(res.status, e.code, readable(e), e.details);
  }
  return data;
}

/**
 * Download a file (CSV export) WITH the admin auth header. A bare `<a href>` straight to the API
 * can't carry x-admin-token, so on the hosted panel every export button opened the API's JSON
 * `{"error":{"code":"UNAUTHENTICATED"}}` page instead of a file. Fetch it authenticated, then hand
 * the bytes to the browser as a download.
 * @param {string} path      API path (with query string)
 * @param {string} filename  name for the saved file
 */
async function download(path, filename) {
  const headers = { ...authHeader() };
  // credentials:'include' is what carries a Google sign-in: that session lives only in the HttpOnly
  // f2f_admin cookie, so without it the export went out unauthenticated, came back 401, and
  // signOutIfRejected() threw the operator onto the sign-in screen mid-shift (Packing sheet, driver
  // manifest, purchase list — every export). Same as request() above.
  const res = await fetch(BASE + path, {
    headers: Object.keys(headers).length ? headers : undefined,
    credentials: 'include',
  });
  if (!res.ok) {
    const isJson = (res.headers.get('content-type') || '').includes('application/json');
    const data = isJson ? await res.json().catch(() => null) : null;
    const e = data?.error || { code: 'HTTP', message: `HTTP ${res.status}` };
    signOutIfRejected(res.status);
    throw new ApiError(res.status, e.code, readable(e), e.details);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || 'export.xlsx';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export const api = {
  get: (p) => request('GET', p),
  post: (p, b) => request('POST', p, b),
  patch: (p, b) => request('PATCH', p, b),
  put: (p, b) => request('PUT', p, b),
  del: (p) => request('DELETE', p),
  /** Build a full URL to the API (for links that don't need auth). Exports use `download`. */
  url: (p) => BASE + p,
  download,
};
