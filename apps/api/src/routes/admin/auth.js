import { resolveAccess, getCustomer } from '../../customer-store.js';
import { verifyAdminSession } from '../../lib/admin-session.js';
import { readAdminCookie } from '../../lib/admin-cookie.js';
import { roleForEmail } from '../../lib/admin-directory.js';
import { findStaffByMobile } from '../../access-store.js';
import { ROLE_META } from '../../lib/roles.js';
import { IS_PROD } from '../../lib/env.js';
import { fail } from '../../http.js';

/**
 * Admin auth. Three ways in:
 *   1) A Google-signed-in operator via `x-admin-session` — issued by POST /admin/auth/google after
 *      Google's own ID token verified AND the address was found on ADMIN_GOOGLE_EMAILS.
 *   2) A logged-in STAFF member (the app's ops console AND the web panel) — their own Bearer session
 *      resolves to a staff role. No shared secret involved.
 *   3) The shared operator token via `x-admin-token: <ADMIN_TOKEN>` — for scripts/tools. Treated as
 *      SUPER_ADMIN. With no ADMIN_TOKEN set it stays open in dev (also SUPER_ADMIN) but fails CLOSED
 *      in production.
 * Sets `req.staff = { role, ... }` for adminAuthorize below.
 * @type {ExpressHandler}
 */
export function adminAuth(req, res, next) {
  // 1) a Google-signed-in operator.
  // The role is re-read from the allowlist on EVERY request rather than trusted from the token.
  // The token is valid for twelve hours, so a role carried inside it would keep working for twelve
  // hours after someone was removed from ADMIN_GOOGLE_EMAILS — which is the whole point of removing
  // them. Re-reading makes revocation take effect on the next request.
  const sessionToken = req.header('x-admin-session') || readAdminCookie(req);
  if (sessionToken) {
    const session = verifyAdminSession(sessionToken);
    const role = session ? roleForEmail(session.email) : null;
    if (!role)
      return res.status(401).json({
        error: { code: 'UNAUTHENTICATED', message: 'That sign-in has expired. Sign in again.' },
      });
    req.staff = { role, email: session.email, name: session.name, viaGoogle: true };
    return next();
  }

  // 2) a signed-in staff member
  const authz = req.headers.authorization || '';
  const bearer = authz.startsWith('Bearer ') ? authz.slice(7) : null;
  if (bearer) {
    const cid = resolveAccess(bearer);
    const customer = cid ? getCustomer(cid) : null;
    const staff = customer ? findStaffByMobile(customer.mobile) : null;
    if (staff) {
      req.staff = staff;
      return next();
    }
    // A Bearer that is NOT a staff member is a customer (or a dead token): refuse outright. It must
    // never fall through to the dev "no ADMIN_TOKEN → open" shortcut below.
    return res
      .status(401)
      .json({ error: { code: 'UNAUTHENTICATED', message: 'Admin sign-in required.' } });
  }

  // 3) the shared operator token
  //
  // It identifies NOBODY. Every action taken with it is attributable only to "someone who had
  // the token", it bypasses the Google allowlist entirely, and it cannot be revoked for one
  // person. It exists because it was the only way in before Google sign-in worked.
  //
  // ADMIN_TOKEN_SUNSET=1 (or 'true') turns it off. That is the last step of this migration and it is
  // deliberately a separate switch: turning it off before Google is proven working would lock
  // everyone out of the console, so it must be a decision taken after, not a side effect.
  if (tokenSunset())
    return res.status(401).json({
      error: {
        code: 'UNAUTHENTICATED',
        message: 'Sign in with your Google account.',
      },
    });
  const required = process.env.ADMIN_TOKEN;
  if (!required) {
    if (IS_PROD) {
      return res.status(503).json({
        error: { code: 'ADMIN_NOT_CONFIGURED', message: 'Admin auth is not configured.' },
      });
    }
    req.staff = { role: 'SUPER_ADMIN', viaToken: true, dev: true };
    return next();
  }
  if (safeEqual(req.header('x-admin-token') || '', required)) {
    req.staff = { role: 'SUPER_ADMIN', viaToken: true };
    return next();
  }
  return res
    .status(401)
    .json({ error: { code: 'UNAUTHENTICATED', message: 'Admin sign-in required.' } });
}

/**
 * Is the shared token switched off? '1' or 'true' (any case). Security pentest 21 Nov 2026: only
 * '1' used to count, so an owner who wrote ADMIN_TOKEN_SUNSET=true believed the token was dead while
 * it still opened the console as SUPER_ADMIN. Exported so /auth/config reports the same answer.
 */
export function tokenSunset() {
  const v = String(process.env.ADMIN_TOKEN_SUNSET || '')
    .trim()
    .toLowerCase();
  return v === '1' || v === 'true';
}

/** Constant-time string compare so the shared token can't be guessed byte-by-byte via timing. */
function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i += 1) diff |= x[i] ^ y[i];
  return diff === 0;
}

const ADMIN_UP = ['ADMIN', 'SUPER_ADMIN'];

/**
 * What each admin route needs. `sections` = any of the role's ROLE_META sections; `roles` = an
 * explicit role list; `null` = any staff member. Evaluated top-down, first match wins; anything not
 * listed requires ADMIN or above (deny by default). SUPER_ADMIN always passes.
 *
 * Before this, adminAuth only checked "is a staff member" — a FULFILMENT driver could edit prices,
 * read margin analytics and grant themselves SUPER_ADMIN (all verified with live requests).
 */
const RULES = [
  { when: (p) => p.startsWith('/metrics'), roles: null }, // console KPIs: every staff role
  // Customer notes are READ-ONLY and both working roles need them: the buyer reads the item notes
  // before the market, the delivery team reads the door instructions. Listed before the general
  // /orders rule, which would otherwise shut the buyer out of the very thing they have to shop to.
  {
    when: (p, m) => p === '/orders/notes' && m === 'GET',
    sections: ['orders', 'fulfilment', 'procurement'],
  },
  // Both of these sit BEFORE the general /orders rule, which grants the fulfilment and procurement
  // sections — a delivery driver must not be able to refund 31 orders in one request, and the audit
  // trail exists to be read by the person everyone else answers to, not by everyone.
  // SUPER_ADMIN short-circuits roleMayAccess above, so an empty roles list means "super only".
  { when: (p) => p === '/orders/close-stale', roles: [] },
  { when: (p) => p.startsWith('/audit'), roles: [] },
  // Every customer's wallet balance and where it came from: owner only.
  { when: (p) => p.startsWith('/wallet-audit'), roles: [] },
  // Who may open the admin panel with Google is as sensitive as it gets: an ADMIN who could add
  // addresses could grant access to anyone. Owner only.
  { when: (p) => p.startsWith('/admin-emails'), roles: [] },
  // Deliberately throws. Harmless, but there is no reason for anyone but the owner to be able
  // to put noise in the error tracker.
  { when: (p) => p === '/sentry-test', roles: [] },
  // Correcting where an order came from changes promoter and referral credit: admins, not drivers.
  { when: (p, m) => /^\/orders\/[^/]+\/source$/.test(p) && m !== 'GET', roles: ADMIN_UP },
  // Lifting a wrong-code lock on a door hand-over: not the delivery role that typed the codes
  // (review #30, 21 Nov 2026).
  { when: (p) => /^\/orders\/[^/]+\/deliver-unlock$/.test(p), roles: ADMIN_UP },
  // Moving money in a wallet, and deleting someone's account on their behalf: owner only.
  { when: (p, m) => /^\/customers\/[^/]+\/wallet$/.test(p) && m !== 'GET', roles: [] },
  { when: (p, m) => /^\/customers\/[^/]+\/deletion$/.test(p) && m !== 'GET', roles: [] },
  { when: (p) => p.startsWith('/orders'), sections: ['orders', 'fulfilment'] },
  { when: (p, m) => p === '/procurement/settings' && m !== 'GET', roles: ADMIN_UP },
  { when: (p) => p === '/procurement/approve' || p === '/procurement/approvals', roles: ADMIN_UP },
  { when: (p) => p.startsWith('/procurement'), sections: ['procurement'] },
  { when: (p) => p.startsWith('/products'), sections: ['products'] },
  { when: (p) => p.startsWith('/categories'), sections: ['products'] },
  { when: (p) => p.startsWith('/communities'), sections: ['communities'] },
  // Where to deliver next is the communities decision seen from the other side — and this list
  // carries the names and mobile numbers of people who asked, so it is deliberately NOT open to the
  // delivery or purchasing roles.
  { when: (p) => p.startsWith('/demand'), sections: ['communities'] },
  // Every customer's order history in one place. Admins only: the packer and the buyer see the
  // orders they have to act on, on their own boards, and have no need of the whole book.
  { when: (p) => p.startsWith('/customers'), roles: ADMIN_UP },
  { when: (p) => p.startsWith('/analytics'), sections: ['statistics'] },
  { when: (p) => p.startsWith('/access'), roles: ADMIN_UP },
  { when: (p) => p.startsWith('/coupons'), roles: ADMIN_UP },
  { when: (p) => p.startsWith('/support'), roles: ADMIN_UP },
  // Support tickets carry what customers wrote about their problems: admins answer them.
  { when: (p) => p.startsWith('/tickets'), roles: ADMIN_UP },
  // What customers are charged is not a thing an operator changes in passing.
  { when: (p) => p.startsWith('/charges'), roles: ADMIN_UP },
  // Microgreens setup — packs/prices (M2) and the module settings (M3): configuration, admins only.
  { when: (p) => p.startsWith('/microgreens'), roles: ADMIN_UP },
];

/**
 * What the View only role may read (App Build List item 7: "read access to reports and settings";
 * Run-through 8 Dec: "orders, households, reports"). An ALLOW list, unlike RULES: anything not here
 * is refused, so a route added later stays shut to the agency until someone decides otherwise.
 * Reading only — every method other than GET/HEAD is refused before this list is consulted.
 * What comes back is masked by lib/viewer-mask.js: no names, phone numbers, emails or flats.
 *
 * Deliberately NOT here:
 *   /orders/export.*, /orders/notes  files and door instructions carry addresses and free text
 *   /customer-lookup, /customers/:key/account, /deletions  finding or managing one person
 *   /access, /admin-emails, /audit, /wallet-audit, /otp-status, /sentry-test  owner's business
 *   /payment-*, /payments-status, /alerts  payment keys and the money-trouble queue
 *   /tickets, /support  what customers wrote to us, and our contact settings
 */
const VIEWER_READS = [
  (p) => p === '/metrics',
  (p) => p === '/orders' || /^\/orders\/[^/]+(\/source)?$/.test(p),
  (p) => p === '/customers' || /^\/customers\/[^/]+$/.test(p),
  (p) => p.startsWith('/communities'),
  (p) => p.startsWith('/demand'),
  (p) => p === '/categories' || p === '/products' || /^\/products\/[^/]+\/knowledge$/.test(p),
  (p) => p.startsWith('/analytics') || p.startsWith('/insights'),
  (p) => p === '/report/weekly' || p === '/report/weekly.xlsx',
  (p) => p === '/business/status' || p.startsWith('/business/settings/'),
  (p) => p === '/business/reminders/preview',
  (p) => p.startsWith('/growth'),
  (p) => p.startsWith('/finance'),
  (p) => p === '/charges' || p === '/coupons',
  (p) => p.startsWith('/procurement'),
  (p) => p.startsWith('/feedback'),
  (p) => p === '/events' || p === '/issues',
  // Community leaderboard (WP-17): unlock progress, the boards and month-end winners — names,
  // numbers and flats masked. Not /leaderboard/exclusions: that is a list of staff households.
  (p) => p === '/leaderboard' || p === '/leaderboard/boards' || p === '/leaderboard/months',
  // Reusable bags (Build List row 4): counts per household and community; names masked.
  (p) => p === '/bags',
];
const READ_METHODS = new Set(['GET', 'HEAD']);

/** Pure check for the View only role, exported for tests. `p` is already canonical. */
export function viewerMayAccess(p, method) {
  if (!READ_METHODS.has(String(method).toUpperCase())) return false;
  // /orders/export.csv would match the one-order pattern; it is a file of addresses, so not here.
  if (/^\/orders\/export\./.test(p) || p === '/orders/notes') return false;
  return VIEWER_READS.some((ok) => ok(p));
}

/** Pure check, exported for tests. */
export function roleMayAccess(role, path, method) {
  if (!role || !ROLE_META[role]) return false;
  if (role === 'SUPER_ADMIN') return true;
  // Match on the canonical path Express actually dispatched on, not the raw URL path. Express
  // routing is non-strict and case-insensitive, so '/orders/close-stale/' and '/orders/Close-Stale'
  // reach the same handler — but the exact-match RULES below use `===`, so without normalising, a
  // trailing slash or case change would miss the SUPER_ADMIN/ADMIN gate and fall through to a
  // broader prefix rule (a FULFILMENT driver reaching the bulk refund, PROCUREMENT self-approving).
  // Every RULE literal is a lower-case canonical path, so lower-casing here is safe.
  const p = (String(path).replace(/\/+$/, '') || '/').toLowerCase();
  if (role === 'VIEWER') return viewerMayAccess(p, method);
  const rule = RULES.find((r) => r.when(p, method));
  if (!rule) return ADMIN_UP.includes(role);
  if (rule.roles === null) return true;
  if (rule.roles) return rule.roles.includes(role);
  const mine = ROLE_META[role].sections || [];
  return rule.sections.some((s) => mine.includes(s));
}

/** @type {ExpressHandler} */
export function adminAuthorize(req, _res, next) {
  const role = req.staff?.role;
  if (!roleMayAccess(role, req.path, req.method))
    return next(fail(403, 'FORBIDDEN', 'Your role cannot do that.'));
  if (needsGoogle(req))
    return next(
      fail(
        403,
        'GOOGLE_SIGNIN_REQUIRED',
        'Sign in to the admin panel with your Google account to do this.',
      ),
    );
  next();
}

/**
 * Review #25 (21 Nov 2026): ADMIN and SUPER_ADMIN power — moving wallet money, refunds, granting
 * roles — rested on the phone code alone, so a SIM swap or a guessed code was enough. The owner can
 * now require a Google sign-in for those roles, without a deploy, through ADMIN_REQUIRE_GOOGLE:
 *   unset / 'off' — as before (default, so nothing changes until the owner decides);
 *   'money'       — phone-signed-in admins keep the console, but the money-moving and role-granting
 *                   routes need Google;
 *   'all'         — phone-signed-in ADMIN / SUPER_ADMIN cannot use admin routes at all.
 * Delivery and purchasing staff are never affected; they keep signing in with their phone.
 * The shared ADMIN_TOKEN is not affected either (see ADMIN_TOKEN_SUNSET for that).
 */
const MONEY_ROUTES = [
  (p, m) => /^\/customers\/[^/]+\/(wallet|deletion)$/.test(p) && m !== 'GET',
  (p) => p === '/orders/close-stale',
  (p, m) => /^\/orders\/[^/]+\/(refund|cancel)$/.test(p) && m !== 'GET',
  // Approving a customer's cancellation refunds their wallet and Razorpay (security pentest 21 Nov
  // 2026: the rule above names routes that do not exist, so the real refund path was ungated).
  // /orders/advance and /orders/:id/status refund only when the body says CANCELLED, and the body is
  // not parsed yet at this point — those two are gated in the handler by assertMayCancelOrders.
  (p, m) => /^\/orders\/[^/]+\/cancel-decision$/.test(p) && m !== 'GET',
  (p, m) => p.startsWith('/access') && m !== 'GET',
  (p, m) => p.startsWith('/admin-emails') && m !== 'GET',
];
/** The ADMIN_REQUIRE_GOOGLE mode that applies to this caller, or null if none does. */
function googleModeFor(req) {
  const mode = String(process.env.ADMIN_REQUIRE_GOOGLE || 'off').toLowerCase();
  if (mode !== 'money' && mode !== 'all') return null;
  const staff = req.staff;
  if (!staff || staff.viaGoogle || !staff.mobile) return null; // Google session or shared token
  if (!ADMIN_UP.includes(staff.role)) return null;
  return mode;
}
export function needsGoogle(req) {
  const mode = googleModeFor(req);
  if (!mode) return false;
  if (mode === 'all') return true;
  const p = String(req.path || '')
    .toLowerCase()
    .replace(/\/+$/, '');
  return MONEY_ROUTES.some((rule) => rule(p, req.method));
}

/**
 * Moving an order to CANCELLED refunds the wallet and Razorpay, so it is admin power — security
 * pentest 21 Nov 2026: a FULFILMENT driver could cancel-and-refund up to 500 orders in one
 * /orders/advance request (the very thing close-stale is owner-only to prevent), and one at a time
 * through PATCH /orders/:id/status. The /orders RULE cannot see it: it depends on the body, which is
 * parsed after adminAuthorize, so the status routes call this before doing anything. Approving a
 * customer's OWN cancellation request (/orders/:id/cancel-decision) stays with the fulfilment board.
 * Also applies the ADMIN_REQUIRE_GOOGLE=money gate to these two routes for the same reason.
 */
export function assertMayCancelOrders(req) {
  if (!ADMIN_UP.includes(req.staff?.role))
    throw fail(403, 'FORBIDDEN', 'Your role cannot do that.');
  // 'all' never reaches a handler (adminAuthorize refused it), so a mode here means 'money'.
  if (googleModeFor(req))
    throw fail(
      403,
      'GOOGLE_SIGNIN_REQUIRED',
      'Sign in to the admin panel with your Google account to do this.',
    );
}
