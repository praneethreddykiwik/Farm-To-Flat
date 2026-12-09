/**
 * Rapture7 WP-15 — the habit report: how often households order, each household's mornings and
 * weekly streak, a tower cut with share of flats, and the "no order in N days" / "first but no
 * second" lists. Flats per community and tower are entered here.
 */
import { useState } from 'react';
import { api } from '../lib/api.js';
import { toast, useResource } from '../lib/useApi.js';
import { viewOnlyNow } from '../lib/nav-access.js';
import { shortDate } from '../lib/format.js';
import { Tabs } from './business.jsx';
import { ErrorNote, Stat, TableSkeleton } from './ui.jsx';
import { IconClock, IconTrend, IconUsers } from './icons.jsx';

const FILTERS = [
  { key: '', label: 'Ordered in range' },
  { key: 'quiet', label: 'No order in N days' },
  { key: 'firstNoSecond', label: 'First but no second' },
];

function FlatsEditor({ community, onSaved }) {
  const list = useResource('/admin/communities');
  const c = (list.data?.communities || []).find((x) => x.id === community.id);
  const [flats, setFlats] = useState(community.flats ?? '');
  // Start from what is saved: the server replaces the whole tower list on save.
  const [towers, setTowers] = useState(
    /** @type {Record<string,string>} */ (
      Object.fromEntries(Object.entries(community.towerFlats || {}).map(([k, v]) => [k, String(v)]))
    ),
  );
  const [busy, setBusy] = useState(false);
  async function save() {
    const t = {};
    for (const [k, v] of Object.entries(towers)) if (v !== '') t[k] = Number(v);
    for (const v of [flats, ...Object.values(t)])
      if (v !== '' && !(Number(v) >= 0 && Number.isInteger(Number(v))))
        return toast('Flats must be whole numbers', 'err');
    setBusy(true);
    try {
      await api.put(`/admin/insights/flats/${community.id}`, {
        flats: flats === '' ? null : Number(flats),
        ...(Object.keys(t).length ? { towers: t } : {}),
      });
      toast(`${community.name}: flats saved`);
      onSaved();
    } catch (e) {
      toast(e.message || 'Could not save', 'err');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="vstack" style={{ gap: 8, padding: '10px 0' }}>
      <label className="field">
        <span className="field__label">Flats in {community.name}</span>
        <input
          className="field__input"
          type="number"
          min="0"
          value={flats}
          onChange={(e) => setFlats(e.target.value)}
        />
      </label>
      <div className="hstack" style={{ gap: 8, flexWrap: 'wrap' }}>
        {(c?.blocks || []).map((b) => (
          <label key={b} className="field" style={{ width: 120 }}>
            <span className="field__label">{b}</span>
            <input
              className="field__input"
              type="number"
              min="0"
              placeholder="flats"
              value={towers[b] ?? ''}
              onChange={(e) => setTowers((t) => ({ ...t, [b]: e.target.value }))}
            />
          </label>
        ))}
      </div>
      <div className="hstack" style={{ justifyContent: 'flex-end' }}>
        <button
          className="btn btn--primary btn--sm"
          disabled={busy || viewOnlyNow()}
          onClick={save}
        >
          {busy ? 'Saving…' : 'Save flats'}
        </button>
      </div>
    </div>
  );
}

export function HabitReport({ qs }) {
  const [filter, setFilter] = useState('');
  const [days, setDays] = useState(14);
  const [editing, setEditing] = useState(/** @type {string|null} */ (null));
  const { data, error, reload } = useResource(
    `/admin/insights/habit?${qs}&filter=${filter}&noOrderDays=${days}`,
  );
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!data)
    return (
      <div className="glass card">
        <TableSkeleton rows={6} />
      </div>
    );
  const most = Math.max(1, ...data.spread.map((b) => b.households));
  return (
    <div className="vstack" style={{ gap: 16 }}>
      <div className="stat-grid">
        <Stat
          icon={<IconUsers size={18} />}
          label="Households ordering in range"
          value={data.orderingInRange}
        />
        <Stat
          icon={<IconTrend size={18} />}
          label="Ordering three weeks running"
          value={data.threeWeeksRunning}
        />
        <Stat
          icon={<IconUsers size={18} />}
          label="First but no second"
          value={data.firstButNoSecond}
        />
        <Stat
          icon={<IconClock size={18} />}
          label={`No order in ${data.noOrderDays} days`}
          value={data.quiet}
        />
      </div>

      <div className="grid-2 grid-2--even">
        <div className="glass card">
          <b>How often households ordered</b>
          <div className="vstack" style={{ gap: 6, marginTop: 10 }}>
            {data.spread.map((b) => (
              <div key={b.key} className="hstack" style={{ gap: 10 }}>
                <span style={{ width: 90, fontSize: 13 }}>{b.label}</span>
                <div
                  style={{ flex: 1, background: 'var(--hairline)', borderRadius: 6, height: 10 }}
                >
                  <div
                    style={{
                      width: `${(b.households / most) * 100}%`,
                      background: 'var(--leaf, #2f7a4a)',
                      height: 10,
                      borderRadius: 6,
                    }}
                  />
                </div>
                <span className="mono" style={{ width: 36, textAlign: 'right' }}>
                  {b.households}
                </span>
              </div>
            ))}
          </div>
        </div>
        <div className="glass card">
          <b>Communities</b>
          <table className="data" style={{ marginTop: 6 }}>
            <thead>
              <tr>
                <th>Community</th>
                <th className="num">Households</th>
                <th className="num">Flats</th>
                <th className="num">Share</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.communities.map((c) => (
                <tr key={c.id}>
                  <td className="data__name">{c.name}</td>
                  <td className="num">{c.households}</td>
                  <td className="num">{c.flats ?? '—'}</td>
                  <td className="num">
                    {c.shareOfFlatsPct == null ? '—' : `${c.shareOfFlatsPct}%`}
                  </td>
                  <td className="num">
                    <button
                      className="btn btn--ghost btn--sm"
                      onClick={() => setEditing(editing === c.id ? null : c.id)}
                    >
                      Flats
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {editing && (
            <FlatsEditor
              key={editing}
              community={data.communities.find((c) => c.id === editing)}
              onSaved={() => {
                setEditing(null);
                reload();
              }}
            />
          )}
        </div>
      </div>

      <div className="glass card" style={{ padding: 0 }}>
        <div style={{ padding: '14px 16px 4px' }}>
          <b>Towers</b>
        </div>
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Tower</th>
                <th>Community</th>
                <th className="num">Households</th>
                <th className="num">Ordering in range</th>
                <th className="num">Orders</th>
                <th className="num">3 weeks running</th>
                <th className="num">Share of flats</th>
              </tr>
            </thead>
            <tbody>
              {data.towers.map((t) => (
                <tr key={`${t.communityId}|${t.tower}`}>
                  <td className="data__name" style={{ fontWeight: 600 }}>
                    {t.tower}
                  </td>
                  <td className="muted">{t.community}</td>
                  <td className="num">{t.households}</td>
                  <td className="num">{t.orderingInRange}</td>
                  <td className="num">{t.ordersInRange}</td>
                  <td className="num">{t.threeWeeksRunning}</td>
                  <td className="num">
                    {t.shareOfFlatsPct == null ? '—' : `${t.shareOfFlatsPct}% of ${t.flats}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="glass card" style={{ padding: 0 }}>
        <div
          className="hstack"
          style={{ padding: '14px 16px 0', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}
        >
          <b style={{ marginRight: 'auto' }}>Households</b>
          {filter === 'quiet' && (
            <label className="hstack" style={{ gap: 6, fontSize: 13 }}>
              No order in
              <input
                className="field__input"
                style={{ width: 70 }}
                type="number"
                min="1"
                max="365"
                value={days}
                onChange={(e) => setDays(Math.max(1, Math.min(365, Number(e.target.value) || 1)))}
              />
              days
            </label>
          )}
        </div>
        <div style={{ paddingTop: 8 }}>
          <Tabs sheet tabs={FILTERS} value={filter} onChange={setFilter} />
        </div>
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Household</th>
                <th className="num">Orders in range</th>
                <th className="num">Streak (weeks)</th>
                <th className="num">Days since last</th>
                <th>Mornings ordered</th>
              </tr>
            </thead>
            <tbody>
              {data.list.map((h) => (
                <tr key={h.key}>
                  <td className="data__name">
                    {h.flat ? `${h.flat}, ` : ''}
                    {h.tower} · <span className="muted">{h.community}</span>
                  </td>
                  <td className="num">{h.ordersInRange}</td>
                  <td className="num">{h.streakWeeks}</td>
                  <td className="num">{h.daysSinceLast}</td>
                  <td className="muted" style={{ fontSize: 12 }}>
                    {(h.timeline.length ? h.timeline : [h.lastMorning]).map(shortDate).join(' · ')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {data.listTotal > data.list.length && (
            <div className="muted" style={{ padding: 12, fontSize: 12.5 }}>
              Showing {data.list.length} of {data.listTotal}.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
