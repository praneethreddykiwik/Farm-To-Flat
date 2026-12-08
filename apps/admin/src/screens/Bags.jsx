/**
 * Bags — reusable bags still with households (Rapture7 App Build List row 4).
 *
 * Every order goes out in a branded reusable bag. The driver records how many were handed over and
 * how many came back at the door (staff app, or the order drawer here); a household's count is
 * everything handed over minus everything given back, plus any correction made on this page.
 * Corrections are for admins only and go in the audit log with the note given. The View only role
 * reads the page with names hidden.
 *
 * API: GET /admin/bags, POST /admin/bags/:key/correct, /admin/business/settings/bags.
 */
import { useState } from 'react';
import { toast, usePager, useResource } from '../lib/useApi.js';
import { api } from '../lib/api.js';
import { viewOnlyNow } from '../lib/nav-access.js';
import { getCredential, getOperator } from '../lib/auth.js';
import { ErrorNote, Pager, TableSkeleton } from '../components/ui.jsx';
import { shortDate } from '../lib/format.js';
import { BagSettingsCard } from '../components/DeliverySettings.jsx';

export function Bags() {
  const { data, loading, error, reload } = useResource('/admin/bags');
  const [community, setCommunity] = useState('ALL');
  const [editing, setEditing] = useState(/** @type {any} */ (null));
  const [busy, setBusy] = useState(false);
  const all = data?.households || [];
  const rows = community === 'ALL' ? all : all.filter((h) => h.communityName === community);
  const pager = usePager(rows, 25, community);
  const role = getOperator()?.role;
  const adminUp =
    !viewOnlyNow() &&
    (role === 'ADMIN' || role === 'SUPER_ADMIN' || getCredential()?.kind === 'token');
  const t = data?.totals;

  async function correct() {
    const count = Number(editing.count);
    if (editing.count === '' || !Number.isInteger(count) || count < 0 || count > 20)
      return toast('The count must be a whole number from 0 to 20.', 'err');
    if (String(editing.note || '').trim().length < 3)
      return toast('Say why the count is being changed.', 'err');
    setBusy(true);
    try {
      const r = await api.post(`/admin/bags/${encodeURIComponent(editing.customerKey)}/correct`, {
        count,
        note: editing.note.trim(),
      });
      toast(r.unchanged ? 'That is already the count' : `Count set to ${r.to}`);
      setEditing(null);
      reload();
    } catch (e) {
      toast(e.message || 'Could not change the count', 'err');
    } finally {
      setBusy(false);
    }
    return null;
  }

  return (
    <>
      <header className="topbar">
        <div>
          <h1 className="page-title">Bags</h1>
          <p className="page-sub">
            Reusable bags still with households: handed over at the door and not yet given back.
          </p>
        </div>
      </header>

      {t && (
        <div className="glass card reveal" style={{ marginBottom: 16 }}>
          <div className="hstack" style={{ gap: 28, flexWrap: 'wrap' }}>
            <div>
              <div className="muted">Bags with households</div>
              <strong style={{ fontSize: 22 }}>{t.held}</strong>
            </div>
            <div>
              <div className="muted">Households holding bags</div>
              <strong style={{ fontSize: 22 }}>{t.households}</strong>
            </div>
            <div>
              <div className="muted">Handed over, all time</div>
              <strong>{t.out}</strong>
            </div>
            <div>
              <div className="muted">Given back, all time</div>
              <strong>{t.returned}</strong>
            </div>
          </div>
          {data.settings && !data.settings.enabled && (
            <p className="field__hint" style={{ marginTop: 12, color: 'var(--tomato)' }}>
              Bag counting is switched off, so drivers are not asked and customers are not told.
            </p>
          )}
        </div>
      )}

      <div className="grid-2 grid-2--even" style={{ marginBottom: 16 }}>
        <div className="glass card reveal">
          <div className="card__head">
            <h2 className="card__title" style={{ fontSize: 15 }}>
              By community
            </h2>
          </div>
          {!data ? (
            <TableSkeleton rows={3} />
          ) : data.byCommunity.length === 0 ? (
            <div className="empty" style={{ padding: '20px 12px' }}>
              No bags recorded yet.
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data data--tight">
                <thead>
                  <tr>
                    <th>Community</th>
                    <th style={{ textAlign: 'right' }}>Households</th>
                    <th style={{ textAlign: 'right' }}>Bags with them</th>
                    <th style={{ textAlign: 'right' }}>Out</th>
                    <th style={{ textAlign: 'right' }}>Back</th>
                  </tr>
                </thead>
                <tbody>
                  {data.byCommunity.map((c) => (
                    <tr key={c.communityName}>
                      <td className="data__name">{c.communityName}</td>
                      <td className="num" style={{ textAlign: 'right' }}>
                        {c.households}
                      </td>
                      <td className="num" style={{ textAlign: 'right', fontWeight: 600 }}>
                        {c.held}
                      </td>
                      <td className="num" style={{ textAlign: 'right' }}>
                        {c.out}
                      </td>
                      <td className="num" style={{ textAlign: 'right' }}>
                        {c.returned}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <BagSettingsCard />
      </div>

      {data && data.byCommunity.length > 1 && (
        <div className="hstack" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          {['ALL', ...data.byCommunity.map((c) => c.communityName)].map((k) => (
            <button
              key={k}
              type="button"
              className={`btn btn--sm ${community === k ? 'btn--primary' : 'btn--ghost'}`}
              aria-pressed={community === k}
              onClick={() => setCommunity(k)}
            >
              {k === 'ALL' ? 'All communities' : k}
            </button>
          ))}
        </div>
      )}

      {error ? (
        <ErrorNote error={error} onRetry={reload} />
      ) : loading && !data ? (
        <div className="glass card">
          <TableSkeleton rows={6} />
        </div>
      ) : rows.length === 0 ? (
        <div className="glass card empty">No household has bags with them.</div>
      ) : (
        <div className="glass card reveal" style={{ padding: 0 }}>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Household</th>
                  <th>Community · tower</th>
                  <th style={{ textAlign: 'right' }}>Bags with them</th>
                  <th style={{ textAlign: 'right' }}>Out / back</th>
                  <th>Last delivery</th>
                  {adminUp && <th />}
                </tr>
              </thead>
              <tbody>
                {pager.slice.map((h) => (
                  <tr key={h.customerKey}>
                    <td className="data__name">{h.customerName || 'Guest household'}</td>
                    <td>{[h.communityName, h.tower].filter(Boolean).join(' · ') || '—'}</td>
                    <td
                      className="num"
                      style={{
                        textAlign: 'right',
                        fontWeight: 700,
                        color: h.held < 0 ? 'var(--tomato)' : undefined,
                      }}
                      title={
                        h.held < 0
                          ? 'More came back than were recorded going out — correct the count.'
                          : undefined
                      }
                    >
                      {h.held}
                    </td>
                    <td className="num" style={{ textAlign: 'right' }}>
                      {h.out} / {h.returned}
                      {h.adjusted ? (
                        <span className="muted" style={{ fontSize: 12 }}>
                          {' '}
                          ({h.adjusted > 0 ? '+' : ''}
                          {h.adjusted} corrected)
                        </span>
                      ) : null}
                    </td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {h.lastDeliveryDate ? shortDate(h.lastDeliveryDate) : '—'}
                      {h.lastOrderNumber ? (
                        <div className="muted mono" style={{ fontSize: 12 }}>
                          {h.lastOrderNumber}
                        </div>
                      ) : null}
                    </td>
                    {adminUp && (
                      <td style={{ textAlign: 'right' }}>
                        {editing?.customerKey === h.customerKey ? (
                          <div className="vstack" style={{ gap: 6, alignItems: 'flex-end' }}>
                            <input
                              className="field__input"
                              type="number"
                              min="0"
                              max="20"
                              style={{ width: 90 }}
                              aria-label="Bags they really have"
                              value={editing.count}
                              onChange={(e) => setEditing({ ...editing, count: e.target.value })}
                            />
                            <input
                              className="field__input"
                              style={{ width: 220 }}
                              maxLength={200}
                              placeholder="Why (goes in the audit log)"
                              aria-label="Why the count is changed"
                              value={editing.note}
                              onChange={(e) => setEditing({ ...editing, note: e.target.value })}
                            />
                            <div className="hstack" style={{ gap: 6 }}>
                              <button
                                className="btn btn--ghost btn--sm"
                                onClick={() => setEditing(null)}
                              >
                                Cancel
                              </button>
                              <button
                                data-write
                                className="btn btn--primary btn--sm"
                                disabled={busy}
                                onClick={correct}
                              >
                                Save
                              </button>
                            </div>
                          </div>
                        ) : (
                          <button
                            data-write
                            className="btn btn--ghost btn--sm"
                            onClick={() =>
                              setEditing({
                                customerKey: h.customerKey,
                                count: String(Math.max(0, h.held)),
                                note: '',
                              })
                            }
                          >
                            Correct
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager {...pager} onPage={pager.setPage} />
        </div>
      )}
    </>
  );
}
