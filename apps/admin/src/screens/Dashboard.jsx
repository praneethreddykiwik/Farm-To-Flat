/**
 * Dashboard — the operator's morning glance. One call to /admin/metrics powers today's order and
 * revenue tallies, a 7-day GMV area chart, the live status mix, and the top products by revenue.
 */
import { useState } from 'react';
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import {
  AreaGradient,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  rupeeTick,
  rupees,
} from '../components/chart.jsx';
import { useResource } from '../lib/useApi.js';
import { CountRupee, CountUp, ErrorNote, Stat, TableSkeleton } from '../components/ui.jsx';
import { IconBox, IconClock, IconReceipt, IconRupee } from '../components/icons.jsx';
import { dayLabel, inr, titleCase } from '../lib/format.js';

const STATUS_TINT = {
  CONFIRMED: 'var(--leaf)',
  PACKING: '#2c7fc0',
  OUT_FOR_DELIVERY: '#7d54c9',
  PENDING_PAYMENT: 'var(--amber)',
  DELIVERED: 'var(--ink-3)',
  CANCELLED: 'var(--tomato)',
  PAYMENT_FAILED: 'var(--tomato)',
};

/** The greeting for the time of day in Hyderabad (IST), whatever clock the operator's laptop is on. */
function greeting(now = new Date()) {
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', {
      hour: 'numeric',
      hour12: false,
      timeZone: 'Asia/Kolkata',
    }).format(now),
  );
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
}

export function Dashboard() {
  const { data, loading, error, reload } = useResource('/admin/metrics');

  return (
    <>
      <header className="topbar">
        <div>
          <h1 className="page-title">{greeting()}, Hyderabad</h1>
          <p className="page-sub">Here's how the farm is moving today.</p>
        </div>
        <span className="badge st-CONFIRMED">
          <span className="badge__dot" />
          Live
        </span>
      </header>

      {error ? (
        <ErrorNote error={error} onRetry={reload} />
      ) : loading || !data ? (
        <div className="stat-grid">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="glass stat">
              <div className="skeleton" style={{ height: 74 }} />
            </div>
          ))}
        </div>
      ) : (
        <>
          <section className="stat-grid stagger">
            <Stat
              icon={<IconReceipt size={20} />}
              value={<CountUp value={data.today.orders} />}
              label="Orders for today"
              delta={{ kind: 'up', text: `${data.today.live} live now` }}
            />
            <Stat
              icon={<IconRupee size={20} />}
              tint="sprout"
              value={<CountRupee paise={data.today.revenuePaise} />}
              label="Revenue booked today"
              delta={{ kind: 'up', text: 'Confirmed + delivered' }}
            />
            <Stat
              icon={<IconClock size={20} />}
              value={<CountUp value={data.today.live} />}
              label="In the kitchen & on the road"
              delta={{ kind: 'flat', text: 'Needs packing' }}
            />
            <Stat
              icon={<IconBox size={20} />}
              value={
                <>
                  <CountUp value={data.catalog.active} />
                  <span style={{ fontSize: 18, color: 'var(--ink-3)' }}>
                    {' '}
                    / {data.catalog.total}
                  </span>
                </>
              }
              label="Products live in catalog"
            />
          </section>

          <section className="grid-2">
            <div className="glass card reveal">
              <RevenueChart data={data.days90 || data.revenueByDay} />
            </div>

            <div className="glass card reveal">
              <div className="card__head">
                <h2 className="card__title">Order mix</h2>
              </div>
              <StatusBars byStatus={data.byStatus} />
            </div>
          </section>

          <section className="glass card reveal">
            <div className="card__head">
              <h2 className="card__title">Top products by revenue</h2>
              <span className="muted" style={{ fontSize: 12.5 }}>
                Across live + delivered orders
              </span>
            </div>
            {data.topProducts.length === 0 ? (
              <div className="empty">No sales yet.</div>
            ) : (
              <div className="vstack" style={{ gap: 2 }}>
                {data.topProducts.map((p, i) => {
                  const max = Number(data.topProducts[0].revenuePaise) || 1;
                  const pct = (Number(p.revenuePaise) / max) * 100;
                  return (
                    <div
                      key={p.productId}
                      style={{
                        padding: '11px 0',
                        borderBottom:
                          i < data.topProducts.length - 1 ? '1px solid var(--hairline)' : 'none',
                      }}
                    >
                      <div
                        className="hstack"
                        style={{ justifyContent: 'space-between', marginBottom: 7 }}
                      >
                        <span style={{ fontWeight: 600 }}>
                          <span className="muted mono" style={{ marginRight: 10 }}>
                            {String(i + 1).padStart(2, '0')}
                          </span>
                          {p.name}
                        </span>
                        <span className="hstack" style={{ gap: 14 }}>
                          <span className="muted" style={{ fontSize: 12.5 }}>
                            {p.qty} sold
                          </span>
                          <span className="rupee">{inr(p.revenuePaise)}</span>
                        </span>
                      </div>
                      <div
                        style={{
                          height: 6,
                          borderRadius: 6,
                          background: 'rgba(14,27,20,0.06)',
                          overflow: 'hidden',
                        }}
                      >
                        <div
                          style={{
                            height: '100%',
                            width: `${pct}%`,
                            borderRadius: 6,
                            background: 'linear-gradient(90deg, var(--leaf), var(--sprout-deep))',
                            transition: 'width 0.8s var(--ease-out)',
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}
    </>
  );
}

const RANGES = [
  [7, '7 days'],
  [30, '30 days'],
  [90, '90 days'],
];
const MEASURES = {
  gmv: { label: 'Revenue', color: 'var(--leaf)', total: rupees, tick: rupeeTick, value: rupees },
  orders: {
    label: 'Orders',
    color: '#2c7fc0',
    total: (n) => Number(n).toLocaleString('en-IN'),
    tick: (v) => v,
    value: (v) => Number(v).toLocaleString('en-IN'),
  },
};

/**
 * Revenue or orders per delivery day, as shadcn's interactive area chart (ui.shadcn.com/charts):
 * a range switch (7, 30 or 90 days), the two measures as tabs with their totals, and a gradient
 * area. Booked orders only (confirmed, packing, out, delivered).
 */
function RevenueChart({ data }) {
  const [days, setDays] = useState(7);
  const [key, setKey] = useState(/** @type {'gmv'|'orders'} */ ('gmv'));
  const rows = data.slice(-days).map((d) => ({
    label: dayLabel(d.date),
    gmv: Number(d.gmvPaise) / 100,
    orders: Number(d.orders || 0),
  }));
  const hasOrders = data.some((d) => d.orders !== undefined);
  const totals = {
    gmv: rows.reduce((s, r) => s + r.gmv, 0),
    orders: rows.reduce((s, r) => s + r.orders, 0),
  };
  const m = MEASURES[key];
  return (
    <>
      <div className="card__head" style={{ alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h2 className="card__title">
            {m.label}, last {days} days
          </h2>
          <span className="muted" style={{ fontSize: 12.5 }}>
            Booked orders, by delivery day
          </span>
        </div>
        {hasOrders ? (
          <div className="chart-range" role="group" aria-label="Time range">
            {RANGES.map(([n, label]) => (
              <button
                key={n}
                type="button"
                aria-pressed={days === n}
                onClick={() => setDays(Number(n))}
              >
                {label}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      {hasOrders ? (
        <div className="chart-range" role="group" aria-label="Measure" style={{ marginBottom: 12 }}>
          {Object.entries(MEASURES).map(([k, x]) => (
            <button
              key={k}
              type="button"
              aria-pressed={key === k}
              onClick={() => setKey(/** @type {'gmv'|'orders'} */ (k))}
            >
              {x.label} · <b>{x.total(totals[k])}</b>
            </button>
          ))}
        </div>
      ) : null}
      <ChartContainer config={{ [key]: { label: m.label, color: m.color } }} height={240}>
        <AreaChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <defs>
            <AreaGradient k={key} />
          </defs>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} minTickGap={28} />
          <YAxis
            tickLine={false}
            axisLine={false}
            width={48}
            allowDecimals={false}
            tickFormatter={m.tick}
          />
          <ChartTooltip
            cursor={false}
            content={<ChartTooltipContent indicator="dot" formatter={(v) => m.value(v)} />}
          />
          <Area
            dataKey={key}
            type="monotone"
            fill={`url(#fill-${key})`}
            stroke={`var(--color-${key})`}
            strokeWidth={2}
          />
        </AreaChart>
      </ChartContainer>
    </>
  );
}

function StatusBars({ byStatus }) {
  const entries = Object.entries(byStatus).filter(([, n]) => n > 0);
  const total = entries.reduce((s, [, n]) => s + n, 0) || 1;
  return (
    <div className="vstack" style={{ gap: 14, paddingTop: 4 }}>
      {entries.map(([status, n]) => (
        <div key={status}>
          <div className="hstack" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
            <span style={{ fontSize: 13.5, fontWeight: 500 }}>{titleCase(status)}</span>
            <span className="mono muted" style={{ fontSize: 12.5 }}>
              {n} · {Math.round((n / total) * 100)}%
            </span>
          </div>
          <div
            style={{
              height: 8,
              borderRadius: 8,
              background: 'rgba(14,27,20,0.06)',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                height: '100%',
                width: `${(n / total) * 100}%`,
                background: STATUS_TINT[status] || 'var(--ink-3)',
                borderRadius: 8,
                transition: 'width 0.8s var(--ease-out)',
              }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}
