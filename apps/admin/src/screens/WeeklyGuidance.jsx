/**
 * Build list row 30: "about how much a week" for each household, per product. OFF until Praneeth
 * decides launch or after.
 *
 * The team sets what ONE adult eats of a product in a week, in the product's own unit. The app
 * multiplies it by the household it has on the phone (a child counts as half) and rounds up to a
 * quantity the product is sold in. A product left blank or at 0 shows nothing.
 *
 * API: GET/PUT /admin/business/settings/quantityGuidance { enabled?, weekly? } (the whole list).
 */
import { createPortal } from 'react-dom';
import { useEffect, useMemo, useState } from 'react';
import { toast, useResource } from '../lib/useApi.js';
import { api } from '../lib/api.js';
import { viewOnlyNow } from '../lib/nav-access.js';
import { Drawer as UiDrawer, ErrorNote, TableSkeleton } from '../components/ui.jsx';
import { unitWord } from '../lib/format.js';

const Drawer = (props) => createPortal(<UiDrawer {...props} />, document.body);
const URL = '/admin/business/settings/quantityGuidance';

export function WeeklyGuidanceDrawer({ products, onClose }) {
  const { data, error, reload } = useResource(URL);
  const s = data?.settings;
  const [draft, setDraft] = useState(/** @type {Record<string,string>} */ ({}));
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const ro = viewOnlyNow();

  useEffect(() => {
    if (!s) return;
    setDraft(Object.fromEntries(Object.entries(s.weekly || {}).map(([k, v]) => [k, String(v)])));
  }, [s]);

  const list = useMemo(() => {
    const nq = q.trim().toLowerCase();
    return products.filter((p) => !nq || p.name.toLowerCase().includes(nq));
  }, [products, q]);

  const bad = Object.entries(draft).find(
    ([, v]) => v !== '' && !(Number(v) >= 0 && Number(v) <= 50),
  );

  async function put(body, done) {
    setBusy(true);
    try {
      await api.put(URL, body);
      toast(done);
      reload();
    } catch (e) {
      toast(e.message || 'Could not save', 'err');
    } finally {
      setBusy(false);
    }
  }

  function saveList() {
    if (bad) return toast('Each figure is between 0 and 50.', 'err');
    const weekly = {};
    for (const [k, v] of Object.entries(draft))
      if (v !== '' && Number(v) > 0) weekly[k] = Number(v);
    put({ weekly }, 'Weekly amounts saved');
  }

  return (
    <Drawer
      title="Weekly amounts"
      subtitle="“For your household: about … a week” on each product page"
      onClose={onClose}
      footer={
        <button
          data-write
          className="btn btn--primary"
          disabled={ro || busy || !s || !!bad}
          onClick={saveList}
        >
          Save amounts
        </button>
      }
    >
      {error ? (
        <ErrorNote error={error} onRetry={reload} />
      ) : !s ? (
        <TableSkeleton rows={6} />
      ) : (
        <div className="vstack" style={{ gap: 12 }}>
          <label className="hstack" style={{ gap: 8 }}>
            <input
              data-write
              type="checkbox"
              checked={!!s.enabled}
              disabled={ro || busy}
              onChange={(e) =>
                put(
                  { enabled: e.target.checked },
                  e.target.checked ? 'Shown in the app' : 'Hidden from the app',
                )
              }
            />
            <span>
              Show it in the app (off until Praneeth decides: launch or after). The household size
              stays on the customer’s phone; only these figures are sent.
            </span>
          </label>
          <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
            For each product: what one adult eats in a week, in its own unit. A child counts as
            half. Leave blank to say nothing for that product.
          </p>
          <input
            className="field__input"
            placeholder="Find a product"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <div className="table-wrap">
            <table className="data data--tight">
              <thead>
                <tr>
                  <th>Product</th>
                  <th style={{ width: 150 }}>One adult, per week</th>
                </tr>
              </thead>
              <tbody>
                {list.map((p) => {
                  const v = draft[p.id] ?? '';
                  const wrong = v !== '' && !(Number(v) >= 0 && Number(v) <= 50);
                  return (
                    <tr key={p.id}>
                      <td>{p.name}</td>
                      <td>
                        <div className="hstack" style={{ gap: 6 }}>
                          <input
                            data-write
                            className="field__input"
                            inputMode="decimal"
                            aria-label={`${p.name}, one adult per week`}
                            value={v}
                            disabled={ro}
                            onChange={(e) => setDraft((d) => ({ ...d, [p.id]: e.target.value }))}
                            style={{
                              width: 80,
                              borderColor: wrong ? 'var(--tomato)' : undefined,
                            }}
                          />
                          <span className="muted" style={{ fontSize: 12 }}>
                            {unitWord(p.unit)}
                          </span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Drawer>
  );
}
