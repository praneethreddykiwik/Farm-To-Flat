/**
 * Dairy and meat: sections that go on sale only once their checks are met (build list rows 36
 * and 40). Milk is planned from week 3 or 4 of the launch, meat is a week-6 decision; until every
 * check is ticked (and, for dairy, a true source line is written), none of the section's items can
 * be put on sale and customers never see them.
 *
 * Unticking a check shuts the section again and hides whatever in it was on sale.
 *
 * API: GET /admin/products/sections, PUT /admin/products/sections/:kind { checks?, sourceLine? },
 *      POST /admin/products/sections/:kind/create (adds the empty category).
 */
import { createPortal } from 'react-dom';
import { useState } from 'react';
import { toast, useResource } from '../lib/useApi.js';
import { api } from '../lib/api.js';
import { Drawer as UiDrawer, ErrorNote, TableSkeleton } from '../components/ui.jsx';

const Drawer = (props) => createPortal(<UiDrawer {...props} />, document.body);

export function SectionGatesDrawer({ onClose, onChanged }) {
  const { data, error, reload } = useResource('/admin/products/sections');
  const changed = () => {
    reload();
    onChanged();
  };
  return (
    <Drawer
      title="Dairy and meat"
      subtitle="These sections open only when every check below is true"
      onClose={onClose}
      footer={null}
    >
      {error ? (
        <ErrorNote error={error} onRetry={reload} />
      ) : !data ? (
        <TableSkeleton rows={4} />
      ) : (
        <div className="vstack" style={{ gap: 18 }}>
          {data.sections.map((s) => (
            <Section key={s.kind} s={s} onChanged={changed} />
          ))}
          <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
            Both sections are packed chilled: the packing sheet marks their lines “Keep cold”, and
            the app never calls them “harvested”.
          </p>
        </div>
      )}
    </Drawer>
  );
}

function Section({ s, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState(s.sourceLine || '');

  async function save(body, done) {
    setBusy(true);
    try {
      const r = await api.put(`/admin/products/sections/${s.kind}`, body);
      toast(
        r.hidden
          ? `${s.label} shut · ${r.hidden} item(s) taken off sale`
          : r.section.open
            ? `${s.label} is open: its items can now go on sale`
            : done,
      );
      onChanged();
    } catch (e) {
      toast(e.message || 'Could not save', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function create() {
    setBusy(true);
    try {
      await api.post(`/admin/products/sections/${s.kind}/create`);
      toast(`${s.label} section added. Add its items; they stay hidden until it opens.`);
      onChanged();
    } catch (e) {
      toast(e.message || 'Could not add the section', 'err');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="glass card"
      style={{ borderLeft: `3px solid ${s.open ? 'var(--leaf)' : 'var(--tomato)'}` }}
    >
      <div className="hstack" style={{ justifyContent: 'space-between', gap: 8 }}>
        <div>
          <div style={{ fontWeight: 600, fontSize: 16 }}>{s.label}</div>
          <div className="muted" style={{ fontSize: 12.5 }}>
            {s.when} ·{' '}
            {!s.exists
              ? 'no section in the app yet'
              : s.open
                ? `${s.items} item(s), ${s.onSale} on sale`
                : `${s.items} item(s), none shown to customers while shut`}
          </div>
        </div>
        <span
          style={{
            fontSize: 12,
            fontWeight: 600,
            color: s.open ? 'var(--leaf)' : 'var(--tomato)',
            whiteSpace: 'nowrap',
          }}
        >
          {s.open ? 'Open' : 'Shut'}
        </span>
      </div>

      <div className="vstack" style={{ gap: 6, marginTop: 12 }}>
        {s.checks.map((c) => (
          <label key={c.key} className="hstack" style={{ gap: 8, fontSize: 14, cursor: 'pointer' }}>
            <input
              data-write
              type="checkbox"
              checked={c.done}
              disabled={busy}
              onChange={(e) =>
                save(
                  { checks: { [c.key]: e.target.checked } },
                  e.target.checked ? 'Ticked' : 'Unticked',
                )
              }
            />
            {c.label}
          </label>
        ))}
      </div>

      {s.kind === 'DAIRY' ? (
        <div style={{ marginTop: 12 }}>
          <label className="field__label" htmlFor="dairy-source">
            Source line (shown on every dairy item without its own)
          </label>
          <div className="hstack" style={{ gap: 8 }}>
            <input
              id="dairy-source"
              className="field__input"
              placeholder="e.g. A partner dairy in Shamirpet (the app adds “From …”)"
              value={line}
              maxLength={120}
              onChange={(e) => setLine(e.target.value)}
              style={{ flex: 1 }}
            />
            <button
              data-write
              className="btn btn--ghost btn--sm"
              disabled={busy || line.trim() === (s.sourceLine || '')}
              onClick={() => save({ sourceLine: line.trim() }, 'Source line saved')}
            >
              Save
            </button>
          </div>
        </div>
      ) : null}

      {!s.exists ? (
        <button
          data-write
          className="btn btn--ghost btn--sm"
          style={{ marginTop: 12 }}
          disabled={busy}
          onClick={create}
        >
          Add the {s.label.toLowerCase()} section
        </button>
      ) : null}
    </div>
  );
}
