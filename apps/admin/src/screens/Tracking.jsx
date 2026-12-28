/**
 * Box tracking (M12 / M19 / M21) — the ops view the spec's "Boxes" and dashboard areas ask for, and
 * the one the build was missing. Staff see every box by date, walk it along the tracker
 * (Scheduled → Sown → Growing → Harvested → On its way → Delivered), move or skip it, add a
 * replacement, or refund one to the household's wallet — every action stores a reason. The figures
 * at the top are the M21 dashboard (active subscriptions, boxes due, skips and cancels by reason).
 *
 * Talks to GET /admin/microgreens/boxes?from=&to=, GET /admin/microgreens/dashboard, the
 * POST /admin/microgreens/boxes/:sub/:box/{stage,move,skip,refund,replace} actions, and the
 * boxes.csv export. All ADMIN_UP.
 */
import { useMemo, useState } from 'react';
import { useResource } from '../lib/useApi.js';
import { api } from '../lib/api.js';
import { confirmAsk, promptAsk, toast } from '../lib/useApi.js';
import { ErrorNote, Stat, TableSkeleton } from '../components/ui.jsx';
import { IconLeaf, IconTruck, IconUsers, IconBox } from '../components/icons.jsx';
import { toRupees } from '../lib/format.js';

const SIZE_LABELS = { single: 'Single', couple: 'Couple', family: 'Family' };
const rupees = (paise) => `₹${Number(toRupees(paise || 0)).toLocaleString('en-IN')}`;
const addDays = (iso, n) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const today = () => new Date().toISOString().slice(0, 10);

// Stored stage -> the next forward step a box can be walked to, and the words on the button.
const NEXT = { Scheduled: 'Sown', Sown: 'Harvested', Harvested: 'OnWay', OnWay: 'Delivered' };
const NEXT_LABEL = {
  Sown: 'Mark sown',
  Harvested: 'Mark harvested',
  OnWay: 'Out for delivery',
  Delivered: 'Mark delivered',
};
// Stage -> a tint for the little status pill.
const STAGE_TINT = {
  Scheduled: '#64748b',
  Sown: '#16a34a',
  Growing: '#16a34a',
  Harvested: '#0891b2',
  OnWay: '#2563eb',
  Delivered: '#15803d',
  Skipped: '#b45309',
  Moved: '#7c3aed',
  Refunded: '#dc2626',
};

function StagePill({ stage, label }) {
  const tint = STAGE_TINT[stage] || '#64748b';
  return (
    <span
      style={{
        display: 'inline-block',
        padding: '2px 10px',
        borderRadius: 999,
        fontSize: 12,
        fontWeight: 600,
        color: tint,
        background: `${tint}1a`,
        border: `1px solid ${tint}33`,
        whiteSpace: 'nowrap',
      }}
    >
      {label || stage}
    </span>
  );
}

export function Tracking() {
  const [from, setFrom] = useState(addDays(today(), -3));
  const [to, setTo] = useState(addDays(today(), 14));
  const [busy, setBusy] = useState(null); // boxId currently acting

  const range = `/admin/microgreens/boxes?from=${from}&to=${to}`;
  const { data, loading, error, reload } = useResource(range);
  const dash = useResource('/admin/microgreens/dashboard');
  const boxes = useMemo(() => data?.boxes || [], [data]);
  const d = dash.data || {};

  async function act(row, run, okMsg) {
    setBusy(row.boxId);
    try {
      await run();
      toast(okMsg);
      reload();
      dash.reload();
    } catch (e) {
      toast(e?.message || 'Could not update the box', 'err');
    } finally {
      setBusy(null);
    }
  }

  const advance = (row) => {
    const stage = NEXT[row.stage];
    if (!stage) return;
    act(
      row,
      () =>
        api.post(`/admin/microgreens/boxes/${row.subscriptionId}/${row.boxId}/stage`, { stage }),
      `Box ${row.boxNumber} → ${NEXT_LABEL[stage]}`,
    );
  };

  const move = async (row) => {
    const date = await promptAsk(`Move box ${row.boxNumber} to which date? (YYYY-MM-DD)`, {
      placeholder: today(),
    });
    if (!date) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date.trim()))
      return toast('Give the date as YYYY-MM-DD.', 'err');
    const reason = await promptAsk('Why is it moving? (optional — the household is told)', {
      maxLength: 200,
      okLabel: 'Move box',
    });
    act(
      row,
      () =>
        api.post(`/admin/microgreens/boxes/${row.subscriptionId}/${row.boxId}/move`, {
          deliveryDate: date.trim(),
          reason: reason || undefined,
        }),
      `Box ${row.boxNumber} moved to ${date.trim()}`,
    );
  };

  const skip = async (row) => {
    const reason = await promptAsk(
      `Skip box ${row.boxNumber}? Give a reason (crop failure, no delivery…).`,
      { maxLength: 200, okLabel: 'Skip box' },
    );
    if (reason === null) return;
    act(
      row,
      () =>
        api.post(`/admin/microgreens/boxes/${row.subscriptionId}/${row.boxId}/skip`, {
          reason: reason || undefined,
        }),
      `Box ${row.boxNumber} skipped`,
    );
  };

  const replace = async (row) => {
    const reason = await promptAsk(`Add a replacement box at the end of this run? Give a reason.`, {
      maxLength: 200,
      okLabel: 'Add replacement',
    });
    if (reason === null) return;
    act(
      row,
      () =>
        api.post(`/admin/microgreens/boxes/${row.subscriptionId}/${row.boxId}/replace`, {
          reason: reason || undefined,
        }),
      'Replacement box added',
    );
  };

  const refund = async (row) => {
    const ok = await confirmAsk(`Refund box ${row.boxNumber} to the household's wallet?`);
    if (!ok) return;
    const reason = await promptAsk('Reason for the refund (stored).', {
      maxLength: 200,
      okLabel: 'Refund box',
    });
    if (reason === null) return;
    act(
      row,
      () =>
        api.post(`/admin/microgreens/boxes/${row.subscriptionId}/${row.boxId}/refund`, {
          reason: reason || undefined,
        }),
      `Box ${row.boxNumber} refunded`,
    );
  };

  const exportCsv = () =>
    api
      .download(
        `/admin/microgreens/boxes.csv?from=${from}&to=${to}`,
        `microgreens-boxes-${from}_${to}.csv`,
      )
      .catch((e) => toast(e?.message || 'Could not export', 'err'));

  const totals = d.totals || {};

  return (
    <>
      <header className="topbar">
        <div>
          <h1 className="page-title">Box tracking</h1>
          <p className="page-sub">
            Every microgreens box by day. Walk each one along the tracker as the grower sows,
            harvests and hands it over; move, skip, replace or refund a box with a reason. Figures
            update live.
          </p>
        </div>
        <button className="btn btn--ghost" onClick={exportCsv}>
          Export CSV
        </button>
      </header>

      {/* M21 dashboard summary */}
      <div className="stat-grid" style={{ marginBottom: 16 }}>
        <Stat icon={<IconUsers />} value={totals.active ?? '—'} label="Active subscriptions" />
        <Stat
          icon={<IconTruck />}
          value={totals.boxesDueNext14 ?? '—'}
          label="Boxes due · next 14 days"
        />
        <Stat
          icon={<IconLeaf />}
          value={rupees(totals.monthlyValuePaise)}
          label="Monthly value, active"
          tint="sprout"
        />
        <Stat
          icon={<IconBox />}
          value={totals.subscriptions ?? '—'}
          label="Subscriptions, all time"
        />
      </div>

      {/* Breakdowns (active by community / pack, boxes by stage, skips & cancels by reason) */}
      {!dash.loading && !dash.error && (
        <div
          className="glass"
          style={{
            marginBottom: 16,
            padding: 16,
            display: 'grid',
            gap: 16,
            gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
          }}
        >
          <Breakdown title="Active by pack" rows={d.byPack} />
          <Breakdown title="Active by community" rows={d.byCommunity} />
          <Breakdown title="Boxes by stage" rows={d.stageCounts} />
          <Breakdown title="Skips by reason" rows={d.skipReasons} empty="No skips yet" />
          <Breakdown title="Cancels by reason" rows={d.cancelReasons} empty="No cancels yet" />
          <Breakdown
            title={`Story cards · opens by green${
              d.storyCardOpens?.total ? ` (${d.storyCardOpens.total})` : ''
            }`}
            rows={Object.fromEntries(
              (d.storyCardOpens?.byGreen || []).map((g) => [g.name, g.count]),
            )}
            empty="No card opens yet"
          />
        </div>
      )}

      <div
        className="glass"
        style={{
          padding: 12,
          marginBottom: 12,
          display: 'flex',
          gap: 12,
          alignItems: 'center',
          flexWrap: 'wrap',
        }}
      >
        <label className="muted" style={{ fontSize: 13 }}>
          From{' '}
          <input
            type="date"
            value={from}
            max={to}
            onChange={(e) => setFrom(e.target.value)}
            style={inputStyle}
          />
        </label>
        <label className="muted" style={{ fontSize: 13 }}>
          To{' '}
          <input
            type="date"
            value={to}
            min={from}
            onChange={(e) => setTo(e.target.value)}
            style={inputStyle}
          />
        </label>
        <span className="muted" style={{ fontSize: 13 }}>
          {boxes.length} box{boxes.length === 1 ? '' : 'es'}
        </span>
      </div>

      {error ? (
        <ErrorNote error={error} onRetry={reload} />
      ) : loading ? (
        <div className="glass">
          <TableSkeleton rows={8} />
        </div>
      ) : (
        <div className="glass">
          {boxes.length === 0 ? (
            <p className="muted" style={{ padding: 16 }}>
              No boxes in this window. Widen the dates, or wait for the next subscriptions to be
              paid.
            </p>
          ) : (
            <table className="data data--tight">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Box</th>
                  <th>Household</th>
                  <th>Pack</th>
                  <th>Community</th>
                  <th>Stage</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {boxes.map((b) => {
                  const next = NEXT[b.stage];
                  const acting = busy === b.boxId;
                  return (
                    <tr key={b.boxId} style={acting ? { opacity: 0.5 } : undefined}>
                      <td className="num">{b.deliveryDate}</td>
                      <td className="num">#{b.boxNumber}</td>
                      <td className="data__name">
                        {b.customerName || '—'}
                        {b.customerMobile ? (
                          <span className="muted" style={{ display: 'block', fontSize: 12 }}>
                            {b.customerMobile}
                          </span>
                        ) : null}
                      </td>
                      <td>
                        {b.planName} · {SIZE_LABELS[b.sizeKey] || b.sizeKey}
                      </td>
                      <td>{b.communityId || '—'}</td>
                      <td>
                        <StagePill stage={b.stage} label={b.stageLabel} />
                      </td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        {next && (
                          <button
                            className="btn btn--sm"
                            disabled={acting}
                            onClick={() => advance(b)}
                          >
                            {NEXT_LABEL[next]}
                          </button>
                        )}
                        <div style={{ display: 'inline-flex', gap: 8, marginLeft: next ? 10 : 0 }}>
                          {b.stage !== 'Delivered' &&
                            b.stage !== 'Refunded' &&
                            b.stage !== 'Skipped' && (
                              <>
                                <button
                                  className="btn btn--ghost btn--sm"
                                  disabled={acting}
                                  onClick={() => move(b)}
                                >
                                  Move
                                </button>
                                <button
                                  className="btn btn--ghost btn--sm"
                                  disabled={acting}
                                  onClick={() => skip(b)}
                                >
                                  Skip
                                </button>
                                <button
                                  className="btn btn--ghost btn--sm"
                                  disabled={acting}
                                  onClick={() => refund(b)}
                                >
                                  Refund
                                </button>
                              </>
                            )}
                          <button
                            className="btn btn--ghost btn--sm"
                            disabled={acting}
                            onClick={() => replace(b)}
                          >
                            Replace
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}
    </>
  );
}

const inputStyle = {
  marginLeft: 6,
  padding: '4px 8px',
  borderRadius: 8,
  border: '1px solid var(--line, #d4d4d8)',
  background: 'transparent',
  color: 'inherit',
  fontSize: 13,
};

/** A tiny label → count list for the dashboard breakdowns. */
function Breakdown({ title, rows, empty = 'None' }) {
  const entries = Object.entries(rows || {}).sort((a, b) => b[1] - a[1]);
  return (
    <div>
      <h3
        style={{
          margin: '0 0 8px',
          fontSize: 13,
          fontWeight: 700,
          letterSpacing: 0.3,
          textTransform: 'uppercase',
          opacity: 0.6,
        }}
      >
        {title}
      </h3>
      {entries.length === 0 ? (
        <p className="muted" style={{ fontSize: 13, margin: 0 }}>
          {empty}
        </p>
      ) : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 4 }}>
          {entries.map(([k, v]) => (
            <li
              key={k}
              style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, gap: 12 }}
            >
              <span style={{ opacity: 0.85 }}>{SIZE_LABELS[k] || k}</span>
              <span className="num" style={{ fontWeight: 600 }}>
                {v}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
