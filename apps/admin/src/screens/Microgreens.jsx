/**
 * Microgreens — the owner's setup for the weekly-subscription module (M2, M3).
 *
 * Two things live here, both configuration:
 *   • Packs & prices (M2) — each pack's per-size monthly price, whether it is on sale, and which
 *     communities it is offered in (R21). Microgreens are subscription-only, so this is the one
 *     place the price a household pays is set; there is no vegetable-list entry to keep in step.
 *   • Settings (M3) — the few numbers that drive the whole module: days of lead, the weekly
 *     cadence, the notice window, the skip and pause limits, and the capacity caps (R3/R5/R6/R20).
 *
 * Talks to GET /admin/microgreens/catalog and PUT /admin/microgreens/{plans/:id,settings}. Each
 * card saves on its own, and Save stays dead until something actually changes.
 */
import { useEffect, useMemo, useState } from 'react';
import { toast, useResource } from '../lib/useApi.js';
import { api } from '../lib/api.js';
import { viewOnlyNow } from '../lib/nav-access.js';
import { ErrorNote, TableSkeleton } from '../components/ui.jsx';
import { toPaise, toRupees } from '../lib/format.js';

const SIZE_LABELS = { single: 'Single · 100 g', couple: 'Couple · 200 g', family: 'Family · 400 g' };
const SETTING_FIELDS = [
  { key: 'leadDays', label: 'Lead days', hint: 'Subscribe to first box', min: 1, max: 60 },
  { key: 'cadenceDays', label: 'Days between boxes', hint: 'Same weekday each week', min: 1, max: 30 },
  { key: 'noticeDays', label: 'Notice window (days)', hint: 'A box this close is on its way', min: 0, max: 60 },
  { key: 'boxesTotal', label: 'Boxes per month', hint: 'One subscription', min: 1, max: 12 },
  { key: 'maxSkipsPerMonth', label: 'Skips a month', hint: 'Per paid month', min: 0, max: 4 },
  { key: 'maxPauseWeeks', label: 'Longest pause (weeks)', hint: 'Then it ends', min: 1, max: 12 },
  { key: 'capNewPerDay', label: 'New subs a day', hint: '0 = no limit', min: 0, max: 100000 },
  { key: 'capActive', label: 'Active subs', hint: '0 = no limit', min: 0, max: 1000000 },
];

/** Server pack → editable form shape (prices as rupee strings). */
const toForm = (p) => ({
  id: p.id,
  name: p.name,
  summary: p.summary,
  greensProvisional: p.greensProvisional,
  isActive: p.isActive,
  communities: p.communities == null ? null : [...p.communities],
  rupees: Object.fromEntries(p.sizes.map((s) => [s.key, String(toRupees(s.pricePaise))])),
  sizes: p.sizes.map((s) => ({ key: s.key, label: s.label })),
});

/** The body a pack PUT sends (prices in paise). */
const planBody = (f) => ({
  prices: Object.fromEntries(f.sizes.map((s) => [s.key, toPaise(Number(f.rupees[s.key]) || 0)])),
  isActive: f.isActive,
  communities: f.communities,
});
const planSig = (f) => JSON.stringify(planBody(f));

export function Microgreens() {
  const { data, loading, error, reload } = useResource('/admin/microgreens/catalog');
  const [packs, setPacks] = useState([]);
  const [settings, setSettings] = useState(null);
  const communities = data?.communities || [];
  const readOnly = viewOnlyNow();

  useEffect(() => {
    if (!data) return;
    setPacks((data.packs || []).map(toForm));
    setSettings({ ...data.settings });
  }, [data]);

  return (
    <>
      <header className="topbar">
        <div>
          <h1 className="page-title">Microgreens</h1>
          <p className="page-sub">
            Set up the weekly subscription packs and how the module runs. Microgreens are sold by
            subscription only — changes here apply to new subscriptions and the next renewal; boxes
            already paid for keep their price.
          </p>
        </div>
      </header>

      {error ? (
        <ErrorNote error={error} onRetry={reload} />
      ) : loading || !settings ? (
        <div className="glass">
          <TableSkeleton rows={5} />
        </div>
      ) : (
        <div className="grid-2">
          <div className="vstack" style={{ gap: 16, minWidth: 0 }}>
            {packs.map((p, i) => (
              <PackCard
                key={p.id}
                pack={p}
                saved={(data.packs || []).map(toForm)[i]}
                communities={communities}
                readOnly={readOnly}
                onChange={(next) => setPacks((s) => s.map((x) => (x.id === p.id ? next : x)))}
                onSaved={reload}
              />
            ))}
          </div>

          <SettingsCard
            settings={settings}
            saved={data.settings}
            readOnly={readOnly}
            onChange={setSettings}
            onSaved={reload}
          />
        </div>
      )}
    </>
  );
}

function PackCard({ pack, saved, communities, readOnly, onChange, onSaved }) {
  const [saving, setSaving] = useState(false);
  const set = (patch) => onChange({ ...pack, ...patch });
  const setPrice = (key) => (v) => onChange({ ...pack, rupees: { ...pack.rupees, [key]: v } });

  const allIds = communities.map((c) => c.id);
  const offeredHere = (id) => pack.communities == null || pack.communities.includes(id);
  const toggleCommunity = (id) => {
    if (readOnly) return;
    let next;
    if (pack.communities == null) next = allIds.filter((x) => x !== id); // everywhere → all but this
    else if (pack.communities.includes(id)) next = pack.communities.filter((x) => x !== id);
    else next = [...pack.communities, id];
    if (next.length === allIds.length) next = null; // back to everywhere
    set({ communities: next });
  };

  const badPrice = pack.sizes.some((s) => {
    const n = Number(pack.rupees[s.key]);
    return !Number.isFinite(n) || n < 0;
  });
  const same = saved && planSig(pack) === planSig(saved);
  const nowhere = Array.isArray(pack.communities) && pack.communities.length === 0;

  async function save() {
    if (readOnly || badPrice || same) return;
    setSaving(true);
    try {
      await api.put(`/admin/microgreens/plans/${pack.id}`, planBody(pack));
      toast(`${pack.name} saved`);
      onSaved();
    } catch (e) {
      toast(e.message || 'Could not save', 'err');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="glass card reveal" style={{ opacity: pack.isActive ? 1 : 0.7 }}>
      <div className="card__head">
        <h2 className="card__title">{pack.name}</h2>
        <button
          disabled={readOnly}
          className={`chip${pack.isActive ? ' is-active' : ''}`}
          onClick={() => set({ isActive: !pack.isActive })}
          title="Whether households can subscribe to this pack"
        >
          {pack.isActive ? 'On sale' : 'Off'}
        </button>
      </div>
      <p className="muted" style={{ fontSize: 13, marginTop: -4 }}>{pack.summary}</p>

      <div className="hstack" style={{ gap: 12, flexWrap: 'wrap', marginTop: 10 }}>
        {pack.sizes.map((s) => (
          <div className="field" key={s.key} style={{ flex: '0 0 150px' }}>
            <label className="field__label">{SIZE_LABELS[s.key] || s.label}</label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span className="muted" style={{ fontSize: 15 }}>₹</span>
              <input
                disabled={readOnly}
                className="field__input"
                type="number"
                min={0}
                step={1}
                value={pack.rupees[s.key]}
                onChange={(e) => setPrice(s.key)(e.target.value)}
                aria-label={`${pack.name} ${s.key} price in rupees`}
              />
            </div>
            <p className="field__hint">a month · four boxes</p>
          </div>
        ))}
      </div>

      {communities.length > 0 && (
        <div style={{ marginTop: 8 }}>
          <p className="field__label" style={{ marginBottom: 6 }}>
            Offered in {pack.communities == null ? 'every community' : `${pack.communities.length} of ${communities.length}`}
          </p>
          <div className="hstack" style={{ gap: 6, flexWrap: 'wrap' }}>
            {communities.map((c) => (
              <button
                key={c.id}
                disabled={readOnly}
                className={`chip${offeredHere(c.id) ? ' is-active' : ''}`}
                onClick={() => toggleCommunity(c.id)}
              >
                {c.name}
              </button>
            ))}
          </div>
          {nowhere && (
            <p className="field__hint" style={{ color: 'var(--tomato)' }}>
              No communities selected — no one can subscribe to this pack. Turn it off instead, or pick a community.
            </p>
          )}
        </div>
      )}

      {pack.greensProvisional && (
        <p className="field__hint" style={{ marginTop: 8 }}>
          Greens in this pack are provisional until Rapture7 confirms the composition.
        </p>
      )}

      <button
        className="btn btn--primary"
        style={{ marginTop: 12 }}
        disabled={saving || readOnly || badPrice || same}
        title={!badPrice && same ? 'Nothing was changed' : undefined}
        onClick={save}
      >
        {saving ? 'Saving…' : 'Save pack'}
      </button>
    </div>
  );
}

function SettingsCard({ settings, saved, readOnly, onChange, onSaved }) {
  const [saving, setSaving] = useState(false);
  const same = useMemo(() => JSON.stringify(settings) === JSON.stringify(saved), [settings, saved]);

  async function save() {
    if (readOnly || same) return;
    setSaving(true);
    try {
      const r = await api.put('/admin/microgreens/settings', settings);
      onChange({ ...r.settings });
      toast('Settings saved');
      onSaved();
    } catch (e) {
      toast(e.message || 'Could not save', 'err');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="glass card reveal" style={{ alignSelf: 'start', position: 'sticky', top: 16 }}>
      <div className="card__head">
        <h2 className="card__title">Settings</h2>
      </div>
      <p className="muted" style={{ fontSize: 12, marginTop: -4 }}>
        How the module runs. The starting values follow the spec.
      </p>

      <div className="hstack" style={{ gap: 12, flexWrap: 'wrap', marginTop: 10 }}>
        {SETTING_FIELDS.map((f) => (
          <div className="field" key={f.key} style={{ flex: '0 0 130px' }}>
            <label className="field__label">{f.label}</label>
            <input
              disabled={readOnly}
              className="field__input"
              type="number"
              min={f.min}
              max={f.max}
              step={1}
              value={settings[f.key] ?? ''}
              onChange={(e) =>
                onChange({ ...settings, [f.key]: Math.round(Number(e.target.value) || 0) })
              }
            />
            <p className="field__hint">{f.hint}</p>
          </div>
        ))}
      </div>

      <button
        className="btn btn--primary"
        style={{ width: '100%', marginTop: 12 }}
        disabled={saving || readOnly || same}
        title={same ? 'Nothing was changed' : undefined}
        onClick={save}
      >
        {saving ? 'Saving…' : 'Save settings'}
      </button>
      <p className="field__hint" style={{ marginTop: 8 }}>
        Applies to new subscriptions and the next renewal.
      </p>
    </div>
  );
}
