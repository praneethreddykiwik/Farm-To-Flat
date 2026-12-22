/**
 * Admin panel shell. Owner: Tharun. Real screens for the platform surface — dashboard, catalog,
 * pricing, communities/windows, orders, and the fulfilment board — talking to the same /api/v1 the
 * mobile app uses, and sharing the design language of the customer app (see styles/theme.css).
 */
import { useEffect, useState } from 'react';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import { Background, ConfirmHost, Toaster } from './components/ui.jsx';
import { Sidebar } from './components/Sidebar.jsx';
import { RefundReasonHost } from './components/RefundReason.jsx';
import { IconLeaf, IconMenu } from './components/icons.jsx';
import { Dashboard } from './screens/Dashboard.jsx';
import { Catalog } from './screens/Catalog.jsx';
import { Pricing } from './screens/Pricing.jsx';
import { Communities } from './screens/Communities.jsx';
import { Demand } from './screens/Demand.jsx';
import { Microgreens } from './screens/Microgreens.jsx';
import { Customers } from './screens/Customers.jsx';
import { Orders } from './screens/Orders.jsx';
import { Fulfilment } from './screens/Fulfilment.jsx';
import { Feedback } from './screens/Feedback.jsx';
import { Growth } from './screens/Growth.jsx';
import { Leaderboard } from './screens/Leaderboard.jsx';
import { Insights } from './screens/Insights.jsx';
import { Report } from './screens/Report.jsx';
import { Finance } from './screens/Finance.jsx';
import { Join } from './screens/Join.jsx';
import { AINotice } from './screens/AINotice.jsx';
import { Statistics } from './screens/Statistics.jsx';
import { CustomerAnalytics } from './screens/CustomerAnalytics.jsx';
import { AiUsage } from './screens/AiUsage.jsx';
import { Procurement } from './screens/Procurement.jsx';
import { Access } from './screens/Access.jsx';
import { Coupons } from './screens/Coupons.jsx';
import { Settings } from './screens/Settings.jsx';
import { Charges } from './screens/Charges.jsx';
import Payments from './screens/Payments.jsx';
import { Audit } from './screens/Audit.jsx';
import { Wallets } from './screens/Wallets.jsx';
import { Alerts } from './screens/Alerts.jsx';
import { Tickets } from './screens/Tickets.jsx';
import { Bags } from './screens/Bags.jsx';
import { Privacy } from './screens/Privacy.jsx';
import { Terms } from './screens/Terms.jsx';
import { PolicyPage, PAGES } from './screens/PolicyPage.jsx';
import { SignIn } from './screens/SignIn.jsx';
import { Landing } from './screens/Landing.jsx';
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
  if (pathname === '/') return <Landing />;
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
