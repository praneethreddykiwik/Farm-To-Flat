/**
 * AI usage: every AI model the app uses, ours (Drishti, the photo model) and the outside services
 * (Groq, and any fallback), with how often, how fast, how many tokens, whether it worked and who
 * uses it most (14 Dec 2026, owner's ask).
 *
 * One request (GET /admin/ai-usage) per filter change. Admins only: the top-users table names
 * customers (numbers masked). No photo, prompt or reply is ever recorded.
 */
import { useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { useResource } from '../lib/useApi.js';
import { ErrorNote, Stat, TableSkeleton } from '../components/ui.jsx';
import { DateRange, rangeLabel, useDateRange } from '../components/business.jsx';
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from '../components/chart.jsx';
import { IconBulb, IconChart, IconClock, IconUsers } from '../components/icons.jsx';
import { shortDate } from '../lib/format.js';

const ENGINE_COLORS = {
  own: 'var(--leaf)',
  groq: '#d39b2a',
  gemini: '#2c7fc0',
  together: '#7a5cc4',
  custom: '#8a9a8f',
};
const num = (n) => (n == null ? '—' : Number(n).toLocaleString('en-IN'));
const ms = (n) => (n == null ? '—' : n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${n} ms`);
const pct = (n) => (n == null ? '—' : `${n}%`);
const when = (t) =>
  new Date(t).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

export function AiUsage() {
  const dr = useDateRange('7d');
  const [feature, setFeature] = useState('');
  const [engine, setEngine] = useState('');
  const [model, setModel] = useState('');
  const [outcome, setOutcome] = useState('');
  const [customer, setCustomer] = useState('');
  const [grain, setGrain] = useState('day');

  const qs = useMemo(() => {
    const p = new URLSearchParams(dr.qs);
    if (feature) p.set('feature', feature);
    if (engine) p.set('engine', engine);
    if (model) p.set('model', model);
    if (outcome) p.set('outcome', outcome);
    if (/^\d{10}$/.test(customer.trim())) p.set('customer', customer.trim());
    if (grain !== 'day') p.set('grain', grain);
    return p.toString();
  }, [dr.qs, feature, engine, model, outcome, customer, grain]);

  const { data, error, loading, reload } = useResource(`/admin/ai-usage?${qs}`);
  const o = data?.options;
  const anyFilter = feature || engine || model || outcome || customer || grain !== 'day';
  const ownName = data?.services?.ownModel?.name || 'Drishti';

  return (
    <>
      <header className="topbar">
        <div>
          <h1 className="page-title">AI usage</h1>
          <p className="page-sub">
            Every AI answer: our own model {ownName} and the outside services, how fast, how many
            tokens, and who uses it · {rangeLabel(dr.range)}
          </p>
        </div>
      </header>

      <section className="glass card ca-filters">
        <DateRange dr={dr} />
        <div className="ca-filters__row">
          <Pick label="Feature" value={feature} set={setFeature} all="All features">
            {(o?.features || []).map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </Pick>
          <Pick label="Who answered" value={engine} set={setEngine} all="Every model">
            {(o?.engines || []).map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </Pick>
          <Pick label="Model" value={model} set={setModel} all="Every model id">
            {(o?.models || []).map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </Pick>
          <Pick label="Result" value={outcome} set={setOutcome} all="Worked or failed">
            <option value="ok">Worked</option>
            <option value="failed">Failed</option>
          </Pick>
          <Pick label="Group by" value={grain} set={setGrain}>
            <option value="day">Day</option>
            <option value="hour">Hour</option>
          </Pick>
          <label className="ca-filter">
            <span>Customer mobile</span>
            <input
              className="field__input"
              inputMode="numeric"
              placeholder="10 digits"
              value={customer}
              onChange={(e) => setCustomer(e.target.value.replace(/\D/g, '').slice(0, 10))}
            />
          </label>
          {anyFilter ? (
            <button
              type="button"
              className="chip"
              onClick={() => {
                setFeature('');
                setEngine('');
                setModel('');
                setOutcome('');
                setCustomer('');
                setGrain('day');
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
          <section className="grid-2 grid-2--even">
            <Lens data={data} ownName={ownName} />
            <Services data={data} />
          </section>
          <Trend data={data} />
          <Models data={data} />
          <section className="grid-2 grid-2--even">
            <Features data={data} />
            <Hours data={data} />
          </section>
          <Customers data={data} />
          <Errors data={data} />
          <Recent data={data} />
          <Guide ownName={ownName} keepDays={data.range.keepDays} />
        </div>
      )}
    </>
  );
}

/** @param {{ label: string, value: string, set: (v: string) => void, all?: string, children: any }} props */
function Pick({ label, value, set, all, children }) {
  return (
    <label className="ca-filter">
      <span>{label}</span>
      <select className="field__select" value={value} onChange={(e) => set(e.target.value)}>
        {all ? <option value="">{all}</option> : null}
        {children}
      </select>
    </label>
  );
}

/** @param {{ title: string, sub?: any, children: any }} props */
function Card({ title, sub, children }) {
  return (
    <section className="glass card reveal">
      <div className="card__head">
        <div>
          <h2 className="card__title">{title}</h2>
          {sub ? (
            <p className="muted" style={{ fontSize: 12.5, margin: '2px 0 0' }}>
              {sub}
            </p>
          ) : null}
        </div>
      </div>
      {children}
    </section>
  );
}
const Empty = ({ children = 'Nothing in this range yet.' }) => (
  <p className="muted ca-empty">{children}</p>
);

function Kpis({ data }) {
  const t = data.totals;
  const items = [
    {
      icon: <IconChart />,
      value: num(t.requests),
      label: `Requests · ${num(t.perDay)} a day`,
    },
    { icon: <IconBulb />, value: pct(t.answeredPct), label: 'Answered (an AI reply was shown)' },
    { icon: <IconChart />, value: num(t.calls), label: `Model calls · ${num(t.failed)} failed` },
    { icon: <IconClock />, value: ms(t.p50Ms), label: `Typical time · slowest 5%: ${ms(t.p95Ms)}` },
    {
      icon: <IconChart />,
      value: num(t.tokensIn + t.tokensOut),
      label: `Tokens · ${num(t.tokensIn)} in, ${num(t.tokensOut)} out`,
    },
    { icon: <IconUsers />, value: num(t.customers), label: 'Customers who used AI' },
  ];
  return (
    <section className="stat-grid">
      {items.map((s) => (
        <Stat key={s.label} {...s} />
      ))}
    </section>
  );
}

function Share({ label, n, of, color }) {
  const p = of ? Math.round((n / of) * 100) : 0;
  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13.5 }}>
        <span>{label}</span>
        <span className="muted">
          {num(n)} · {p}%
        </span>
      </div>
      <div style={{ height: 8, borderRadius: 4, background: 'var(--line, #e6ebe7)' }}>
        <div style={{ width: `${p}%`, height: 8, borderRadius: 4, background: color }} />
      </div>
    </div>
  );
}

function Lens({ data, ownName }) {
  const l = data.lens;
  return (
    <Card
      title="Lens: who answered each photo"
      sub={`${ownName} is asked first. It answers alone only when sure; otherwise Groq answers (shown as G in the app). With Groq paused (LENS_GROQ=off), ${ownName} answers every photo, as a guess when not sure.`}
    >
      {!l.photos ? (
        <Empty>No photo searches in this range.</Empty>
      ) : (
        <>
          <Share label={`${ownName}, sure`} n={l.own} of={l.photos} color={ENGINE_COLORS.own} />
          <Share
            label={`${ownName}, a guess (Groq could not answer, or is paused)`}
            n={l.ownGuess}
            of={l.photos}
            color="var(--sprout)"
          />
          <Share label="Groq (G)" n={l.outside} of={l.photos} color={ENGINE_COLORS.groq} />
          <Share label="No answer (error or busy)" n={l.none} of={l.photos} color="#c4553a" />
          {l.sure && l.ownAsked ? (
            <>
              <p className="muted" style={{ fontSize: 12.5, margin: '12px 0 4px' }}>
                How sure {ownName} was about its best guess (it answers alone at 95% or more, and
                only for products it is cleared for)
              </p>
              <Share
                label="95% or more"
                n={l.sure.from95}
                of={l.ownAsked}
                color={ENGINE_COLORS.own}
              />
              <Share label="80 to 95%" n={l.sure.from80} of={l.ownAsked} color="var(--sprout)" />
              <Share label="50 to 80%" n={l.sure.from50} of={l.ownAsked} color="#d9b44a" />
              <Share label="Under 50%" n={l.sure.under50} of={l.ownAsked} color="#c4553a" />
              {l.sure.notOurs ? (
                <p className="muted" style={{ fontSize: 12.5, margin: '6px 0 0' }}>
                  On {num(l.sure.notOurs)} of {num(l.ownAsked)} photos its top answer was “not one
                  of our products” (often a busy background); it still offers its best product as a
                  guess when Groq cannot answer.
                </p>
              ) : null}
              {l.sure.notLoaded ? (
                <Share
                  label="Model not loaded (see Models and limits)"
                  n={l.sure.notLoaded}
                  of={l.ownAsked}
                  color="var(--tomato)"
                />
              ) : null}
            </>
          ) : null}
          <p className="muted" style={{ fontSize: 12.5, marginTop: 8 }}>
            {num(l.photos)} photos · {ownName} took {ms(l.ownP50Ms)} typically
            {l.ownAsked < l.photos
              ? ` · not asked on ${num(l.photos - l.ownAsked)} (switched off)`
              : ''}
          </p>
        </>
      )}
    </Card>
  );
}

function Services({ data }) {
  const s = data.services;
  const g = s.groqLimits;
  return (
    <Card title="Models and limits" sub="What this server is set up to use right now">
      <table className="data">
        <tbody>
          <tr>
            <td className="data__name">{s.ownModel.name}</td>
            <td>
              {s.ownModel.id} · on our server ·{' '}
              {s.ownModel.on ? (
                s.ownModel.state === 'failed' ? (
                  <span style={{ color: 'var(--tomato)' }}>
                    on, but failed to load: {s.ownModel.error}
                  </span>
                ) : (
                  <>
                    <strong>on</strong>
                    {s.ownModel.state && s.ownModel.state !== 'ready'
                      ? ` (${s.ownModel.state})`
                      : ' · loaded'}
                  </>
                )
              ) : (
                <span style={{ color: 'var(--tomato)' }}>off (LENS_MODEL)</span>
              )}
            </td>
          </tr>
          <tr>
            <td className="data__name">Photo search</td>
            <td>
              {s.lensGroq === false && !s.ownModel.on ? (
                <span style={{ color: 'var(--tomato)' }}>
                  not working: Groq is paused (LENS_GROQ=off) and {s.ownModel.name} is off
                  (LENS_MODEL)
                </span>
              ) : s.lensGroq === false ? (
                <>
                  <strong>{s.ownModel.name} only</strong> · Groq paused (LENS_GROQ=off): every photo
                  gets {s.ownModel.name}’s answer or best guess, and no photo leaves our server
                </>
              ) : (
                <>
                  {s.ownModel.name} first, then Groq when it is not sure · set LENS_GROQ=off to
                  pause Groq
                </>
              )}
            </td>
          </tr>
          <tr>
            <td className="data__name">Outside services</td>
            <td style={{ fontSize: 12.5 }}>{String(s.chain).replace('[ai] ', '')}</td>
          </tr>
          <tr>
            <td className="data__name">Groq calls today</td>
            <td>
              {num(s.groqCallsToday)}
              {g?.requestsPerDay ? ` of ${num(g.requestsPerDay)} a day allowed` : ''}
            </td>
          </tr>
          {g ? (
            <tr>
              <td className="data__name">Groq allowance</td>
              <td style={{ fontSize: 12.5 }}>
                {num(g.requestsLeft)} requests left today · {num(g.tokensLeft)} of{' '}
                {num(g.tokensPerMinute)} tokens left this minute · read {when(g.at)}
              </td>
            </tr>
          ) : (
            <tr>
              <td className="data__name">Groq allowance</td>
              <td className="muted">Shown after the next Groq call</td>
            </tr>
          )}
        </tbody>
      </table>
    </Card>
  );
}

function Trend({ data }) {
  const engines = data.options.engines.map((e) => e.id);
  const config = Object.fromEntries(
    data.options.engines.map((e) => [
      e.id,
      { label: e.label, color: ENGINE_COLORS[e.id] || '#8a9a8f' },
    ]),
  );
  const rows = data.over.map((r) => ({
    ...r,
    label: data.range.grain === 'hour' ? r.bucket.slice(5) : shortDate(r.bucket),
  }));
  return (
    <Card
      title={`Model calls, ${data.range.grain === 'hour' ? 'hourly' : 'daily'}`}
      sub="Each bar split by who was called (IST)"
    >
      {!data.totals.calls ? (
        <Empty />
      ) : (
        <ChartContainer height={260} config={config}>
          <BarChart data={rows} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="label"
              tickLine={false}
              axisLine={false}
              tickMargin={8}
              minTickGap={16}
            />
            <YAxis tickLine={false} axisLine={false} width={40} allowDecimals={false} />
            <ChartTooltip cursor={false} content={<ChartTooltipContent indicator="dot" />} />
            {engines.map((k) => (
              <Bar key={k} dataKey={k} stackId="a" fill={`var(--color-${k})`} />
            ))}
            <ChartLegend content={<ChartLegendContent />} />
          </BarChart>
        </ChartContainer>
      )}
    </Card>
  );
}

function Models({ data }) {
  return (
    <Card
      title="Every model, side by side"
      sub="Shown = its answer was the one the customer saw. Typical = half the calls were faster; slowest 5% = 95 in 100 were faster."
    >
      {!data.byModel.length ? (
        <Empty />
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Model</th>
                <th>Calls</th>
                <th>Shown</th>
                <th>Worked</th>
                <th>Average</th>
                <th>Typical</th>
                <th>Slowest 5%</th>
                <th>Slowest</th>
                <th>Tokens in</th>
                <th>Tokens out</th>
                <th>Tokens a call</th>
              </tr>
            </thead>
            <tbody>
              {data.byModel.map((m) => (
                <tr key={`${m.engine}|${m.model}`}>
                  <td className="data__name">
                    {m.engineLabel}
                    <div className="muted" style={{ fontSize: 12 }}>
                      {m.model} · {m.kind === 'local' ? 'our server' : m.kind}
                    </div>
                  </td>
                  <td>{num(m.calls)}</td>
                  <td>{num(m.shown)}</td>
                  <td>{pct(m.okPct)}</td>
                  <td>{ms(m.avgMs)}</td>
                  <td>{ms(m.p50Ms)}</td>
                  <td>{ms(m.p95Ms)}</td>
                  <td>{ms(m.maxMs)}</td>
                  <td>{m.engine === 'own' ? 'none' : num(m.tokensIn)}</td>
                  <td>{m.engine === 'own' ? 'none' : num(m.tokensOut)}</td>
                  <td>{m.engine === 'own' ? '—' : num(m.avgTokens)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function Features({ data }) {
  return (
    <Card title="By feature" sub="Requests = things customers asked for; calls include fallbacks">
      {!data.byFeature.length ? (
        <Empty />
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Feature</th>
                <th>Requests</th>
                <th>Calls</th>
                <th>Customers</th>
                <th>Worked</th>
                <th>Typical</th>
                <th>Tokens</th>
              </tr>
            </thead>
            <tbody>
              {data.byFeature.map((f) => (
                <tr key={f.feature}>
                  <td className="data__name">{f.label}</td>
                  <td>{num(f.requests)}</td>
                  <td>{num(f.calls)}</td>
                  <td>{num(f.customers)}</td>
                  <td>{pct(f.okPct)}</td>
                  <td>{ms(f.p50Ms)}</td>
                  <td>{num(f.tokensIn + f.tokensOut)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function Hours({ data }) {
  const rows = data.hours.map((h) => ({ ...h, label: `${h.hour}` }));
  return (
    <Card title="Time of day" sub="Model calls by hour (IST), across the range">
      <ChartContainer height={220} config={{ calls: { label: 'Calls', color: 'var(--leaf)' } }}>
        <BarChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="label" tickLine={false} axisLine={false} interval={2} />
          <YAxis tickLine={false} axisLine={false} width={32} allowDecimals={false} />
          <ChartTooltip cursor={false} content={<ChartTooltipContent indicator="dot" />} />
          <Bar dataKey="calls" fill="var(--color-calls)" radius={3} />
        </BarChart>
      </ChartContainer>
    </Card>
  );
}

const FEATURE_SHORT = { lens: 'Lens', calories: 'Calories', planner: 'Planner', names: 'Names' };

function Customers({ data }) {
  return (
    <Card
      title="Who uses AI most"
      sub="Top 50 in this range. Numbers are masked; open Customers to see more about someone."
    >
      {!data.topCustomers.length ? (
        <Empty />
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Customer</th>
                <th>Requests</th>
                <th>By feature</th>
                <th>Our model</th>
                <th>Outside</th>
                <th>Failed</th>
                <th>Tokens</th>
                <th>Last used</th>
              </tr>
            </thead>
            <tbody>
              {data.topCustomers.map((c) => (
                <tr key={c.id || 'staff'}>
                  <td className="data__name">
                    {c.name}
                    {c.mobile ? (
                      <div className="muted" style={{ fontSize: 12 }}>
                        {c.mobile}
                      </div>
                    ) : null}
                  </td>
                  <td>{num(c.requests)}</td>
                  <td style={{ fontSize: 12.5 }}>
                    {Object.entries(c.byFeature)
                      .map(([f, n]) => `${FEATURE_SHORT[f] || f} ${n}`)
                      .join(' · ')}
                  </td>
                  <td>{num(c.own)}</td>
                  <td>{num(c.outside)}</td>
                  <td>{num(c.failed)}</td>
                  <td>{num(c.tokens)}</td>
                  <td>{when(c.lastAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function Errors({ data }) {
  return (
    <Card
      title="Why calls failed"
      sub="429 / 413 = the service's limit was reached; too slow = the next one was asked; 5xx = the service had a problem"
    >
      {!data.errors.length ? (
        <Empty>No failures in this range.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Service</th>
                <th>Reason</th>
                <th>Times</th>
                <th>Last</th>
              </tr>
            </thead>
            <tbody>
              {data.errors.map((e) => (
                <tr key={`${e.engine}|${e.reason}`}>
                  <td className="data__name">{e.engine}</td>
                  <td>{e.reason}</td>
                  <td>{num(e.n)}</td>
                  <td>{when(e.last)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function Recent({ data }) {
  return (
    <Card title="Latest calls" sub="The newest 150 in this range, newest first">
      {!data.recent.length ? (
        <Empty />
      ) : (
        <div className="table-wrap" style={{ maxHeight: 520, overflowY: 'auto' }}>
          <table className="data">
            <thead>
              <tr>
                <th>When</th>
                <th>Feature</th>
                <th>Model</th>
                <th>Time</th>
                <th>Result</th>
                <th>Tokens</th>
                <th>Customer</th>
              </tr>
            </thead>
            <tbody>
              {data.recent.map((r, i) => (
                <tr key={`${r.t}-${i}`}>
                  <td>{when(r.t)}</td>
                  <td>{FEATURE_SHORT[r.feature] || r.feature}</td>
                  <td>
                    {r.engine === 'own' ? 'Drishti' : r.engine}
                    <div className="muted" style={{ fontSize: 12 }}>
                      {r.model}
                    </div>
                  </td>
                  <td>{ms(r.ms)}</td>
                  <td>
                    {!r.ok ? (
                      <span style={{ color: 'var(--tomato)' }}>failed · {r.reason}</span>
                    ) : r.shown ? (
                      r.guess ? (
                        'shown, as a guess'
                      ) : (
                        <strong>shown</strong>
                      )
                    ) : (
                      <span className="muted">worked, not shown</span>
                    )}
                    {r.ownSure != null ? (
                      <div className="muted" style={{ fontSize: 12 }}>
                        {Math.round(r.ownSure * 100)}% sure
                        {r.ownSawOther ? ' it is not one of our products' : ' of its best guess'}
                      </div>
                    ) : null}
                  </td>
                  <td>
                    {r.tokensIn || r.tokensOut ? `${num(r.tokensIn)} + ${num(r.tokensOut)}` : '—'}
                  </td>
                  <td>
                    {r.customer.name}
                    {r.customer.mobile ? (
                      <div className="muted" style={{ fontSize: 12 }}>
                        {r.customer.mobile}
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function Guide({ ownName, keepDays }) {
  const rows = [
    [
      'Request',
      'One thing a customer asked for: a photo, a meal plan, a plate to count. The number to watch for demand.',
    ],
    [
      'Call',
      `One question to one model. A photo is first a call to ${ownName}; if it is not sure, a second call goes to Groq. If Groq is busy, a third may go to the next service.`,
    ],
    [
      'Shown',
      'The call whose answer the customer saw. In the app, the lens prints the model under the answer: Drishti, or G for Groq.',
    ],
    [
      'Typical and slowest 5%',
      'Typical is the middle (median) time: half the calls were faster. Slowest 5% (p95) is what the unlucky customer waits; watch this, not the average.',
    ],
    [
      'Tokens',
      `How much text a service read (in) and wrote (out); outside services bill and rate-limit by tokens. ${ownName} runs on our server and uses none.`,
    ],
    [
      'Failed',
      '429 or 413 means the service’s free allowance ran out for the minute or the day; the customer then gets the next service or our model’s guess.',
    ],
  ];
  return (
    <Card
      title="How to read this page"
      sub={`Records are kept ${keepDays} days. No photo, prompt or reply is stored.`}
    >
      <table className="data">
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k}>
              <td className="data__name" style={{ width: 170 }}>
                {k}
              </td>
              <td style={{ fontSize: 13 }}>{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
