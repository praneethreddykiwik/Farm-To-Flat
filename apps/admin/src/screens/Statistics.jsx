/**
 * Statistics — a detailed side-by-side of the serviceable communities on the numbers that decide
 * where to push: revenue, cost (COGS), profit, margin, orders, AOV, units and category mix, plus a
 * 14-day revenue trend per community. One call to /admin/analytics; charts via recharts.
 */
import { Area, AreaChart, Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import {
  AreaGradient,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  rupeeTick,
  rupees,
} from '../components/chart.jsx';
import { useResource } from '../lib/useApi.js';
import { CountRupee, ErrorNote, Stat } from '../components/ui.jsx';
import { IconRupee, IconBox, IconTag, IconReceipt } from '../components/icons.jsx';
import { dayLabel, inr, inrSigned, titleCase } from '../lib/format.js';

/** distinct, on-brand colours, one per community (assigned by index) */
const SERIES = ['#1e7a4c', '#2c7fc0', '#d89b1a'];
const p2r = (paise) => Math.round(Number(paise) / 100);

export function Statistics() {
  const { data, loading, error, reload } = useResource('/admin/analytics');

  if (error)
    return (
      <>
        <Head /> <ErrorNote error={error} onRetry={reload} />
      </>
    );
  if (loading || !data)
    return (
      <>
        <Head />
        <div className="glass card">
          <div className="skeleton" style={{ height: 320 }} />
        </div>
      </>
    );

  const { communities, revenueByDay, totals, leaders, categories } = data;
  const color = (id) => SERIES[communities.findIndex((c) => c.id === id) % SERIES.length];
  // shadcn chart config: each community's name and colour, for tooltips and legends.
  const commConfig = Object.fromEntries(
    communities.map((c) => [c.id, { label: c.name, color: color(c.id) }]),
  );
  const blendedMargin =
    Number(totals.revenuePaise) > 0
      ? Math.round((Number(totals.profitPaise) / Number(totals.revenuePaise)) * 1000) / 10
      : 0;

  const rcp = communities.map((c) => ({
    name: c.name.replace(/^(Aparna |My Home |Prestige )/, ''),
    Revenue: p2r(c.revenuePaise),
    Cost: p2r(c.costPaise),
    Profit: p2r(c.profitPaise),
  }));

  const trend = revenueByDay.map((row) => {
    const out = { label: dayLabel(row.date) };
    for (const c of communities) out[c.id] = row[c.id] || 0;
    return out;
  });

  // category mix: rows = category, one bar segment per community
  const catRows = categories
    .map((cat) => {
      const row = { name: cat.name };
      let total = 0;
      for (const c of communities) {
        const v = c.categoryMix.find((m) => m.categoryId === cat.id);
        const r = v ? p2r(v.revenuePaise) : 0;
        row[c.id] = r;
        total += r;
      }
      row._total = total;
      return row;
    })
    .filter((r) => r._total > 0)
    .sort((a, b) => b._total - a._total);

  return (
    <>
      <Head />

      <section className="stat-grid stagger">
        <Stat
          icon={<IconRupee size={20} />}
          tint="sprout"
          value={<CountRupee paise={totals.revenuePaise} />}
          label="Total revenue"
          delta={leaders.revenue ? { kind: 'up', text: `${leaders.revenue} leads` } : undefined}
        />
        <Stat
          icon={<IconBox size={20} />}
          value={<CountRupee paise={totals.costPaise} />}
          label="Total cost (COGS)"
        />
        <Stat
          icon={<IconTag size={20} />}
          value={<CountRupee paise={totals.profitPaise} />}
          label="Total profit"
          delta={leaders.profit ? { kind: 'up', text: `${leaders.profit} leads` } : undefined}
        />
        <Stat
          icon={<IconReceipt size={20} />}
          value={<span>{blendedMargin}%</span>}
          label="Blended margin"
          delta={leaders.margin ? { kind: 'flat', text: `${leaders.margin} highest` } : undefined}
        />
      </section>

      <section className="grid-2">
        <div className="glass card reveal">
          <div className="card__head">
            <h2 className="card__title">Revenue · cost · profit by community</h2>
          </div>
          <ChartContainer
            height={300}
            config={{
              Revenue: { label: 'Revenue', color: 'var(--leaf)' },
              Cost: { label: 'Cost', color: '#c9d3cb' },
              Profit: { label: 'Profit', color: 'var(--sprout-deep)' },
            }}
          >
            <BarChart data={rcp} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barGap={4}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="name" tickLine={false} axisLine={false} tickMargin={8} />
              <YAxis tickLine={false} axisLine={false} width={48} tickFormatter={rupeeTick} />
              <ChartTooltip
                cursor={false}
                content={<ChartTooltipContent indicator="dashed" formatter={rupees} />}
              />
              <ChartLegend content={<ChartLegendContent />} />
              <Bar dataKey="Revenue" fill="var(--color-Revenue)" radius={4} />
              <Bar dataKey="Cost" fill="var(--color-Cost)" radius={4} />
              <Bar dataKey="Profit" fill="var(--color-Profit)" radius={4} />
            </BarChart>
          </ChartContainer>
        </div>

        <div className="glass card reveal">
          <div className="card__head">
            <h2 className="card__title">Average order value</h2>
            <span className="muted" style={{ fontSize: 12.5 }}>
              {leaders.aov ? `${leaders.aov} highest` : ''}
            </span>
          </div>
          <div className="vstack" style={{ gap: 16, paddingTop: 6 }}>
            {communities.map((c) => {
              const max = Math.max(...communities.map((x) => Number(x.aovPaise)), 1);
              return (
                <div key={c.id}>
                  <div
                    className="hstack"
                    style={{ justifyContent: 'space-between', marginBottom: 6 }}
                  >
                    <span className="hstack" style={{ gap: 8, fontSize: 13.5, fontWeight: 500 }}>
                      <span
                        style={{ width: 9, height: 9, borderRadius: 3, background: color(c.id) }}
                      />
                      {c.name}
                    </span>
                    <span className="rupee">{inr(c.aovPaise)}</span>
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
                        width: `${(Number(c.aovPaise) / max) * 100}%`,
                        background: color(c.id),
                        borderRadius: 8,
                        transition: 'width 0.8s var(--ease-out)',
                      }}
                    />
                  </div>
                  <div className="muted" style={{ fontSize: 11.5, marginTop: 5 }}>
                    {c.orders} order{c.orders === 1 ? '' : 's'} · {c.marginPct}% margin
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <section className="glass card reveal">
        <div className="card__head">
          <h2 className="card__title">Revenue trend · last 14 days</h2>
          <span className="muted" style={{ fontSize: 12.5 }}>
            by community
          </span>
        </div>
        <ChartContainer height={280} config={commConfig}>
          <AreaChart data={trend} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
            <defs>
              {communities.map((c) => (
                <AreaGradient key={c.id} k={c.id} from={0.35} to={0.02} />
              ))}
            </defs>
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="label"
              tickLine={false}
              axisLine={false}
              tickMargin={8}
              minTickGap={24}
            />
            <YAxis tickLine={false} axisLine={false} width={48} tickFormatter={rupeeTick} />
            <ChartTooltip
              cursor={false}
              content={<ChartTooltipContent indicator="dot" formatter={rupees} />}
            />
            {communities.map((c) => (
              <Area
                key={c.id}
                dataKey={c.id}
                type="monotone"
                fill={`url(#fill-${c.id})`}
                stroke={`var(--color-${c.id})`}
                strokeWidth={2}
              />
            ))}
            <ChartLegend content={<ChartLegendContent />} />
          </AreaChart>
        </ChartContainer>
      </section>

      <section className="grid-2">
        <div className="glass card reveal">
          <div className="card__head">
            <h2 className="card__title">Category mix</h2>
          </div>
          {/* Height follows the rows, plus a band for the x-axis. The old floor of 220px meant a
              handful of categories left most of the card blank. */}
          <ChartContainer height={catRows.length * 42 + 76} config={commConfig}>
            <BarChart
              layout="vertical"
              data={catRows}
              margin={{ top: 4, right: 12, left: 0, bottom: 0 }}
              barCategoryGap={10}
            >
              <CartesianGrid horizontal={false} />
              <XAxis type="number" tickLine={false} axisLine={false} tickFormatter={rupeeTick} />
              <YAxis
                type="category"
                dataKey="name"
                tickLine={false}
                axisLine={false}
                width={110}
                tick={{ fill: 'var(--ink-2)' }}
              />
              <ChartTooltip
                cursor={false}
                content={<ChartTooltipContent indicator="line" formatter={rupees} />}
              />
              <ChartLegend content={<ChartLegendContent />} />
              {communities.map((c, i) => (
                <Bar
                  key={c.id}
                  dataKey={c.id}
                  stackId="mix"
                  fill={`var(--color-${c.id})`}
                  radius={i === communities.length - 1 ? [0, 4, 4, 0] : 0}
                />
              ))}
            </BarChart>
          </ChartContainer>
        </div>
      </section>

      {/* Six columns never fitted the narrow 1fr track of the pair above: the only compressible
          column was the community name, so every name wrapped mid-word and Margin and AOV were
          pushed outside the card. Full width gives them the room they need. */}
      <section>
        <div className="glass card reveal" style={{ padding: 0, overflow: 'hidden' }}>
          <div className="card__head" style={{ padding: '20px 20px 0' }}>
            <h2 className="card__title">The numbers</h2>
          </div>
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="data">
              <thead>
                <tr>
                  <th>Community</th>
                  <th style={{ textAlign: 'right' }}>Orders</th>
                  <th style={{ textAlign: 'right' }}>Revenue</th>
                  <th style={{ textAlign: 'right' }}>Profit</th>
                  <th style={{ textAlign: 'right' }}>Margin</th>
                  <th style={{ textAlign: 'right' }}>AOV</th>
                </tr>
              </thead>
              <tbody>
                {communities.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <span className="hstack" style={{ gap: 8 }}>
                        <span
                          style={{ width: 9, height: 9, borderRadius: 3, background: color(c.id) }}
                        />
                        <span className="data__name" style={{ fontWeight: 600 }}>
                          {c.name}
                        </span>
                      </span>
                      <div
                        className="muted"
                        style={{ fontSize: 11.5, marginTop: 2, marginLeft: 17 }}
                      >
                        {c.area} · {c.blocks} block{c.blocks === 1 ? '' : 's'}
                        {c.cancelled ? ` · ${c.cancelled} cancelled` : ''}
                      </div>
                    </td>
                    <td className="num" style={{ textAlign: 'right' }}>
                      {c.orders}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <span className="rupee">{inr(c.revenuePaise)}</span>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <span className="rupee">{inrSigned(c.profitPaise)}</span>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <span
                        className={`badge ${c.marginPct >= 25 ? 'st-CONFIRMED' : 'st-PENDING_PAYMENT'}`}
                      >
                        {c.marginPct}%
                      </span>
                    </td>
                    <td className="num" style={{ textAlign: 'right' }}>
                      {inr(c.aovPaise)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </>
  );
}

function Head() {
  return (
    <header className="topbar">
      <div>
        <h1 className="page-title">Statistics</h1>
        <p className="page-sub">Comparing all communities · revenue, cost, profit & sales</p>
      </div>
    </header>
  );
}
