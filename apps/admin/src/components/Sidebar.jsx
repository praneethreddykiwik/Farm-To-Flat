/**
 * Forest nav rail. Sections mirror the operator's day: overview first, then the catalog surfaces
 * (products, pricing, communities), then the live work (orders, fulfilment).
 *
 * On desktop it's a fixed rail. On phones (≤ 900px) it's an off-canvas drawer opened from the
 * hamburger in the mobile top bar — before this the rail was simply `display:none` on small screens,
 * leaving no way to navigate the panel from a phone.
 */
import { NavLink, useLocation } from 'react-router-dom';
import {
  IconBasket,
  IconBox,
  IconBook,
  IconBulb,
  IconLedger,
  IconLeaf,
  IconStar,
  IconTrend,
  IconTrophy,
  IconCatalog,
  IconChart,
  IconDash,
  IconLifeBuoy,
  IconMap,
  IconPin,
  IconReceipt,
  IconShield,
  IconRupee,
  IconTag,
  IconTicket,
  IconTruck,
  IconUsers,
  IconX,
} from './icons.jsx';
import { clearToken, getCredential, getOperator } from '../lib/auth.js';
import { mayOpenPage } from '../lib/nav-access.js';
import mark from '../assets/fooducia-mark.png';

const NAV = [
  { section: 'Overview' },
  { to: '/admin', label: 'Dashboard', icon: IconDash, end: true },
  { to: '/customer-analytics', label: 'Customer analytics', icon: IconUsers },
  // Every AI model the app uses: our own (Drishti) and the outside services.
  { to: '/ai-usage', label: 'AI usage', icon: IconBulb },
  { section: 'Catalog' },
  { to: '/catalog', label: 'Products', icon: IconCatalog },
  { to: '/pricing', label: 'Pricing & margins', icon: IconTag },
  { to: '/coupons', label: 'Coupons', icon: IconTicket },
  { to: '/communities', label: 'Communities', icon: IconMap },
  { to: '/demand', label: 'Demand', icon: IconPin },
  { section: 'Microgreens' },
  { to: '/microgreens', label: 'Subscriptions setup', icon: IconLeaf },
  { to: '/subscribers', label: 'Subscribers', icon: IconUsers },
  { to: '/tracking', label: 'Box tracking', icon: IconTruck },
  { section: 'Operations' },
  { to: '/alerts', label: 'Alerts', icon: IconShield },
  { to: '/orders', label: 'Orders', icon: IconReceipt },
  { to: '/customers', label: 'Customers', icon: IconUsers },
  { to: '/procurement', label: 'Procurement', icon: IconBasket },
  { to: '/fulfilment', label: 'Fulfilment', icon: IconTruck },
  { to: '/bags', label: 'Bags', icon: IconBox },
  // Feedback holds ratings and the complaints queue; /complaints opens it on that tab.
  { to: '/feedback', label: 'Feedback', icon: IconStar, also: ['/complaints'] },
  // Problems with using the app (not one delivery): raised by customers, answered here.
  { to: '/tickets', label: 'Support tickets', icon: IconLifeBuoy },
  { to: '/stats', label: 'Statistics', icon: IconChart },
  { section: 'Referrals & reports' },
  { to: '/growth', label: 'Referral program', icon: IconTrend },
  { to: '/leaderboard', label: 'Leaderboard', icon: IconTrophy },
  { to: '/insights', label: 'Weekly insights', icon: IconBulb },
  { to: '/report', label: 'Friday report', icon: IconChart },
  { to: '/finance', label: 'Finance', icon: IconLedger },
  { section: 'Admin' },
  { to: '/access', label: 'Access & roles', icon: IconShield },
  { to: '/payments', label: 'Payments & COD', icon: IconRupee },
  { to: '/charges', label: 'Fees & tax', icon: IconReceipt },
  { to: '/settings', label: 'Support contact', icon: IconLifeBuoy },
  { to: '/wallets', label: 'Wallet balances', icon: IconRupee },
  { to: '/audit', label: 'Audit log', icon: IconBook },
];

/**
 * @param {{ open?: boolean, onClose?: () => void }} props  `open` only matters on phones.
 */
export function Sidebar({ open = false, onClose }) {
  const { pathname } = useLocation();
  const role = getOperator()?.role;
  const sharedToken = getCredential()?.kind === 'token';
  // Only the pages this role can use, and no heading left standing over an empty group.
  const nav = NAV.filter((item) => item.section || mayOpenPage(item.to, role, sharedToken)).filter(
    (item, i, all) => !item.section || (all[i + 1] && !all[i + 1].section),
  );
  return (
    <nav className={`rail${open ? ' rail--open' : ''}`} aria-label="Main">
      <div className="brand">
        <div className="brand__mark">
          <img
            src={mark}
            alt=""
            width={26}
            height={26}
            style={{ display: 'block', objectFit: 'contain' }}
          />
        </div>
        <div style={{ flex: 1 }}>
          <div className="brand__name">Fooducia</div>
          <div className="brand__sub">Operations</div>
        </div>
        {onClose && (
          <button className="rail__close" onClick={onClose} aria-label="Close menu">
            <IconX size={18} />
          </button>
        )}
      </div>

      <div className="nav">
        {nav.map((item, i) =>
          item.section ? (
            <div className="nav__label" key={`s${i}`}>
              {item.section}
            </div>
          ) : (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              onClick={onClose}
              className={({ isActive }) =>
                `nav__item${isActive || item.also?.includes(pathname) ? ' is-active' : ''}`
              }
            >
              <item.icon size={19} />
              {item.label}
            </NavLink>
          ),
        )}
      </div>

      <div className="rail__spacer" />
      <div className="rail__foot">
        <div className="rail__avatar">TH</div>
        <div style={{ lineHeight: 1.2, flex: 1 }}>
          <div style={{ fontSize: 13.5, fontWeight: 600 }}>Operations</div>
          <div style={{ fontSize: 11, color: 'rgba(243,245,239,0.5)' }}>Hyderabad · live</div>
        </div>
        {/* Signing out clears the stored token — the only way to hand this browser back. */}
        <button
          type="button"
          onClick={clearToken}
          title="Sign out"
          aria-label="Sign out"
          style={{
            background: 'transparent',
            border: 'none',
            padding: 6,
            cursor: 'pointer',
            color: 'rgba(243,245,239,0.5)',
            display: 'flex',
          }}
        >
          <IconX size={17} />
        </button>
      </div>
    </nav>
  );
}
