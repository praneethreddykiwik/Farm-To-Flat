/**
 * Which admin pages a staff role can actually use (security audit, 21 Nov 2026, S8-01).
 *
 * The server is the real gate: every admin API call is checked by `roleMayAccess` in
 * apps/api/src/routes/admin/auth.js and answers 403 otherwise. This only hides the pages a role
 * would open to an empty, refused screen, so a packer or buyer sees just their own work. It mirrors
 * those server rules; if they disagree, the server still wins.
 */
import { getOperator } from './auth.js';

const ADMIN_UP = ['ADMIN', 'SUPER_ADMIN'];

/** Page → the roles that may open it. A page not listed is for admins only. */
const PAGE_ROLES = {
  // Console KPIs: every staff role (the /metrics rule is open to all of them).
  '/admin': ['ADMIN', 'SUPER_ADMIN', 'PROCUREMENT', 'FULFILMENT'],
  '/procurement': ['ADMIN', 'SUPER_ADMIN', 'PROCUREMENT'],
  // The fulfilment board and the orders list both read /orders, which the delivery role may use.
  '/fulfilment': ['ADMIN', 'SUPER_ADMIN', 'FULFILMENT'],
  '/orders': ['ADMIN', 'SUPER_ADMIN', 'FULFILMENT'],
  // Owner only on the server.
  '/audit': ['SUPER_ADMIN'],
  '/wallets': ['SUPER_ADMIN'],
};

/**
 * The pages the View only role (the launch agency) reads. Each one loads only routes the server's
 * viewerMayAccess allows; the menu test (api/test/admin-nav-parity.test.js) keeps the two in step.
 * Not here: Fulfilment (the packing and door-to-door board is operations, not reporting), Access,
 * Settings, Payments, Audit, Wallets, Alerts, Tickets.
 */
const VIEWER_PAGES = new Set([
  '/admin',
  // Customer analytics reads /insights/customers (aggregates and customer keys, no PII).
  '/customer-analytics',
  '/orders',
  '/customers',
  '/communities',
  '/demand',
  '/catalog',
  '/pricing',
  '/coupons',
  '/charges',
  '/procurement',
  '/complaints',
  '/feedback',
  '/stats',
  '/growth',
  '/leaderboard',
  '/insights',
  '/report',
  '/finance',
  // Reusable bags (Build List row 4): counts per household and community, names masked.
  '/bags',
]);

/** True for the View only role: the panel shows everything it opens as read-only. */
export const isViewOnly = (role) => role === 'VIEWER';

/**
 * @param {string} path  a page address, e.g. '/finance'
 * @param {string|null|undefined} role  the signed-in operator's role
 * @param {boolean} [sharedToken]  signed in with the old shared operator token (full access while it
 *   is still accepted; the server refuses it once ADMIN_TOKEN_SUNSET=1)
 */
export function mayOpenPage(path, role, sharedToken = false) {
  if (sharedToken) return true;
  if (!role) return false;
  if (role === 'VIEWER') return VIEWER_PAGES.has(path);
  return (PAGE_ROLES[path] || ADMIN_UP).includes(role);
}

/** True while the signed-in operator is View only (read per call, so a sign-out takes effect). */
export const viewOnlyNow = () => isViewOnly(getOperator()?.role);
