/**
 * Customer analytics: who our households are, how they found us, how often they order, whether they
 * come back, when they drift away, what they buy, what they do in the app and what they think.
 * Tracking brief v14 §05: every number for any period, cut by community, tower and source.
 *
 * One request (GET /admin/insights/customers) per filter change; the server works everything out
 * from the order book and our own events, and sends aggregates and customer keys only.
 */
import { useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  XAxis,
  YAxis,
} from 'recharts';
import { useResource } from '../lib/useApi.js';
import { ErrorNote, Stat, TableSkeleton } from '../components/ui.jsx';
import { DateRange, Tabs, rangeLabel, useDateRange } from '../components/business.jsx';
import {
  AreaGradient,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  rupeeTick,
} from '../components/chart.jsx';
import {
  IconBasket,
  IconClock,
  IconRupee,
  IconStar,
  IconTrend,
  IconUsers,
} from '../components/icons.jsx';
import { inr, shortDate } from '../lib/format.js';

const C = {
  leaf: 'var(--leaf)',
  blue: '#2c7fc0',
  amber: '#d39b2a',
  red: '#c4553a',
  violet: '#7a5cc4',
  grey: '#8a9a8f',
  sprout: '#9ccc3a',
};
const SOURCE_COLORS = { STALL: C.amber, INVITE: C.violet, APP: C.blue, UNKNOWN: C.grey };
const STAGE_COLORS = {
  NEW: C.sprout,
  ACTIVE: C.leaf,
  COOLING: C.amber,
  AT_RISK: '#e07b39',
  LAPSED: C.red,
};
const GRAIN_LABEL = { day: 'Daily', week: 'Weekly', month: 'Monthly' };

const num = (n) => Number(n || 0).toLocaleString('en-IN');
const pctText = (n) => (n == null ? '—' : `${n}%`);
const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
const bucketLabel = (b, grain) =>
  grain === 'month'
    ? new Date(`${b}T00:00:00Z`).toLocaleDateString('en-IN', {
        month: 'short',
        year: '2-digit',
        timeZone: 'UTC',
      })
    : shortDate(b);

/** The change against the period before, as the Stat card shows it. Money and counts alike. */
function delta(now, before, { money = false, points = false } = {}) {
  const a = Number(now || 0);
  const b = Number(before || 0);
  if (a === b) return { kind: 'flat', text: 'Same as the period before' };
  const up = a > b;
  if (points) {
    const d = Math.round((a - b) * 10) / 10;
    return { kind: up ? 'up' : 'down', text: `${up ? '+' : ''}${d} pts vs before` };
  }
  if (!b) return { kind: 'up', text: `New · ${money ? inr(a) : num(a)} vs none before` };
  const pct = Math.round(((a - b) / b) * 100);
  return { kind: up ? 'up' : 'down', text: `${up ? '+' : ''}${pct}% vs before` };
}

export function CustomerAnalytics() {
  const dr = useDateRange('30d');
  const [grain, setGrain] = useState('auto');
  const [community, setCommunity] = useState('');
  const [tower, setTower] = useState('');
  const [channel, setChannel] = useState('');
  const [lapsedDays, setLapsedDays] = useState(14);

  const qs = useMemo(() => {
    const p = new URLSearchParams(dr.qs);
    if (grain !== 'auto') p.set('grain', grain);
    if (community) p.set('community', community);
    if (community && tower) p.set('tower', tower);
    if (channel) p.set('channel', channel);
    p.set('lapsedDays', String(lapsedDays));
    return p.toString();
  }, [dr.qs, grain, community, tower, channel, lapsedDays]);

  const { data, error, loading, reload } = useResource(`/admin/insights/customers?${qs}`);
  const opts = data?.options;
  const towers = opts?.communities.find((c) => c.id === community)?.towers || [];
  const anyFilter = community || tower || channel || grain !== 'auto';

  return (
    <>
      <header className="topbar">
        <div>
          <h1 className="page-title">Customer analytics</h1>
          <p className="page-sub">
            How households find us, order, come back and drift away · {rangeLabel(dr.range)}
          </p>
        </div>
      </header>

      <section className="glass card ca-filters">
        <DateRange dr={dr} />
        <div className="ca-filters__row">
          <label className="ca-filter">
            <span>Community</span>
            <select
              className="field__select"
              value={community}
              onChange={(e) => {
                setCommunity(e.target.value);
                setTower('');
              }}
            >
              <option value="">All communities</option>
              {(opts?.communities || []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label className="ca-filter">
            <span>Tower</span>
            <select
              className="field__select"
              value={tower}
              disabled={!community || !towers.length}
              onChange={(e) => setTower(e.target.value)}
            >
              <option value="">{community ? 'All towers' : 'Pick a community first'}</option>
              {towers.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>
          <label className="ca-filter">
            <span>Came through</span>
            <select
              className="field__select"
              value={channel}
              onChange={(e) => setChannel(e.target.value)}
            >
              <option value="">Every source</option>
              {(opts?.channels || []).map((c) => (
                <option key={c.key} value={c.key}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <label className="ca-filter">
            <span>Group by</span>
            <select
              className="field__select"
              value={grain}
              onChange={(e) => setGrain(e.target.value)}
            >
              <option value="auto">Automatic</option>
              <option value="day">Day</option>
              <option value="week">Week</option>
              <option value="month">Month</option>
            </select>
          </label>
          {anyFilter ? (
            <button
              type="button"
              className="chip"
              onClick={() => {
                setCommunity('');
                setTower('');
                setChannel('');
                setGrain('auto');
              }}
            >
              Clear filters
            </button>
          ) : null}
        </div>
      </section>

      {error ? (
        <ErrorNote error={error} onRetry={reload} />
      ) : !data ? (
        <section className="glass card">
          <TableSkeleton rows={8} />
        </section>
      ) : (
        <div className={`vstack ca-body${loading ? ' is-loading' : ''}`} style={{ gap: 20 }}>
          <Kpis data={data} />
          <Trend data={data} />
          <section className="grid-2 grid-2--even">
            <Funnel data={data} />
            <Lifecycle data={data} />
          </section>
          <Cohorts data={data} />
          <section className="grid-2 grid-2--even">
            <Frequency data={data} />
            <Baskets data={data} />
          </section>
          <Timing data={data} />
          <Places data={data} />
          <Sources data={data} />
          <Products data={data} />
          <section className="grid-2 grid-2--even">
            <AppUse data={data} />
            <Voice data={data} />
          </section>
          <Lapsed data={data} lapsedDays={lapsedDays} setLapsedDays={setLapsedDays} />
          <p className="muted" style={{ fontSize: 12 }}>
            Test orders and test households are left out. A household’s community and tower are
            those of its latest order. Changes are against the {plural(daysIn(data.filters), 'day')}{' '}
            before ({rangeLabel(data.previous)}).
          </p>
        </div>
      )}
    </>
  );
}

const daysIn = (f) =>
  Math.round((Date.parse(`${f.to}T00:00:00Z`) - Date.parse(`${f.from}T00:00:00Z`)) / 864e5) + 1;

/** @param {{ title: string, sub?: any, right?: any, children: any, className?: string }} props */
function Card({ title, sub, right, children, className = '' }) {
  return (
    <section className={`glass card reveal ${className}`}>
      <div className="card__head">
        <div>
          <h2 className="card__title">{title}</h2>
          {sub ? (
            <p className="muted" style={{ fontSize: 12.5, margin: '2px 0 0' }}>
              {sub}
            </p>
          ) : null}
        </div>
        {right}
      </div>
      {children}
    </section>
  );
}

const Empty = ({ children = 'Nothing in this range yet.' }) => (
  <p className="muted ca-empty">{children}</p>
);

// ── headline numbers ────────────────────────────────────────────────────────

function Kpis({ data }) {
  const k = data.kpis;
  const p = data.previousKpis;
  const items = [
    {
      icon: <IconUsers />,
      value: num(k.activeHouseholds),
      label: 'Households that ordered',
      delta: delta(k.activeHouseholds, p.activeHouseholds),
    },
    {
      icon: <IconUsers />,
      value: num(k.newHouseholds),
      label: 'New households (first order)',
      delta: delta(k.newHouseholds, p.newHouseholds),
    },
    {
      icon: <IconTrend />,
      value: num(k.returningHouseholds),
      label: 'Returning households',
      delta: delta(k.returningHouseholds, p.returningHouseholds),
    },
    {
      icon: <IconTrend />,
      value: num(k.weeklyOrderingHouseholds),
      label: 'Weekly ordering households (avg)',
      delta: delta(k.weeklyOrderingHouseholds, p.weeklyOrderingHouseholds),
    },
    {
      icon: <IconTrend />,
      value: pctText(k.repeatRatePct),
      label: 'Have ordered more than once',
      delta: delta(k.repeatRatePct, p.repeatRatePct, { points: true }),
    },
    {
      icon: <IconBasket />,
      value: num(k.ordersPerHousehold),
      label: 'Orders per household',
      delta: delta(k.ordersPerHousehold, p.ordersPerHousehold),
    },
    {
      icon: <IconBasket />,
      value: num(k.orders),
      label: `Orders placed${k.cancelledOrders ? ` · ${num(k.cancelledOrders)} cancelled` : ''}`,
      delta: delta(k.orders, p.orders),
    },
    {
      icon: <IconRupee />,
      value: inr(k.revenuePaise),
      label: 'Revenue (orders in hand)',
      delta: delta(k.revenuePaise, p.revenuePaise, { money: true }),
    },
    {
      icon: <IconRupee />,
      value: inr(k.aovPaise, { decimals: 0 }),
      label: 'Average basket',
      delta: delta(k.aovPaise, p.aovPaise, { money: true }),
    },
    {
      icon: <IconUsers />,
      value: num(k.signups),
      label: 'Sign-ups',
      delta: delta(k.signups, p.signups),
    },
    {
      icon: <IconClock />,
      value: num(k.signupsWithoutOrder),
      label: 'Signed up, not ordered yet',
    },
    {
      icon: <IconStar />,
      value: data.voice.averageRating == null ? '—' : `${data.voice.averageRating}★`,
      label: `Average rating · ${plural(data.voice.ratingCount, 'rating')}`,
    },
  ];
  return (
    <section className="stat-grid">
      {items.map((s) => (
        <Stat key={s.label} {...s} />
      ))}
    </section>
  );
}

// ── trend ───────────────────────────────────────────────────────────────────

const TREND = {
  households: {
    label: 'Households',
    keys: ['returningHouseholds', 'newHouseholds'],
    config: {
      returningHouseholds: { label: 'Returning', color: C.leaf },
      newHouseholds: { label: 'New', color: C.sprout },
    },
    stacked: true,
  },
  orders: {
    label: 'Orders',
    keys: ['orders'],
    config: { orders: { label: 'Orders', color: C.blue } },
  },
  revenue: {
    label: 'Revenue',
    keys: ['revenuePaise'],
    config: { revenuePaise: { label: 'Revenue', color: C.leaf } },
    money: true,
  },
  signups: {
    label: 'Sign-ups',
    keys: ['signups'],
    config: { signups: { label: 'Sign-ups', color: C.violet } },
  },
};

function Trend({ data }) {
  const [measure, setMeasure] = useState('households');
  const m = TREND[measure];
  const g = data.filters.grain;
  const rows = data.series.map((r) => ({ ...r, label: bucketLabel(r.bucket, g) }));
  return (
    <Card
      title={`${m.label}, ${GRAIN_LABEL[g].toLowerCase()}`}
      sub={
        measure === 'households'
          ? 'New households placed their first ever order; returning ones had ordered before'
          : 'Placed orders by the day they were placed (IST)'
      }
      right={
        <Tabs
          tabs={Object.entries(TREND).map(([key, t]) => ({ key, label: t.label }))}
          value={measure}
          onChange={setMeasure}
        />
      }
    >
      <ChartContainer height={280} config={m.config}>
        <AreaChart data={rows} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
          <defs>
            {m.keys.map((k) => (
              <AreaGradient key={k} k={k} from={0.45} to={0.04} />
            ))}
          </defs>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} minTickGap={24} />
          <YAxis
            tickLine={false}
            axisLine={false}
            width={48}
            allowDecimals={false}
            tickFormatter={m.money ? (v) => rupeeTick(v / 100) : undefined}
          />
          <ChartTooltip
            cursor={false}
            content={
              <ChartTooltipContent
                indicator="dot"
                formatter={m.money ? (v) => inr(v) : (v) => num(v)}
              />
            }
          />
          {m.keys.map((k) => (
            <Area
              key={k}
              dataKey={k}
              type="monotone"
              stackId={m.stacked ? 'a' : undefined}
              fill={`url(#fill-${k})`}
              stroke={`var(--color-${k})`}
              strokeWidth={2}
            />
          ))}
          {m.keys.length > 1 ? <ChartLegend content={<ChartLegendContent />} /> : null}
        </AreaChart>
      </ChartContainer>
    </Card>
  );
}

// ── funnel and lifecycle ────────────────────────────────────────────────────

function Funnel({ data }) {
  const rows = data.funnel;
  return (
    <Card
      title="From sign-up to habit"
      sub={`Accounts made in this range (${num(rows[0].count)}) and how far they got`}
    >
      {!rows[0].count ? (
        <Empty>No sign-ups in this range.</Empty>
      ) : (
        <ChartContainer
          height={rows.length * 46 + 20}
          config={{ count: { label: 'Households', color: C.leaf } }}
        >
          <BarChart
            layout="vertical"
            data={rows}
            margin={{ top: 0, right: 48, left: 0, bottom: 0 }}
          >
            <XAxis type="number" hide allowDecimals={false} />
            <YAxis type="category" dataKey="label" width={140} tickLine={false} axisLine={false} />
            <ChartTooltip
              cursor={false}
              content={
                <ChartTooltipContent
                  indicator="line"
                  formatter={(v, _n, item) =>
                    `${num(v)} · ${item.payload.pctOfStart}% of sign-ups · ${item.payload.pctOfPrevious}% of the step before`
                  }
                />
              }
            />
            <Bar
              dataKey="count"
              radius={6}
              label={{
                position: 'right',
                fontSize: 12,
                formatter: (v) => num(v),
              }}
            >
              {rows.map((r, i) => (
                <Cell key={r.key} fill={C.leaf} fillOpacity={1 - i * 0.14} />
              ))}
            </Bar>
          </BarChart>
        </ChartContainer>
      )}
    </Card>
  );
}

function Lifecycle({ data }) {
  const L = data.lifecycle;
  const rows = L.stages.filter((s) => s.count > 0);
  const total = L.stages.reduce((s, x) => s + x.count, 0);
  const config = Object.fromEntries(
    L.stages.map((s) => [s.key, { label: s.label, color: STAGE_COLORS[s.key] }]),
  );
  return (
    <Card
      title="Where every household stands"
      sub={`On ${shortDate(data.filters.to)}, by days since the last order · ${plural(L.neverOrdered, 'account')} never ordered`}
    >
      {!total ? (
        <Empty>No households yet.</Empty>
      ) : (
        <ChartContainer height={260} config={config}>
          <PieChart>
            <ChartTooltip
              content={<ChartTooltipContent hideLabel formatter={(v) => `${num(v)} households`} />}
            />
            <Pie
              data={rows}
              dataKey="count"
              nameKey="key"
              innerRadius={62}
              outerRadius={96}
              strokeWidth={2}
            >
              {rows.map((r) => (
                <Cell key={r.key} fill={STAGE_COLORS[r.key]} />
              ))}
            </Pie>
            <ChartLegend content={<ChartLegendContent nameKey="key" />} />
          </PieChart>
        </ChartContainer>
      )}
    </Card>
  );
}

// ── cohorts ─────────────────────────────────────────────────────────────────

function Cohorts({ data }) {
  const rows = data.cohorts;
  const heat = (v) =>
    v == null
      ? 'transparent'
      : `color-mix(in srgb, var(--leaf) ${Math.min(90, 8 + v * 0.9)}%, transparent)`;
  return (
    <Card
      title="Do they come back? Weekly cohorts"
      sub="Households grouped by the week of their first order: the share who ordered again in each week after, and their second order within 7 and 30 days"
    >
      {!rows.length ? (
        <Empty>No first orders in this range.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="data ca-cohort">
            <thead>
              <tr>
                <th>First-order week</th>
                <th>Households</th>
                <th>2nd ≤ 7 days</th>
                <th>2nd ≤ 30 days</th>
                {Array.from({ length: 8 }, (_, i) => (
                  <th key={i}>Wk {i + 1}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.week}>
                  <td className="data__name">{shortDate(r.week)}</td>
                  <td>{num(r.households)}</td>
                  <td>
                    {r.secondIn7Pct == null ? (
                      <span className="muted">not yet</span>
                    ) : (
                      `${r.secondIn7Pct}%`
                    )}
                  </td>
                  <td>
                    {r.secondIn30Pct == null ? (
                      <span className="muted">not yet</span>
                    ) : (
                      `${r.secondIn30Pct}%`
                    )}
                  </td>
                  {r.retention.map((v, i) => (
                    <td
                      key={i}
                      className="ca-heat"
                      style={{
                        background: heat(v),
                        color: v != null && v >= 55 ? '#fff' : undefined,
                      }}
                    >
                      {v == null ? '' : `${v}%`}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

// ── frequency and baskets ───────────────────────────────────────────────────

function SimpleBars({ rows, dataKey, label, color, height = 230, money = false, xKey = 'label' }) {
  return (
    <ChartContainer height={height} config={{ [dataKey]: { label, color } }}>
      <BarChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey={xKey}
          tickLine={false}
          axisLine={false}
          tickMargin={8}
          interval="preserveStartEnd"
        />
        <YAxis
          tickLine={false}
          axisLine={false}
          width={44}
          allowDecimals={false}
          tickFormatter={money ? (v) => rupeeTick(v / 100) : undefined}
        />
        <ChartTooltip
          cursor={{ fill: 'rgba(14,27,20,0.04)' }}
          content={
            <ChartTooltipContent
              indicator="dashed"
              formatter={money ? (v) => inr(v) : (v) => num(v)}
            />
          }
        />
        <Bar dataKey={dataKey} fill={`var(--color-${dataKey})`} radius={[6, 6, 0, 0]} />
      </BarChart>
    </ChartContainer>
  );
}

function Frequency({ data }) {
  const [view, setView] = useState('count');
  const F = data.frequency;
  const rows = view === 'count' ? F.ordersPerHousehold : F.daysBetweenOrders;
  const any = rows.some((r) => r.count);
  return (
    <Card
      title="How often they order"
      sub={
        view === 'count'
          ? 'Households by the number of orders they placed in this range'
          : `Days from one order to the next · median ${F.medianDaysBetween == null ? '—' : plural(F.medianDaysBetween, 'day')}`
      }
      right={
        <Tabs
          tabs={[
            { key: 'count', label: 'Orders each' },
            { key: 'gap', label: 'Days between' },
          ]}
          value={view}
          onChange={setView}
        />
      }
    >
      {any ? (
        <SimpleBars
          rows={rows}
          dataKey="count"
          label={view === 'count' ? 'Households' : 'Repeat orders'}
          color={C.leaf}
        />
      ) : (
        <Empty />
      )}
    </Card>
  );
}

function Baskets({ data }) {
  const [view, setView] = useState('aov');
  const B = data.baskets;
  const views = {
    aov: {
      rows: B.aovByOrder,
      key: 'aovPaise',
      label: 'Average basket',
      money: true,
      sub: 'Average basket by which order it was for the household',
    },
    value: { rows: B.valueBands, key: 'count', label: 'Orders', sub: 'Orders by basket value' },
    items: {
      rows: B.itemsPerOrder,
      key: 'count',
      label: 'Orders',
      sub: 'Orders by the number of different items in them',
    },
  };
  const v = views[view];
  const any = v.rows.some((r) => r[v.key]);
  return (
    <Card
      title="What a basket looks like"
      sub={v.sub}
      right={
        <Tabs
          tabs={[
            { key: 'aov', label: 'By order no.' },
            { key: 'value', label: 'Value' },
            { key: 'items', label: 'Items' },
          ]}
          value={view}
          onChange={setView}
        />
      }
    >
      {any ? (
        <SimpleBars rows={v.rows} dataKey={v.key} label={v.label} color={C.blue} money={v.money} />
      ) : (
        <Empty />
      )}
    </Card>
  );
}

// ── timing ──────────────────────────────────────────────────────────────────

function Timing({ data }) {
  const T = data.timing;
  const max = Math.max(1, ...T.heatmap.flatMap((d) => d.hours));
  const any = T.byWeekday.some((d) => d.orders);
  return (
    <Card
      title="When they order"
      sub="Placed orders by weekday and hour (IST) — when to send reminders and staff the phones"
    >
      {!any ? (
        <Empty />
      ) : (
        <>
          <div className="grid-2 grid-2--even">
            <SimpleBars
              rows={T.byWeekday}
              dataKey="orders"
              label="Orders"
              color={C.leaf}
              height={210}
            />
            <SimpleBars
              rows={T.byHour}
              dataKey="orders"
              label="Orders"
              color={C.amber}
              height={210}
            />
          </div>
          <div className="ca-hours" role="img" aria-label="Orders by weekday and hour (IST)">
            <span />
            {Array.from({ length: 24 }, (_, h) => (
              <span key={`h${h}`} className="ca-hours__hour">
                {h % 3 === 0 ? String(h).padStart(2, '0') : ''}
              </span>
            ))}
            {T.heatmap.map((d) => [
              <span key={`d${d.label}`} className="ca-hours__day">
                {d.label}
              </span>,
              ...d.hours.map((n, h) => (
                <span
                  key={`${d.label}${h}`}
                  className="ca-hours__cell"
                  title={`${d.label} ${String(h).padStart(2, '0')}:00 · ${plural(n, 'order')}`}
                  style={{
                    background: n
                      ? `color-mix(in srgb, var(--leaf) ${Math.round(12 + (n / max) * 78)}%, transparent)`
                      : 'rgba(14,27,20,0.04)',
                  }}
                />
              )),
            ])}
          </div>
        </>
      )}
    </Card>
  );
}

// ── places ──────────────────────────────────────────────────────────────────

function Places({ data }) {
  const P = data.places;
  const level = P.level === 'tower' ? 'Tower' : 'Community';
  const rows = P.rows.map((r) => ({ ...r, revenueRupees: Math.round(r.revenuePaise / 100) }));
  const config = {
    activeHouseholds: { label: 'Households ordering', color: C.leaf },
    lapsedHouseholds: { label: `Lapsed (${data.lifecycle.lapsedDays}+ days)`, color: C.red },
  };
  return (
    <Card
      title={`${level} by ${level.toLowerCase()}`}
      sub={
        P.level === 'tower'
          ? 'Inside the community you picked'
          : 'Pick a community above to see it tower by tower'
      }
    >
      {!rows.length ? (
        <Empty />
      ) : (
        <>
          <ChartContainer height={Math.max(180, rows.length * 38 + 60)} config={config}>
            <BarChart
              layout="vertical"
              data={rows}
              margin={{ top: 0, right: 16, left: 0, bottom: 0 }}
            >
              <CartesianGrid horizontal={false} />
              <XAxis type="number" tickLine={false} axisLine={false} allowDecimals={false} />
              <YAxis
                type="category"
                dataKey="label"
                width={150}
                tickLine={false}
                axisLine={false}
              />
              <ChartTooltip cursor={false} content={<ChartTooltipContent indicator="line" />} />
              <Bar dataKey="activeHouseholds" fill="var(--color-activeHouseholds)" radius={4} />
              <Bar dataKey="lapsedHouseholds" fill="var(--color-lapsedHouseholds)" radius={4} />
              <ChartLegend content={<ChartLegendContent />} />
            </BarChart>
          </ChartContainer>
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="data">
              <thead>
                <tr>
                  <th>{level}</th>
                  <th>Households</th>
                  <th>Ordering</th>
                  <th>New</th>
                  <th>Orders</th>
                  <th>Revenue</th>
                  <th>Avg basket</th>
                  <th>Ordered 2+</th>
                  <th>Lapsed</th>
                </tr>
              </thead>
              <tbody>
                {P.rows.map((r) => (
                  <tr key={r.key}>
                    <td className="data__name">{r.label}</td>
                    <td>{num(r.households)}</td>
                    <td>{num(r.activeHouseholds)}</td>
                    <td>{num(r.newHouseholds)}</td>
                    <td>{num(r.orders)}</td>
                    <td className="rupee">{inr(r.revenuePaise)}</td>
                    <td className="rupee">{inr(r.aovPaise)}</td>
                    <td>{pctText(r.repeatRatePct)}</td>
                    <td>{num(r.lapsedHouseholds)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Card>
  );
}

// ── sources ─────────────────────────────────────────────────────────────────

function Sources({ data }) {
  const S = data.sources;
  const g = data.filters.grain;
  const rows = S.series.map((r) => ({ ...r, label: bucketLabel(r.bucket, g) }));
  const config = Object.fromEntries(
    S.summary.map((s) => [s.key, { label: s.label, color: SOURCE_COLORS[s.key] }]),
  );
  const any = S.summary.some((s) => s.newHouseholds);
  return (
    <Card
      title="Where new households come from"
      sub="First orders by how the household found us, and how each source’s households come back"
    >
      {!any ? (
        <Empty>No first orders in this range.</Empty>
      ) : (
        <div className="grid-2">
          <ChartContainer height={260} config={config}>
            <BarChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid vertical={false} />
              <XAxis
                dataKey="label"
                tickLine={false}
                axisLine={false}
                tickMargin={8}
                minTickGap={20}
              />
              <YAxis tickLine={false} axisLine={false} width={36} allowDecimals={false} />
              <ChartTooltip
                cursor={{ fill: 'rgba(14,27,20,0.04)' }}
                content={<ChartTooltipContent />}
              />
              {S.summary.map((s, i) => (
                <Bar
                  key={s.key}
                  dataKey={s.key}
                  stackId="a"
                  fill={`var(--color-${s.key})`}
                  radius={i === S.summary.length - 1 ? [4, 4, 0, 0] : 0}
                />
              ))}
              <ChartLegend content={<ChartLegendContent />} />
            </BarChart>
          </ChartContainer>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Source</th>
                  <th>New</th>
                  <th>2nd ≤ 30 days</th>
                  <th>Orders each</th>
                </tr>
              </thead>
              <tbody>
                {S.summary.map((s) => (
                  <tr key={s.key}>
                    <td className="data__name">
                      <span className="ca-dot" style={{ background: SOURCE_COLORS[s.key] }} />
                      {s.label}
                    </td>
                    <td>{num(s.newHouseholds)}</td>
                    <td>{s.newHouseholds ? `${s.secondIn30Pct}%` : '—'}</td>
                    <td>{s.newHouseholds ? s.ordersPerHousehold : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Card>
  );
}

// ── products ────────────────────────────────────────────────────────────────

function Products({ data }) {
  const P = data.products;
  const mix = P.categoryMix.slice(0, 8);
  const config = {
    firstOrderPct: { label: 'First orders', color: C.sprout },
    laterOrdersPct: { label: 'Later orders', color: C.leaf },
  };
  return (
    <Card
      title="What households buy"
      sub="Items by how many households bought them, and how many came back for the same item"
    >
      {!P.top.length ? (
        <Empty />
      ) : (
        <div className="grid-2">
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Households</th>
                  <th>Bought again</th>
                  <th>Revenue</th>
                </tr>
              </thead>
              <tbody>
                {P.top.map((p) => (
                  <tr key={p.name}>
                    <td className="data__name">{p.name}</td>
                    <td>{num(p.households)}</td>
                    <td>
                      {num(p.repeatHouseholds)} <span className="muted">({p.repeatPct}%)</span>
                    </td>
                    <td className="rupee">{inr(p.revenuePaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div>
            <p className="muted" style={{ fontSize: 12.5, margin: '0 0 6px' }}>
              Share of spend by category: first orders against later ones
            </p>
            <ChartContainer height={Math.max(200, mix.length * 44 + 60)} config={config}>
              <BarChart
                layout="vertical"
                data={mix}
                margin={{ top: 0, right: 12, left: 0, bottom: 0 }}
              >
                <CartesianGrid horizontal={false} />
                <XAxis type="number" tickLine={false} axisLine={false} unit="%" />
                <YAxis
                  type="category"
                  dataKey="category"
                  width={110}
                  tickLine={false}
                  axisLine={false}
                />
                <ChartTooltip
                  cursor={false}
                  content={<ChartTooltipContent indicator="line" formatter={(v) => `${v}%`} />}
                />
                <Bar dataKey="firstOrderPct" fill="var(--color-firstOrderPct)" radius={4} />
                <Bar dataKey="laterOrdersPct" fill="var(--color-laterOrdersPct)" radius={4} />
                <ChartLegend content={<ChartLegendContent />} />
              </BarChart>
            </ChartContainer>
          </div>
        </div>
      )}
    </Card>
  );
}

// ── app use and customer voice ──────────────────────────────────────────────

function AppUse({ data }) {
  const [view, setView] = useState('funnel');
  const E = data.engagement;
  const funnel = E.funnel;
  const features = E.features.filter((f) => f.customers || f.uses);
  return (
    <Card
      title="What they do in the app"
      sub={`${plural(E.activeInApp, 'signed-in customer')} used the app · ${num(E.eventsTotal)} events`}
      right={
        <Tabs
          tabs={[
            { key: 'funnel', label: 'Shopping' },
            { key: 'features', label: 'Features' },
          ]}
          value={view}
          onChange={setView}
        />
      }
    >
      {view === 'funnel' ? (
        funnel[0].customers || funnel[3].customers ? (
          <ChartContainer
            height={220}
            config={{ customers: { label: 'Customers', color: C.blue } }}
          >
            <BarChart data={funnel} margin={{ top: 16, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} />
              <YAxis tickLine={false} axisLine={false} width={36} allowDecimals={false} />
              <ChartTooltip
                cursor={{ fill: 'rgba(14,27,20,0.04)' }}
                content={
                  <ChartTooltipContent
                    indicator="dashed"
                    formatter={(v, _n, item) =>
                      `${num(v)} · ${item.payload.pctOfPrevious}% of the step before`
                    }
                  />
                }
              />
              <Bar dataKey="customers" fill="var(--color-customers)" radius={[6, 6, 0, 0]} />
            </BarChart>
          </ChartContainer>
        ) : (
          <Empty>No app events in this range.</Empty>
        )
      ) : features.length ? (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Feature</th>
                <th>Customers</th>
                <th>Uses</th>
                <th>Of app users</th>
              </tr>
            </thead>
            <tbody>
              {features.map((f) => (
                <tr key={f.key}>
                  <td className="data__name">{f.label}</td>
                  <td>{num(f.customers)}</td>
                  <td>{num(f.uses)}</td>
                  <td>{pctText(f.pctOfActive)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty>No feature use recorded in this range.</Empty>
      )}
    </Card>
  );
}

function Voice({ data }) {
  const V = data.voice;
  return (
    <Card
      title="What they think"
      sub={`${plural(V.ratingCount, 'rating')} · ${pctText(V.promoterPct)} gave 5★, ${pctText(V.detractorPct)} gave 3★ or less · complaints on ${pctText(V.complaintRatePct)} of orders · refunds on ${pctText(V.refundRatePct)}`}
    >
      {!V.ratingCount && !V.complaints ? (
        <Empty>No ratings or complaints in this range.</Empty>
      ) : (
        <>
          <ChartContainer height={180} config={{ count: { label: 'Ratings', color: C.amber } }}>
            <BarChart data={V.ratings} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} />
              <YAxis tickLine={false} axisLine={false} width={32} allowDecimals={false} />
              <ChartTooltip
                cursor={{ fill: 'rgba(14,27,20,0.04)' }}
                content={<ChartTooltipContent indicator="dashed" />}
              />
              <Bar dataKey="count" fill="var(--color-count)" radius={[6, 6, 0, 0]} />
            </BarChart>
          </ChartContainer>
          {V.complaintReasons.length ? (
            <div className="ca-reasons">
              {V.complaintReasons.map((r) => (
                <span key={r.key} className="chip">
                  {r.label} <span className="chip__count">{r.count}</span>
                </span>
              ))}
            </div>
          ) : null}
        </>
      )}
    </Card>
  );
}

// ── lapsed households ───────────────────────────────────────────────────────

function Lapsed({ data, lapsedDays, setLapsedDays }) {
  const L = data.lifecycle;
  const channels = Object.fromEntries((data.options.channels || []).map((c) => [c.key, c.label]));
  return (
    <Card
      title="Households that have gone quiet"
      sub={`${plural(L.lapsedTotal, 'household')} with no order for ${lapsedDays}+ days on ${shortDate(data.filters.to)}, biggest spenders first — the win-back list`}
      right={
        <Tabs
          tabs={[7, 14, 21, 30, 60].map((d) => ({ key: String(d), label: `${d}+ days` }))}
          value={String(lapsedDays)}
          onChange={(k) => setLapsedDays(Number(k))}
        />
      }
    >
      {!L.lapsed.length ? (
        <Empty>Nobody has gone quiet for that long. Good.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Community</th>
                <th>Tower</th>
                <th>Came through</th>
                <th>Last order</th>
                <th>Days quiet</th>
                <th>Orders</th>
                <th>Spent</th>
              </tr>
            </thead>
            <tbody>
              {L.lapsed.map((h) => (
                <tr key={h.key}>
                  <td className="data__name">{h.community || '—'}</td>
                  <td>{h.tower || '—'}</td>
                  <td>{channels[h.channel] || '—'}</td>
                  <td>{shortDate(h.lastOrder)}</td>
                  <td>{num(h.daysSince)}</td>
                  <td>{num(h.orders)}</td>
                  <td className="rupee">{inr(h.spentPaise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {L.lapsedTotal > L.lapsed.length ? (
            <p className="muted" style={{ fontSize: 12, margin: '8px 0 0' }}>
              Showing the top {L.lapsed.length} of {num(L.lapsedTotal)}. Open Customers to reach
              them.
            </p>
          ) : null}
        </div>
      )}
    </Card>
  );
}
