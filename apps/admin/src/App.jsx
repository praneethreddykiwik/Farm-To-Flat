/**
 * Admin panel shell. Owner: Tharun. Real screens for the platform surface — dashboard, catalog,
 * pricing, communities/windows, orders, and the fulfilment board — talking to the same /api/v1 the
 * mobile app uses, and sharing the design language of the customer app (see styles/theme.css).
 */
import { useEffect, useState, lazy, Suspense } from 'react';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import { Background, ConfirmHost, TableSkeleton, Toaster } from './components/ui.jsx';
import { Sidebar } from './components/Sidebar.jsx';
import { RefundReasonHost } from './components/RefundReason.jsx';
import { IconLeaf, IconMenu } from './components/icons.jsx';
// Small, chrome-free public pages and the sign-in gate stay eager: they are tiny and on the
// critical path (the sign-in screen, a 404, the policy pages customers open from the app). PAGES is
// also read synchronously in Root to route, so it must load up front.
import { Join } from './screens/Join.jsx';
import { AINotice } from './screens/AINotice.jsx';
import { Privacy } from './screens/Privacy.jsx';
import { Terms } from './screens/Terms.jsx';
import { PolicyPage, PAGES } from './screens/PolicyPage.jsx';
import { SignIn } from './screens/SignIn.jsx';
import { NotFound } from './screens/NotFound.jsx';
import { getCredential, getOperator, getToken, onAuthChange } from './lib/auth.js';
import { isViewOnly, mayOpenPage } from './lib/nav-access.js';

/**
 * Defence in depth for the client router. The server is the real gate — every admin API answers 403
 * for a role that may not use a page — but a page a role cannot use should not mount at all: an
 * operator who types /wallets or /audit straight into the address bar gets the same not-found screen
 * the sidebar already implies, rather than a half-rendered page firing requests that all 403. Mirrors
 * Sidebar's own mayOpenPage(role, sharedToken) check exactly, so the menu and the router never drift.
 */
function Guarded({ path, children }) {
  const role = getOperator()?.role;
  const sharedToken = getCredential()?.kind === 'token';
  return mayOpenPage(path, role, sharedToken) ? children : <NotFound />;
}

// Every heavy route is code-split so the operator console no longer downloads all thirty-odd
// screens — and the public site's 3D Landing bundle — up front. That single eager import graph was
// what made the admin slow to first render; now each screen's code loads only when its route opens.
const named = (loader, name) => lazy(() => loader().then((m) => ({ default: m[name] })));
const Landing = named(() => import('./screens/Landing.jsx'), 'Landing');
const Dashboard = named(() => import('./screens/Dashboard.jsx'), 'Dashboard');
const Catalog = named(() => import('./screens/Catalog.jsx'), 'Catalog');
const Pricing = named(() => import('./screens/Pricing.jsx'), 'Pricing');
const Communities = named(() => import('./screens/Communities.jsx'), 'Communities');
const Demand = named(() => import('./screens/Demand.jsx'), 'Demand');
const Microgreens = named(() => import('./screens/Microgreens.jsx'), 'Microgreens');
const Subscribers = named(() => import('./screens/Subscribers.jsx'), 'Subscribers');
const Tracking = named(() => import('./screens/Tracking.jsx'), 'Tracking');
const Customers = named(() => import('./screens/Customers.jsx'), 'Customers');
const Orders = named(() => import('./screens/Orders.jsx'), 'Orders');
const Fulfilment = named(() => import('./screens/Fulfilment.jsx'), 'Fulfilment');
const Feedback = named(() => import('./screens/Feedback.jsx'), 'Feedback');
const Growth = named(() => import('./screens/Growth.jsx'), 'Growth');
const Leaderboard = named(() => import('./screens/Leaderboard.jsx'), 'Leaderboard');
const Insights = named(() => import('./screens/Insights.jsx'), 'Insights');
const Report = named(() => import('./screens/Report.jsx'), 'Report');
const Finance = named(() => import('./screens/Finance.jsx'), 'Finance');
const Statistics = named(() => import('./screens/Statistics.jsx'), 'Statistics');
const CustomerAnalytics = named(
  () => import('./screens/CustomerAnalytics.jsx'),
  'CustomerAnalytics',
);
const AiUsage = named(() => import('./screens/AiUsage.jsx'), 'AiUsage');
const Procurement = named(() => import('./screens/Procurement.jsx'), 'Procurement');
const Access = named(() => import('./screens/Access.jsx'), 'Access');
const Coupons = named(() => import('./screens/Coupons.jsx'), 'Coupons');
const Settings = named(() => import('./screens/Settings.jsx'), 'Settings');
const Charges = named(() => import('./screens/Charges.jsx'), 'Charges');
const Payments = lazy(() => import('./screens/Payments.jsx')); // default export
const Audit = named(() => import('./screens/Audit.jsx'), 'Audit');
const Wallets = named(() => import('./screens/Wallets.jsx'), 'Wallets');
const Alerts = named(() => import('./screens/Alerts.jsx'), 'Alerts');
const Tickets = named(() => import('./screens/Tickets.jsx'), 'Tickets');
const Bags = named(() => import('./screens/Bags.jsx'), 'Bags');

/** A light placeholder while a route's code-split chunk loads. */
const RouteFallback = () => (
  <div className="glass" style={{ padding: 24 }}>
    <TableSkeleton rows={6} />
  </div>
);

/** The operator app: sidebar + the admin screens. Everything except the public privacy page. */
function AdminShell() {
  // Phone-only nav drawer state. Closes itself on navigation and on Escape.
  const [navOpen, setNavOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => {
    setNavOpen(false);
  }, [pathname]);
  useEffect(() => {
    if (!navOpen) return undefined;
    const onKey = (e) => e.key === 'Escape' && setNavOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navOpen]);

  const viewOnly = isViewOnly(getOperator()?.role);
  // Drawers are drawn outside .shell, so the view-only rules hang off <body> too.
  useEffect(() => {
    document.body.classList.toggle('view-only', viewOnly);
    return () => document.body.classList.remove('view-only');
  }, [viewOnly]);

  return (
    <>
      <Background />
      {/* The mobile bar, the scrim and the rail all live INSIDE .shell on purpose: .shell is a
          stacking context (z-index:1), so a scrim outside it would always paint over the rail's
          z-index no matter how high it is — the open drawer showed up dimmed under the scrim. */}
      <div className={viewOnly ? 'shell view-only' : 'shell'}>
        {/* Mobile top bar — only shown by CSS under 900px */}
        <header className="mobilebar">
          <button
            className="mobilebar__btn"
            onClick={() => setNavOpen(true)}
            aria-label="Open menu"
            aria-expanded={navOpen}
          >
            <IconMenu size={22} />
          </button>
          <div className="mobilebar__brand">
            <IconLeaf size={18} style={{ color: 'var(--sprout)' }} />
            <span>Fooducia</span>
          </div>
        </header>
        {navOpen && <div className="rail-scrim" onClick={() => setNavOpen(false)} />}
        <Sidebar open={navOpen} onClose={() => setNavOpen(false)} />
        <main className="main">
          {viewOnly && (
            <div className="viewonly-note" role="note">
              <strong>View only.</strong> You can read orders, households and reports. Nothing can
              be changed from this login, and customers&rsquo; names, phone numbers and flats are
              hidden.
            </div>
          )}
          <Suspense fallback={<RouteFallback />}>
            <Routes>
              <Route
                path="/admin"
                element={
                  <Guarded path="/admin">
                    <Dashboard />
                  </Guarded>
                }
              />
              <Route
                path="/catalog"
                element={
                  <Guarded path="/catalog">
                    <Catalog />
                  </Guarded>
                }
              />
              <Route
                path="/pricing"
                element={
                  <Guarded path="/pricing">
                    <Pricing />
                  </Guarded>
                }
              />
              <Route
                path="/coupons"
                element={
                  <Guarded path="/coupons">
                    <Coupons />
                  </Guarded>
                }
              />
              <Route
                path="/communities"
                element={
                  <Guarded path="/communities">
                    <Communities />
                  </Guarded>
                }
              />
              <Route
                path="/demand"
                element={
                  <Guarded path="/demand">
                    <Demand />
                  </Guarded>
                }
              />
              <Route
                path="/microgreens"
                element={
                  <Guarded path="/microgreens">
                    <Microgreens />
                  </Guarded>
                }
              />
              <Route
                path="/subscribers"
                element={
                  <Guarded path="/subscribers">
                    <Subscribers />
                  </Guarded>
                }
              />
              <Route
                path="/tracking"
                element={
                  <Guarded path="/tracking">
                    <Tracking />
                  </Guarded>
                }
              />
              <Route
                path="/customers"
                element={
                  <Guarded path="/customers">
                    <Customers />
                  </Guarded>
                }
              />
              <Route
                path="/orders"
                element={
                  <Guarded path="/orders">
                    <Orders />
                  </Guarded>
                }
              />
              <Route
                path="/procurement"
                element={
                  <Guarded path="/procurement">
                    <Procurement />
                  </Guarded>
                }
              />
              <Route
                path="/fulfilment"
                element={
                  <Guarded path="/fulfilment">
                    <Fulfilment />
                  </Guarded>
                }
              />
              <Route
                path="/bags"
                element={
                  <Guarded path="/bags">
                    <Bags />
                  </Guarded>
                }
              />
              {/* /complaints is the old address: it opens Feedback on the Complaints tab. */}
              <Route
                path="/complaints"
                element={
                  <Guarded path="/complaints">
                    <Feedback />
                  </Guarded>
                }
              />
              <Route
                path="/feedback"
                element={
                  <Guarded path="/feedback">
                    <Feedback />
                  </Guarded>
                }
              />
              <Route
                path="/growth"
                element={
                  <Guarded path="/growth">
                    <Growth />
                  </Guarded>
                }
              />
              <Route
                path="/leaderboard"
                element={
                  <Guarded path="/leaderboard">
                    <Leaderboard />
                  </Guarded>
                }
              />
              <Route
                path="/insights"
                element={
                  <Guarded path="/insights">
                    <Insights />
                  </Guarded>
                }
              />
              <Route
                path="/report"
                element={
                  <Guarded path="/report">
                    <Report />
                  </Guarded>
                }
              />
              <Route
                path="/finance"
                element={
                  <Guarded path="/finance">
                    <Finance />
                  </Guarded>
                }
              />
              <Route
                path="/stats"
                element={
                  <Guarded path="/stats">
                    <Statistics />
                  </Guarded>
                }
              />
              <Route
                path="/customer-analytics"
                element={
                  <Guarded path="/customer-analytics">
                    <CustomerAnalytics />
                  </Guarded>
                }
              />
              <Route
                path="/ai-usage"
                element={
                  <Guarded path="/ai-usage">
                    <AiUsage />
                  </Guarded>
                }
              />
              <Route
                path="/access"
                element={
                  <Guarded path="/access">
                    <Access />
                  </Guarded>
                }
              />
              <Route
                path="/settings"
                element={
                  <Guarded path="/settings">
                    <Settings />
                  </Guarded>
                }
              />
              <Route
                path="/charges"
                element={
                  <Guarded path="/charges">
                    <Charges />
                  </Guarded>
                }
              />
              <Route
                path="/payments"
                element={
                  <Guarded path="/payments">
                    <Payments />
                  </Guarded>
                }
              />
              <Route
                path="/audit"
                element={
                  <Guarded path="/audit">
                    <Audit />
                  </Guarded>
                }
              />
              <Route
                path="/wallets"
                element={
                  <Guarded path="/wallets">
                    <Wallets />
                  </Guarded>
                }
              />
              <Route
                path="/alerts"
                element={
                  <Guarded path="/alerts">
                    <Alerts />
                  </Guarded>
                }
              />
              <Route
                path="/tickets"
                element={
                  <Guarded path="/tickets">
                    <Tickets />
                  </Guarded>
                }
              />
            </Routes>
          </Suspense>
        </main>
      </div>
      <Toaster />
      <ConfirmHost />
      <RefundReasonHost />
    </>
  );
}

/** Addresses that are public and chrome-free: no sidebar, no sign-in, customer-facing titles. */
const PUBLIC = new Set([
  '/',
  '/privacy',
  '/terms',
  '/join',
  '/go',
  '/ai-notice',
  ...Object.keys(PAGES).map((p) => `/${p}`),
]);

/**
 * The operator console lives ONLY at these addresses. Anything else — /mm, a typo, a probe — is a
 * 404, not the sign-in screen. Previously every unmatched path fell through to <SignIn/>, so the
 * whole domain looked like a login wall and leaked the fact that an operator panel exists.
 */
const ADMIN_PATHS = new Set([
  '/admin',
  '/customer-analytics',
  '/ai-usage',
  '/catalog',
  '/pricing',
  '/coupons',
  '/communities',
  '/demand',
  '/microgreens',
  '/subscribers',
  '/tracking',
  '/customers',
  '/orders',
  '/procurement',
  '/fulfilment',
  '/bags',
  '/complaints',
  '/feedback',
  '/growth',
  '/leaderboard',
  '/insights',
  '/report',
  '/finance',
  '/stats',
  '/access',
  '/settings',
  '/charges',
  '/payments',
  '/audit',
  '/wallets',
  '/alerts',
  '/tickets',
]);

function Root() {
  // /privacy and /terms are public and chrome-free — customers open them from the app, so no
  // sidebar and no login.
  const { pathname } = useLocation();
  // Re-render whenever the token is stored or dropped, so signing in swaps the gate for the shell
  // and a rejected token (rotated on the API host) drops straight back to the gate mid-session.
  const [token, setTokenState] = useState(getToken);
  useEffect(() => onAuthChange(() => setTokenState(getToken())), []);

  // The tab title is the customer site's by default (it is what `/` serves). An operator on the
  // console should not be looking at a marketing headline in their tab strip.
  useEffect(() => {
    const policy = PAGES[pathname.slice(1)];
    document.title = policy
      ? `${policy.title.en} · Fooducia`
      : ADMIN_PATHS.has(pathname)
        ? 'Fooducia · Operations'
        : pathname === '/join' || pathname === '/go'
          ? 'Your Fooducia code'
          : pathname === '/ai-notice'
            ? 'AI Notice · Fooducia'
            : !PUBLIC.has(pathname)
              ? 'Page not found · Fooducia'
              : 'Fooducia — vegetables harvested overnight';
  }, [pathname]);

  // The customer-facing site is what `/` is for now. The operator panel lives at /admin and the
  // screens below it; operators type that address, it is not linked from the public page.
  if (pathname === '/')
    return (
      <Suspense fallback={null}>
        <Landing />
      </Suspense>
    );
  if (pathname === '/privacy') return <Privacy />;
  if (pathname === '/terms') return <Terms />;
  // A promoter's QR card and a neighbour's invite link land here: the code, and where to get the app.
  if (pathname === '/join' || pathname === '/go') return <Join />;
  if (pathname === '/ai-notice') return <AINotice />;
  // /refunds, /shipping, /contact — views onto the Terms sections. Public, like the two above.
  const policy = pathname.slice(1);
  if (PAGES[policy]) return <PolicyPage page={policy} />;
  // The operator console is reachable only at its own addresses. Everything else is a real 404,
  // so random URLs no longer surface the sign-in gate.
  if (ADMIN_PATHS.has(pathname)) return token ? <AdminShell /> : <SignIn />;
  return <NotFound />;
}

export function App() {
  return (
    <BrowserRouter>
      <Root />
    </BrowserRouter>
  );
}
