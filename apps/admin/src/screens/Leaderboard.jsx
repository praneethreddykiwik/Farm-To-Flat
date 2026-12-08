/**
 * Community leaderboard (WP-17; Leaderboard Strategy v4; Build List 29a–29i).
 *
 *   Communities   households counted against the threshold, open or not, and the override
 *                 (automatic / force on / force off) for each community.
 *   Boards        this month's and all-time boards for one community, with who is who (names, flats
 *                 and numbers are masked for View only by the server).
 *   Month end     on the 1st the winners are listed here AWAITING APPROVAL; nothing is shown to
 *                 customers until approved. Then each gift is marked delivered.
 *   Exclusions    staff and promoter households (found automatically) and anyone excluded by hand
 *                 (the agency signs in with Google, so its people are added here by phone number).
 *   Settings      the threshold and what it counts, the switches, the gift for each place.
 *
 * API: /admin/leaderboard*, /admin/business/settings/leaderboard. Every change is audit-logged.
 */
import { useEffect, useMemo, useState } from 'react';
import { confirmAsk, toast, useResource } from '../lib/useApi.js';
import { api } from '../lib/api.js';
import { viewOnlyNow } from '../lib/nav-access.js';
import { ErrorNote, TableSkeleton } from '../components/ui.jsx';
import { Bar, Tabs } from '../components/business.jsx';
import { IconTrash } from '../components/icons.jsx';
import { dateTime, digits, isMobile } from '../lib/format.js';

const BOARD_LABEL = { invites: 'Top inviters', orders: 'Most orders' };
const BASIS_LABEL = {
  REGISTERED: 'households registered (a saved address)',
  ORDERING: 'households ordering (a delivered order in the last 30 days)',
};
const REASON_LABEL = { STAFF: 'Staff', PROMOTER: 'Promoter', MANUAL: 'Added by hand' };

function Card({ title, hint = null, action = null, children }) {
  return (
    <div className="glass card reveal" style={{ marginBottom: 16 }}>
      <div
        className="card__head"
        style={{ justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}
      >
        <h2 className="card__title" style={{ fontSize: 15 }}>
          {title}
        </h2>
        {action}
      </div>
      {children}
      {hint && <p className="field__hint">{hint}</p>}
    </div>
  );
}

const Empty = ({ children }) => (
  <div className="empty" style={{ padding: '20px 12px' }}>
    {children}
  </div>
);

const Badge = ({ on, yes, no }) => (
  <span className={`badge ${on ? 'badge--located' : 'badge--unlocated'}`}>{on ? yes : no}</span>
);

/**
 * Runs one request at a time per card, toasting the server's own words on failure.
 * @returns {[boolean, (fn: () => Promise<any>, ok?: string) => Promise<any>]}
 */
function useBusy() {
  const [busy, setBusy] = useState(false);
  const run = async (fn, ok) => {
    if (busy) return null;
    setBusy(true);
    try {
      const r = await fn();
      if (ok) toast(ok);
      return r;
    } catch (e) {
      toast(e?.message || 'Something went wrong.', 'err');
      return null;
    } finally {
      setBusy(false);
    }
  };
  return [busy, run];
}

const monthLabel = (m) => {
  if (!/^\d{4}-\d{2}$/.test(String(m || ''))) return m || '—';
  const [y, mo] = m.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1, 1)).toLocaleString('en-IN', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
};

export function Leaderboard() {
  const main = useResource('/admin/leaderboard');
  const [community, setCommunity] = useState('');
  const list = main.data?.communities;
  useEffect(() => {
    if (community || !list?.length) return;
    const first = list.find((c) => c.unlocked) || list[0];
    setCommunity(first.id);
  }, [list, community]);

  return (
    <>
      <header className="topbar">
        <div>
          <h1 className="page-title">Leaderboard</h1>
          <p className="page-sub">
            Each community’s board of most orders and top inviters: when it opens, who is on it, and
            the month’s winners for approval.
          </p>
        </div>
      </header>
      {main.error ? (
        <ErrorNote error={main.error} onRetry={main.reload} />
      ) : !main.data ? (
        <TableSkeleton rows={5} />
      ) : (
        <>
          <Communities data={main.data} onSaved={main.reload} />
          <Boards communities={list || []} community={community} setCommunity={setCommunity} />
          <MonthEnd communities={list || []} />
          {!viewOnlyNow() && <Exclusions onSaved={main.reload} />}
          <Settings s={main.data.settings} onSaved={main.reload} />
        </>
      )}
    </>
  );
}

// ── communities: threshold, unlocked, override ──────────────────────────────

function Communities({ data, onSaved }) {
  const [busy, run] = useBusy();
  const s = data.settings || {};
  const setOverride = (c, override) =>
    run(
      () =>
        api
          .put(`/admin/leaderboard/communities/${encodeURIComponent(c.id)}/override`, { override })
          .then(onSaved),
      'Saved',
    );
  const rows = data.communities || [];
  return (
    <Card
      title="Communities"
      hint={`A board opens by itself when a community reaches ${s.unlockAt ?? 30} ${BASIS_LABEL[s.unlockBasis] || BASIS_LABEL.REGISTERED}, and stays open. Staff and promoter households are not counted. “Force on” opens it now; “Force off” closes it whatever the count.${s.enabled === false ? ' The leaderboard is switched OFF in Settings below, so no community shows it.' : ''}`}
    >
      {rows.length === 0 ? (
        <Empty>No communities yet.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Community</th>
                <th style={{ textAlign: 'right' }}>Registered</th>
                <th style={{ textAlign: 'right' }}>Ordering (30 days)</th>
                <th style={{ minWidth: 180 }}>Toward opening</th>
                <th>Board</th>
                <th>Override</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id}>
                  <td>
                    <strong>{c.name}</strong>
                    {!c.isActive && <div className="muted">Not delivering</div>}
                  </td>
                  <td className="num">{c.registered}</td>
                  <td className="num">{c.ordering30}</td>
                  <td>
                    <Bar pct={(c.counted / Math.max(1, c.unlockAt)) * 100} />
                    <div className="muted" style={{ marginTop: 4 }}>
                      {c.counted} of {c.unlockAt}
                      {c.remaining > 0 ? ` · ${c.remaining} more` : ' · reached'}
                    </div>
                  </td>
                  <td>
                    <Badge on={c.unlocked} yes="Open" no="Locked" />
                    {c.unlockedAt && (
                      <div className="muted" style={{ marginTop: 4 }}>
                        since {dateTime(c.unlockedAt)}
                      </div>
                    )}
                  </td>
                  <td>
                    <select
                      className="field__input"
                      value={c.override}
                      disabled={viewOnlyNow() || busy}
                      onChange={(e) => setOverride(c, e.target.value)}
                      aria-label={`Override for ${c.name}`}
                    >
                      <option value="AUTO">Automatic</option>
                      <option value="ON">Force on</option>
                      <option value="OFF">Force off</option>
                    </select>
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

// ── the boards ──────────────────────────────────────────────────────────────

function Boards({ communities, community, setCommunity }) {
  const [period, setPeriod] = useState('month');
  const path = community
    ? `/admin/leaderboard/boards?communityId=${encodeURIComponent(community)}&period=${period}`
    : null;
  const { data, error, reload } = useResource(path);
  const current = communities.find((c) => c.id === community);
  return (
    <Card
      title="Boards"
      hint="Delivered orders only, one each whatever the size. An invitation counts when a different flat gets its first order delivered. Ties go to the longer run of weeks with an order, then the earlier first order. Customers see only the display name a household chose, or “a neighbour in Tower C” — never a flat or a phone number."
      action={
        <div className="hstack" style={{ gap: 8, flexWrap: 'wrap' }}>
          <select
            className="field__input"
            value={community}
            onChange={(e) => setCommunity(e.target.value)}
            aria-label="Community"
          >
            {communities.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.unlocked ? '' : ' (locked)'}
              </option>
            ))}
          </select>
          <Tabs
            tabs={[
              { key: 'month', label: 'This month' },
              { key: 'all', label: 'All time' },
            ]}
            value={period}
            onChange={setPeriod}
          />
        </div>
      }
    >
      {current && !current.unlocked && (
        <p className="muted" style={{ margin: '0 0 10px' }}>
          This community’s board is still locked: customers see “coming soon”. The counts below are
          what it would show.
        </p>
      )}
      {error ? (
        <ErrorNote error={error} onRetry={reload} />
      ) : !data ? (
        <TableSkeleton rows={4} />
      ) : (
        <div className="grid-2 grid-2--even">
          {['orders', 'invites'].map((b) => (
            <BoardTable key={b} title={BOARD_LABEL[b]} rows={data.boards?.[b] || []} board={b} />
          ))}
        </div>
      )}
    </Card>
  );
}

function BoardTable({ title, rows, board }) {
  return (
    <div>
      <h3 className="card__title" style={{ fontSize: 14, margin: '4px 0 8px' }}>
        {title}
      </h3>
      {rows.length === 0 ? (
        <Empty>
          {board === 'orders' ? 'No delivered orders yet.' : 'No invitations counted yet.'}
        </Empty>
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>#</th>
                <th>Household</th>
                <th>Shown as</th>
                <th style={{ textAlign: 'right' }}>{board === 'orders' ? 'Orders' : 'Invited'}</th>
                <th style={{ textAlign: 'right' }}>Weeks in a row</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.householdId}>
                  <td className="num">{r.rank}</td>
                  <td>
                    <strong>{r.customerName || 'No name'}</strong>
                    <div className="muted">
                      {[r.block, r.flat].filter(Boolean).join(' · ') || '—'}
                    </div>
                  </td>
                  <td>{r.shown ? r.displayName : <span className="muted">Hidden</span>}</td>
                  <td className="num">{r.score}</td>
                  <td className="num">{r.weekRun}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ── month end ───────────────────────────────────────────────────────────────

function MonthEnd({ communities }) {
  const { data, error, reload } = useResource('/admin/leaderboard/months');
  const [busy, run] = useBusy();
  const months = data?.months || [];
  const compute = () =>
    run(
      () => api.post('/admin/leaderboard/months/compute', {}).then(reload),
      `Winners for ${monthLabel(data?.lastMonth)} worked out`,
    );
  const approve = async (m) => {
    const ok = await confirmAsk(
      `Approve the ${monthLabel(m.month)} winners for ${m.communityName}? Customers will see them on the board, and the gifts can then be marked delivered.`,
    );
    if (!ok) return;
    run(
      () => api.post(`/admin/leaderboard/months/${encodeURIComponent(m.id)}/approve`).then(reload),
      'Approved',
    );
  };
  const delivered = (m, body) =>
    run(
      () =>
        api.post(`/admin/leaderboard/months/${encodeURIComponent(m.id)}/gift`, body).then(reload),
      'Marked delivered',
    );
  const name = (c) => communities.find((x) => x.id === c)?.name;
  return (
    <Card
      title="Month end: winners"
      hint="On the 1st (India time) last month’s top three on each board are listed here for every open community, waiting for approval. One prize per household: a household on both boards keeps the higher place and the other passes down. Gifts only — no cash, wallet credit or discount. Nothing is shown to customers until approved."
      action={
        <button data-write className="btn" onClick={compute} disabled={busy}>
          {busy ? 'Working…' : `Work out ${monthLabel(data?.lastMonth)} now`}
        </button>
      }
    >
      {error ? (
        <ErrorNote error={error} onRetry={reload} />
      ) : !data ? (
        <TableSkeleton rows={3} />
      ) : months.length === 0 ? (
        <Empty>No month has ended with a board open yet.</Empty>
      ) : (
        <div className="vstack" style={{ gap: 18 }}>
          {months.map((m) => (
            <div key={m.id}>
              <div className="hstack" style={{ gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
                <strong>
                  {monthLabel(m.month)} ·{' '}
                  {m.communityName || name(m.communityId) || 'Community removed'}
                </strong>
                <Badge on={m.status === 'APPROVED'} yes="Approved" no="Awaiting approval" />
                {m.status !== 'APPROVED' && (
                  <button
                    data-write
                    className="btn btn--primary btn--sm"
                    disabled={busy}
                    onClick={() => approve(m)}
                  >
                    Approve
                  </button>
                )}
                <span className="muted">
                  {m.approvedAt
                    ? `Approved ${dateTime(m.approvedAt)}`
                    : `Worked out ${dateTime(m.computedAt)}`}
                </span>
              </div>
              {m.winners.length === 0 ? (
                <Empty>Nobody scored this month.</Empty>
              ) : (
                <div className="table-wrap">
                  <table className="data">
                    <thead>
                      <tr>
                        <th>Board</th>
                        <th>Place</th>
                        <th>Household</th>
                        <th>Mobile</th>
                        <th style={{ textAlign: 'right' }}>Score</th>
                        <th>Gift</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {m.winners.map((w) => (
                        <tr key={`${w.board}${w.place}`}>
                          <td>{BOARD_LABEL[w.board]}</td>
                          <td className="num">{w.place}</td>
                          <td>
                            <strong>{w.customerName || 'No name'}</strong>
                            <div className="muted">
                              {[w.block, w.flat].filter(Boolean).join(' · ')}
                              {w.shown ? ` · shown as ${w.displayName}` : ' · hidden'}
                            </div>
                          </td>
                          <td>{w.mobile || '—'}</td>
                          <td className="num">{w.score}</td>
                          <td>
                            {w.giftItem || <span className="muted">Not set (Settings)</span>}
                            {w.giftStatus === 'DELIVERED' && (
                              <div className="muted">Delivered {dateTime(w.giftDeliveredAt)}</div>
                            )}
                          </td>
                          <td className="row-actions-cell">
                            {m.status === 'APPROVED' && w.giftStatus !== 'DELIVERED' && (
                              <button
                                data-write
                                className="btn btn--ghost btn--sm"
                                disabled={busy}
                                onClick={() => delivered(m, { board: w.board, place: w.place })}
                              >
                                Gift delivered
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {m.everyone?.length > 0 && (
                <div style={{ marginTop: 10 }}>
                  <div className="muted" style={{ marginBottom: 6 }}>
                    Ordered in all four weeks ({m.everyone.length}) — free greens in the next bag
                  </div>
                  <div className="table-wrap">
                    <table className="data">
                      <tbody>
                        {m.everyone.map((e) => (
                          <tr key={e.householdId}>
                            <td>
                              <strong>{e.customerName || 'No name'}</strong>
                              <div className="muted">
                                {[e.block, e.flat].filter(Boolean).join(' · ')}
                              </div>
                            </td>
                            <td>{e.mobile || '—'}</td>
                            <td className="row-actions-cell">
                              {e.giftStatus === 'DELIVERED' ? (
                                <span className="muted">Delivered</span>
                              ) : m.status === 'APPROVED' ? (
                                <button
                                  data-write
                                  className="btn btn--ghost btn--sm"
                                  disabled={busy}
                                  onClick={() => delivered(m, { householdId: e.householdId })}
                                >
                                  Greens delivered
                                </button>
                              ) : null}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

// ── exclusions (not for View only: a list of staff households) ──────────────

function Exclusions({ onSaved }) {
  const { data, error, reload } = useResource('/admin/leaderboard/exclusions');
  const [mobile, setMobile] = useState('');
  const [reason, setReason] = useState('');
  const [busy, run] = useBusy();
  const add = () => {
    if (!isMobile(mobile)) return toast('Enter the 10-digit mobile number of the customer.', 'err');
    return run(
      () =>
        api
          .post('/admin/leaderboard/exclusions', { mobile, reason: reason.trim() || undefined })
          .then(() => {
            setMobile('');
            setReason('');
            reload();
            onSaved();
          }),
      'Household excluded',
    );
  };
  const remove = async (row) => {
    if (!(await confirmAsk(`Put ${row.customerName || 'this household'} back on the board?`)))
      return;
    run(
      () =>
        api.del(`/admin/leaderboard/exclusions/${encodeURIComponent(row.customerId)}`).then(() => {
          reload();
          onSaved();
        }),
      'Removed',
    );
  };
  return (
    <Card
      title="Exclusions"
      hint="Staff (numbers on Access & roles) and promoters (numbers on the Referral program page) are left off automatically, with everyone in their flat. The agency signs in with Google, so add its people here by the number they shop with."
    >
      <div className="hstack" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <input
          className="field__input"
          placeholder="Mobile number"
          inputMode="numeric"
          value={mobile}
          onChange={(e) => setMobile(digits(e.target.value))}
          style={{ maxWidth: 180 }}
        />
        <input
          className="field__input"
          placeholder="Reason (optional)"
          maxLength={80}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          style={{ maxWidth: 260 }}
        />
        <button data-write className="btn btn--primary" onClick={add} disabled={busy || !mobile}>
          Exclude
        </button>
      </div>
      {error ? (
        <ErrorNote error={error} onRetry={reload} />
      ) : !data ? (
        <TableSkeleton rows={3} />
      ) : (
        <>
          {data.manual.length > 0 && (
            <div className="table-wrap" style={{ marginBottom: 12 }}>
              <table className="data">
                <thead>
                  <tr>
                    <th>Added by hand</th>
                    <th>Mobile</th>
                    <th>Reason</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {data.manual.map((m) => (
                    <tr key={m.customerId}>
                      <td>{m.customerName || 'No name'}</td>
                      <td>{m.mobile || '—'}</td>
                      <td>{m.note || <span className="muted">—</span>}</td>
                      <td className="row-actions-cell">
                        <button
                          data-write
                          className="btn btn--ghost btn--icon"
                          style={{ color: 'var(--tomato)' }}
                          onClick={() => remove(m)}
                          aria-label={`Put ${m.customerName || 'household'} back`}
                        >
                          <IconTrash size={15} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {data.households.length === 0 ? (
            <Empty>No household is excluded.</Empty>
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>Household left off</th>
                    <th>Mobile</th>
                    <th>Why</th>
                  </tr>
                </thead>
                <tbody>
                  {data.households.map((h) => (
                    <tr key={h.householdId}>
                      <td>
                        <strong>{h.customerName || 'No name'}</strong>
                        <div className="muted">{[h.block, h.flat].filter(Boolean).join(' · ')}</div>
                      </td>
                      <td>{h.mobile || '—'}</td>
                      <td>{REASON_LABEL[h.reason] || h.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

// ── settings ────────────────────────────────────────────────────────────────

const GIFTS = [
  ['giftFirst', '1st place gift'],
  ['giftSecond', '2nd place gift'],
  ['giftThird', '3rd place gift'],
];

function Settings({ s, onSaved }) {
  const initial = useMemo(
    () => ({
      unlockAt: String(s.unlockAt ?? 30),
      topN: String(s.topN ?? 10),
      giftFirst: s.giftFirst || '',
      giftSecond: s.giftSecond || '',
      giftThird: s.giftThird || '',
    }),
    [s],
  );
  const [f, setF] = useState(initial);
  useEffect(() => setF(initial), [initial]);
  const [busy, run] = useBusy();
  const ro = viewOnlyNow();
  const put = (body) =>
    run(() => api.put('/admin/business/settings/leaderboard', body).then(onSaved), 'Saved');
  const same = JSON.stringify(f) === JSON.stringify(initial);
  const save = () => {
    const unlockAt = Number(f.unlockAt);
    const topN = Number(f.topN);
    if (!Number.isInteger(unlockAt) || unlockAt < 1 || unlockAt > 10000)
      return toast('Households to open a board: a whole number from 1 to 10,000.', 'err');
    if (!Number.isInteger(topN) || topN < 3 || topN > 50)
      return toast('Rows on each board: a whole number from 3 to 50.', 'err');
    return put({
      unlockAt,
      topN,
      giftFirst: f.giftFirst.trim(),
      giftSecond: f.giftSecond.trim(),
      giftThird: f.giftThird.trim(),
    });
  };
  const toggle = (key, label) => (
    <label className="hstack" style={{ gap: 8 }}>
      <input
        type="checkbox"
        checked={s[key] !== false}
        disabled={ro || busy}
        onChange={(e) => put({ [key]: e.target.checked })}
      />
      <span>{label}</span>
    </label>
  );
  return (
    <Card
      title="Settings"
      hint="Every change is saved for all communities at once and logged. Gifts are for Fooducia to choose (a T-shirt and other goodies)."
    >
      <div className="vstack" style={{ gap: 12 }}>
        {toggle('enabled', 'Leaderboard switched on (off hides it in the app everywhere)')}
        <div className="grid-2 grid-2--even">
          <label className="field">
            <span className="field__label">Households needed to open a community’s board</span>
            <input
              className="field__input"
              type="number"
              min="1"
              max="10000"
              disabled={ro}
              value={f.unlockAt}
              onChange={(e) => setF({ ...f, unlockAt: e.target.value })}
            />
          </label>
          <label className="field">
            <span className="field__label">What is counted</span>
            <select
              className="field__input"
              disabled={ro || busy}
              value={s.unlockBasis || 'REGISTERED'}
              onChange={(e) => put({ unlockBasis: e.target.value })}
            >
              <option value="REGISTERED">Registered households (a saved address)</option>
              <option value="ORDERING">Ordering households (delivered order, last 30 days)</option>
            </select>
          </label>
          <label className="field">
            <span className="field__label">Rows on each board</span>
            <input
              className="field__input"
              type="number"
              min="3"
              max="50"
              disabled={ro}
              value={f.topN}
              onChange={(e) => setF({ ...f, topN: e.target.value })}
            />
          </label>
          <label className="field">
            <span className="field__label">Households that have not chosen a name</span>
            <select
              className="field__input"
              disabled={ro || busy}
              value={s.hiddenRows || 'ANONYMOUS'}
              onChange={(e) => put({ hiddenRows: e.target.value })}
            >
              <option value="ANONYMOUS">Show as “a neighbour in Tower C”</option>
              <option value="OMIT">Leave them out of the list</option>
            </select>
          </label>
          {GIFTS.map(([key, label]) => (
            <label className="field" key={key}>
              <span className="field__label">{label}</span>
              <input
                className="field__input"
                maxLength={60}
                disabled={ro}
                placeholder="e.g. Fooducia T-shirt"
                value={f[key]}
                onChange={(e) => setF({ ...f, [key]: e.target.value })}
              />
            </label>
          ))}
        </div>
        <div>
          <button data-write className="btn btn--primary" onClick={save} disabled={busy || same}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
        {toggle(
          'towerBoard',
          'Tower picture inside each community (share of each tower’s homes that ordered)',
        )}
        {toggle('compareBoard', 'Communities compared (share of homes ordering, numbers only)')}
        <label className="hstack" style={{ gap: 8 }}>
          <input
            type="checkbox"
            checked={!!s.rewardEveryone}
            disabled={ro || busy}
            onChange={(e) => put({ rewardEveryone: e.target.checked })}
          />
          <span>
            Reward for everyone: list households that ordered in all four weeks for free greens in
            the next bag (a proposal awaiting approval — off until decided)
          </span>
        </label>
      </div>
    </Card>
  );
}
