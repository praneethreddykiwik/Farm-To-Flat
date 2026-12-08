/**
 * The two settings documents of Build List rows 4 and 5, editable here (owner: "flexible and
 * controllable from the admin page"):
 *   bags           reusable bags on/off, and the number the steppers start at
 *   refundReasons  the reasons asked for whenever money or a replacement goes back
 * API: GET/PUT /admin/business/settings/:name — admins only for writes, audit-logged on the server.
 * The View only role sees them read-only.
 */
import { useState } from 'react';
import { toast, useResource } from '../lib/useApi.js';
import { api } from '../lib/api.js';
import { viewOnlyNow } from '../lib/nav-access.js';
import { ErrorNote, TableSkeleton } from './ui.jsx';
import { IconPlus, IconTrash } from './icons.jsx';
import { loadDeliveryOptions } from './RefundReason.jsx';

async function save(name, body, done) {
  try {
    const r = await api.put(`/admin/business/settings/${name}`, body);
    toast(r?.unchanged ? 'Nothing was changed' : 'Saved');
    loadDeliveryOptions(true).catch(() => {});
    done?.();
    return true;
  } catch (e) {
    toast(e.message || 'Could not save.', 'err');
    return false;
  }
}

export function BagSettingsCard() {
  const { data, error, reload } = useResource('/admin/business/settings/bags');
  const [n, setN] = useState(/** @type {string|null} */ (null));
  const [busy, setBusy] = useState(false);
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!data) return <TableSkeleton rows={2} />;
  const s = data.settings;
  const shown = n ?? String(s.defaultPerOrder);
  const run = async (body) => {
    setBusy(true);
    await save('bags', body, () => {
      setN(null);
      reload();
    });
    setBusy(false);
  };
  const saveDefault = () => {
    const v = Number(shown);
    if (shown === '' || !Number.isInteger(v) || v < 0 || v > 20)
      return toast('Bags per order must be a whole number from 0 to 20.', 'err');
    return run({ defaultPerOrder: v });
  };
  return (
    <div className="glass card reveal">
      <div className="card__head">
        <h2 className="card__title" style={{ fontSize: 15 }}>
          Bag settings
        </h2>
      </div>
      <div className="vstack" style={{ gap: 12 }}>
        <label className="hstack" style={{ gap: 8 }}>
          <input
            type="checkbox"
            checked={!!s.enabled}
            disabled={viewOnlyNow() || busy}
            onChange={(e) => run({ enabled: e.target.checked })}
          />
          <span>Count reusable bags (packing, the door, and “Bags with you” in the app)</span>
        </label>
        <label className="field" style={{ marginBottom: 0 }}>
          <span className="field__label">Bags per order, when the packer has not said</span>
          <div className="hstack" style={{ gap: 8 }}>
            <input
              type="number"
              min="0"
              max="20"
              className="field__input"
              style={{ width: 100 }}
              value={shown}
              disabled={viewOnlyNow()}
              onChange={(e) => setN(e.target.value)}
            />
            <button
              data-write
              className="btn"
              disabled={busy || Number(shown) === Number(s.defaultPerOrder)}
              onClick={saveDefault}
            >
              Save
            </button>
          </div>
          <span className="field__hint">A whole number from 0 to 20.</span>
        </label>
      </div>
    </div>
  );
}

export function RefundReasonsCard() {
  const { data, error, reload } = useResource('/admin/business/settings/refundReasons');
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!data) return <TableSkeleton rows={4} />;
  return (
    <ReasonsEditor key={JSON.stringify(data.settings.options)} s={data.settings} onSaved={reload} />
  );
}

function ReasonsEditor({ s, onSaved }) {
  const [opts, setOpts] = useState(() =>
    s.options.map((o) => ({
      key: o.key,
      label: o.label,
      enabled: o.enabled !== false,
      noteRequired: !!o.noteRequired,
      saved: true,
      rid: o.key,
    })),
  );
  const [busy, setBusy] = useState(false);
  const update = (i, patch) => setOpts((l) => l.map((o, j) => (j === i ? { ...o, ...patch } : o)));
  const options = opts.map(({ key, label, enabled, noteRequired }) => ({
    key,
    label: label.trim(),
    enabled,
    noteRequired,
  }));
  const same =
    JSON.stringify(options) ===
    JSON.stringify(
      s.options.map((o) => ({
        key: o.key,
        label: o.label,
        enabled: o.enabled !== false,
        noteRequired: !!o.noteRequired,
      })),
    );
  const problem = () => {
    const bad = options.find((o) => !/^[A-Z][A-Z0-9_]{1,23}$/.test(o.key));
    if (bad)
      return `Reason key “${bad.key || '(empty)'}” will not do: 2 to 24 capital letters, digits or _, starting with a letter.`;
    const twice = options.find((o, i) => options.findIndex((x) => x.key === o.key) !== i);
    if (twice) return `Two reasons share the key ${twice.key}.`;
    const badLabel = options.find((o) => o.label.length < 2 || o.label.length > 60);
    if (badLabel) return `The reason ${badLabel.key} needs wording of 2 to 60 characters.`;
    if (!options.some((o) => o.enabled)) return 'Keep at least one reason switched on.';
    return null;
  };
  const submit = async () => {
    const why = problem();
    if (why) return toast(why, 'err');
    setBusy(true);
    await save('refundReasons', { options }, onSaved);
    setBusy(false);
    return null;
  };
  return (
    <div className="glass card reveal">
      <div className="card__head">
        <h2 className="card__title" style={{ fontSize: 15 }}>
          Refund and replacement reasons
        </h2>
      </div>
      <div className="vstack" style={{ gap: 8 }}>
        {opts.map((o, i) => (
          <div key={o.rid} className="hstack" style={{ gap: 6, flexWrap: 'wrap' }}>
            <input
              className="field__input mono"
              style={{ width: 200 }}
              value={o.key}
              disabled={viewOnlyNow() || o.saved}
              aria-label="Reason key"
              onChange={(e) =>
                update(i, {
                  key: e.target.value
                    .toUpperCase()
                    .replace(/[^A-Z0-9_]/g, '')
                    .slice(0, 24),
                })
              }
            />
            <input
              className="field__input"
              style={{ flex: 1, minWidth: 160 }}
              value={o.label}
              maxLength={60}
              disabled={viewOnlyNow()}
              aria-label="Reason as the operators see it"
              onChange={(e) => update(i, { label: e.target.value })}
            />
            <label className="hstack" style={{ gap: 4, fontSize: 13 }}>
              <input
                type="checkbox"
                checked={o.enabled}
                disabled={viewOnlyNow()}
                onChange={(e) => update(i, { enabled: e.target.checked })}
              />
              shown
            </label>
            <label className="hstack" style={{ gap: 4, fontSize: 13 }}>
              <input
                type="checkbox"
                checked={o.noteRequired}
                disabled={viewOnlyNow()}
                onChange={(e) => update(i, { noteRequired: e.target.checked })}
              />
              note required
            </label>
            {!o.saved && (
              <button
                data-write
                className="btn btn--ghost btn--sm"
                aria-label="Remove reason"
                onClick={() => setOpts((l) => l.filter((_, j) => j !== i))}
              >
                <IconTrash size={15} />
              </button>
            )}
          </div>
        ))}
        <div className="hstack" style={{ gap: 8, justifyContent: 'space-between', marginTop: 6 }}>
          <button
            data-write
            className="btn"
            disabled={opts.length >= 20}
            onClick={() =>
              setOpts((l) => [
                ...l,
                {
                  key: '',
                  label: '',
                  enabled: true,
                  noteRequired: false,
                  saved: false,
                  rid: `new-${Date.now()}`,
                },
              ])
            }
          >
            <IconPlus size={16} /> Add a reason
          </button>
          <button
            data-write
            className="btn btn--primary"
            disabled={busy || same}
            onClick={submit}
            title={same ? 'Nothing was changed' : undefined}
          >
            {busy ? 'Saving…' : 'Save reasons'}
          </button>
        </div>
        <p className="field__hint" style={{ margin: 0 }}>
          Asked every time money or a replacement goes back: cancel, close past-due orders, wallet
          refund, complaint put right. Reports group by the key, so a reason already used is
          switched off rather than deleted. Up to 20.
        </p>
      </div>
    </div>
  );
}
