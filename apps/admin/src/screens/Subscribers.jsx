/**
 * Subscribers — the ops view of every microgreens subscription, so a paid box can be delivered by
 * hand until the automated box→order pipeline exists. Read-only.
 *
 * Talks to GET /admin/microgreens/subscriptions. Use the next-box date and the mobile number to plan
 * each week's deliveries; the amount paid is the first month captured at sign-up.
 */
import { useMemo } from 'react';
import { useResource } from '../lib/useApi.js';
import { ErrorNote, StatusBadge, Stat, TableSkeleton } from '../components/ui.jsx';
import { IconLeaf, IconUsers, IconTruck } from '../components/icons.jsx';
import { toRupees } from '../lib/format.js';

const SIZE_LABELS = { single: 'Single', couple: 'Couple', family: 'Family' };
const rupees = (paise) => `₹${Number(toRupees(paise || 0)).toLocaleString('en-IN')}`;
const addDays = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

export function Subscribers() {
  const { data, loading, error, reload } = useResource('/admin/microgreens/subscriptions');
  const subs = useMemo(() => data?.subscriptions || [], [data]);
  const capacity = data?.capacity || null;
  const waitlist = useMemo(() => data?.waitlist || [], [data]);

  const active = subs.filter((s) => s.status === 'Active');
  const today = addDays(0);
  const weekEnd = addDays(7);
  const dueThisWeek = active.filter(
    (s) => s.nextDeliveryDate && s.nextDeliveryDate >= today && s.nextDeliveryDate <= weekEnd,
  ).length;
  const monthlyPaise = active.reduce((sum, s) => sum + (s.pricePaise || 0), 0);
  // R20: a one-line read on whether new boxes are open, and against which cap.
  const capLabel = !capacity
    ? null
    : capacity.full
      ? capacity.reason === 'ACTIVE_FULL'
        ? `Full — ${capacity.active}/${capacity.capActive} running`
        : `Full for today — ${capacity.newToday}/${capacity.capNewPerDay} new`
      : capacity.capActive || capacity.capNewPerDay
        ? `Open — ${capacity.active}${capacity.capActive ? `/${capacity.capActive}` : ''} running, ${capacity.newToday}${capacity.capNewPerDay ? `/${capacity.capNewPerDay}` : ''} new today`
        : 'Open — no caps set';

  return (
    <>
      <header className="topbar">
        <div>
          <h1 className="page-title">Subscribers</h1>
          <p className="page-sub">
            Every household microgreens subscription. Deliveries are arranged by hand for now — use
            the next-box date and the mobile number to plan each week. Read-only.
          </p>
        </div>
      </header>

      {error ? (
        <ErrorNote error={error} onRetry={reload} />
      ) : loading ? (
        <div className="glass">
          <TableSkeleton rows={6} />
        </div>
      ) : (
        <>
          <div className="stat-grid" style={{ marginBottom: 16 }}>
            <Stat icon={<IconUsers />} value={active.length} label="Active subscriptions" />
            <Stat icon={<IconTruck />} value={dueThisWeek} label="Boxes due in 7 days" />
            <Stat
              icon={<IconLeaf />}
              value={rupees(monthlyPaise)}
              label="Monthly value, active"
              tint="sprout"
            />
            <Stat icon={<IconUsers />} value={waitlist.length} label="On the waitlist" />
          </div>

          {capLabel ? (
            <div
              className="glass"
              style={{
                marginBottom: 16,
                padding: '12px 16px',
                display: 'flex',
                alignItems: 'center',
                gap: 10,
              }}
            >
              <span
                aria-hidden
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 4,
                  background: capacity.full ? 'var(--amber, #c98a00)' : 'var(--sprout, #6bbf83)',
                  flex: '0 0 auto',
                }}
              />
              <span className="muted">New subscriptions:</span>
              <strong style={{ fontWeight: 600 }}>{capLabel}</strong>
            </div>
          ) : null}

          <div className="glass">
            {subs.length === 0 ? (
              <p className="muted" style={{ padding: 16 }}>
                No subscriptions yet. They appear here the moment a household’s first month is paid.
              </p>
            ) : (
              <table className="data data--tight">
                <thead>
                  <tr>
                    <th>Customer</th>
                    <th>Mobile</th>
                    <th>Pack</th>
                    <th>Size</th>
                    <th>Status</th>
                    <th>Next box</th>
                    <th style={{ textAlign: 'right' }}>Boxes left</th>
                    <th style={{ textAlign: 'right' }}>Paid</th>
                  </tr>
                </thead>
                <tbody>
                  {subs.map((s) => (
                    <tr key={s.id}>
                      <td className="data__name">{s.customerName || '—'}</td>
                      <td className="num">{s.customerMobile || '—'}</td>
                      <td>{s.planName}</td>
                      <td>{SIZE_LABELS[s.sizeKey] || s.sizeKey}</td>
                      <td>
                        <StatusBadge status={s.status} />
                      </td>
                      <td className="num">{s.nextDeliveryDate || '—'}</td>
                      <td className="num" style={{ textAlign: 'right' }}>
                        {s.boxesLeft}/{s.boxesTotal}
                      </td>
                      <td className="num" style={{ textAlign: 'right' }}>
                        {rupees(s.paidPaise)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {waitlist.length > 0 ? (
            <>
              <h2 className="page-title" style={{ fontSize: 18, marginTop: 28, marginBottom: 6 }}>
                Waitlist
              </h2>
              <p className="page-sub" style={{ marginBottom: 12 }}>
                Households waiting for a slot while new boxes are capped — call them, earliest
                first, the moment one opens. No money has been taken.
              </p>
              <div className="glass">
                <table className="data data--tight">
                  <thead>
                    <tr>
                      <th>Customer</th>
                      <th>Mobile</th>
                      <th>Pack</th>
                      <th>Size</th>
                      <th>Waiting since</th>
                    </tr>
                  </thead>
                  <tbody>
                    {waitlist.map((w) => (
                      <tr key={w.customerId}>
                        <td className="data__name">{w.customerName || '—'}</td>
                        <td className="num">{w.customerMobile || '—'}</td>
                        <td>{w.planName || '—'}</td>
                        <td>{SIZE_LABELS[w.sizeKey] || w.sizeKey || '—'}</td>
                        <td className="num">{(w.at || '').slice(0, 10) || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}
        </>
      )}
    </>
  );
}
