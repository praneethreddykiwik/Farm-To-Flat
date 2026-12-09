/**
 * Rapture7 WP-14 — the item scorecard: each item by orders per week, households buying, repeat
 * buyers, margin per unit and wastage, in four SUGGESTED groups; and 4-week trials that end in a
 * recorded keep / reprice / drop decision. The same table is a sheet in the weekly workbook.
 */
import { useMemo, useState } from 'react';
import { api } from '../lib/api.js';
import { confirmAsk, promptAsk, toast, useResource } from '../lib/useApi.js';
import { viewOnlyNow } from '../lib/nav-access.js';
import { inr, shortDate } from '../lib/format.js';
import { Tabs } from './business.jsx';
import { ErrorNote, TableSkeleton } from './ui.jsx';

const DECIDE = { KEEP: 'Keep', REPRICE: 'Reprice', DROP: 'Drop' };
const GROUP_TONE = {
  KEEP: 'var(--leaf, #2f7a4a)',
  REPRICE: '#b7791f',
  PROMOTE: '#2b6cb0',
  DROP: '#c0392b',
};

function TrialCell({ p, onChange }) {
  const t = p.trial;
  const ro = viewOnlyNow();
  async function start() {
    if (
      !(await confirmAsk(
        `Start a 4-week trial for ${p.name}? At the end, record keep, reprice or drop.`,
      ))
    )
      return;
    try {
      await api.post(`/admin/products/${p.id}/trial`, {});
      toast(`${p.name}: trial started`);
      onChange();
    } catch (e) {
      toast(e.message || 'Could not start the trial', 'err');
    }
  }
  async function decide(decision) {
    const note = await promptAsk(`${DECIDE[decision]} ${p.name}: a short reason (optional)`, {
      maxLength: 200,
      okLabel: DECIDE[decision],
    });
    if (note === null) return;
    try {
      await api.post(`/admin/products/${p.id}/trial`, { decision, note: note || null });
      toast(`${p.name}: ${DECIDE[decision].toLowerCase()} recorded`);
      onChange();
    } catch (e) {
      toast(e.message || 'Could not record the decision', 'err');
    }
  }
  if (!t || t.state === 'DECIDED')
    return (
      <span className="hstack" style={{ gap: 6, justifyContent: 'flex-end' }}>
        {t?.decision && (
          <span className="muted" style={{ fontSize: 12 }} title={t.note || ''}>
            {DECIDE[t.decision]} · {shortDate(t.decidedAt)}
          </span>
        )}
        <button className="btn btn--ghost btn--sm" disabled={ro} onClick={start}>
          Start trial
        </button>
      </span>
    );
  return (
    <span className="hstack" style={{ gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
      <span className="muted" style={{ fontSize: 12 }}>
        {t.state === 'DUE' ? 'Trial over — decide' : `Trial to ${shortDate(t.endsAt)}`}
      </span>
      {Object.keys(DECIDE).map((d) => (
        <button
          key={d}
          className={`btn btn--sm ${t.state === 'DUE' ? 'btn--primary' : 'btn--ghost'}`}
          disabled={ro}
          onClick={() => decide(d)}
        >
          {DECIDE[d]}
        </button>
      ))}
    </span>
  );
}

export function ItemScorecard({ qs }) {
  const { data, error, reload } = useResource(`/admin/insights/scorecard?${qs}`);
  const [group, setGroup] = useState('all');
  const rows = useMemo(
    () => (data?.items || []).filter((p) => group === 'all' || p.group === group),
    [data, group],
  );
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!data)
    return (
      <div className="glass card">
        <TableSkeleton rows={5} />
      </div>
    );
  const tabs = [
    { key: 'all', label: 'All', count: data.items.length },
    ...data.groups.map((g) => ({ key: g.key, label: g.label, count: g.count })),
  ];
  return (
    <div className="glass card reveal" style={{ padding: 0 }}>
      <div style={{ padding: '14px 16px 0' }}>
        <b>Item scorecard</b>
        <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>
          Suggested groups, not automatic: margin target {data.settings.targetMarginPct}% after
          wastage; the middle item sells {data.middleOrdersPerWeek} orders a week.
          {data.trialsDue ? ` ${data.trialsDue} trial(s) due for a decision.` : ''}
        </div>
        <div style={{ marginTop: 10 }}>
          <Tabs sheet tabs={tabs} value={group} onChange={setGroup} />
        </div>
      </div>
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th>Item</th>
              <th>Group</th>
              <th className="num">Orders / week</th>
              <th className="num">Households</th>
              <th className="num">Repeat buyers</th>
              <th className="num">Margin / unit</th>
              <th className="num">Wastage</th>
              <th className="num">Trial</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id}>
                <td className="data__name" style={{ fontWeight: 600 }}>
                  {p.name}
                </td>
                <td>
                  <span
                    style={{
                      color: GROUP_TONE[p.group],
                      fontWeight: 600,
                      fontSize: 12.5,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {data.groups.find((g) => g.key === p.group)?.label}
                  </span>
                </td>
                <td className="num">{p.ordersPerWeek}</td>
                <td className="num">{p.households}</td>
                <td className="num">{p.repeatBuyers}</td>
                <td className="num">
                  {p.marginPerUnitPaise == null ? '—' : inr(p.marginPerUnitPaise)}
                </td>
                <td className="num">{Number(p.wastagePaise) ? inr(p.wastagePaise) : '—'}</td>
                <td className="num">
                  <TrialCell p={p} onChange={reload} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
