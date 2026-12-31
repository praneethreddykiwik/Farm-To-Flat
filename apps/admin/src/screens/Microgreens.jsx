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
import { ErrorNote, TableSkeleton, Thumb } from '../components/ui.jsx';
import { toPaise, toRupees } from '../lib/format.js';

/** Read a picked file and upload it via the shared product-image endpoint; returns the public URL. */
async function uploadImageFile(file) {
  if (file.size > 5 * 1024 * 1024) throw new Error('Image must be under 5 MB');
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Could not read the file'));
    reader.readAsDataURL(file);
  });
  const dataBase64 = String(dataUrl).split(',')[1] || '';
  const { url } = await api.post('/admin/products/upload-image', {
    contentType: file.type,
    dataBase64,
  });
  return url;
}

const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,image/avif';

const SIZE_LABELS = {
  single: 'Single · 100 g',
  couple: 'Couple · 200 g',
  family: 'Family · 400 g',
};
const SETTING_FIELDS = [
  { key: 'leadDays', label: 'Lead days', hint: 'Subscribe to first box', min: 1, max: 60 },
  {
    key: 'cadenceDays',
    label: 'Days between boxes',
    hint: 'Same weekday each week',
    min: 1,
    max: 30,
  },
  {
    key: 'noticeDays',
    label: 'Notice window (days)',
    hint: 'A box this close is on its way',
    min: 0,
    max: 60,
  },
  { key: 'boxesTotal', label: 'Boxes per month', hint: 'One subscription', min: 1, max: 12 },
  { key: 'maxSkipsPerMonth', label: 'Skips a month', hint: 'Per paid month', min: 0, max: 4 },
  { key: 'maxPauseWeeks', label: 'Longest pause (weeks)', hint: 'Then it ends', min: 1, max: 12 },
  { key: 'capNewPerDay', label: 'New subs a day', hint: '0 = no limit', min: 0, max: 100000 },
  { key: 'capActive', label: 'Active subs', hint: '0 = no limit', min: 0, max: 1000000 },
  { key: 'growDays', label: 'Grow days', hint: 'Sowing to delivery', min: 1, max: 30 },
];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const chipStyle = (on) => ({
  padding: '4px 11px',
  borderRadius: 999,
  border: '1px solid #cbd5d0',
  fontSize: 12,
  cursor: 'pointer',
  background: on ? '#1E7A4C' : '#fff',
  color: on ? '#fff' : '#334',
});

/** Server pack → editable form shape (prices as rupee strings). */
const toForm = (p) => ({
  id: p.id,
  name: p.name,
  summary: p.summary,
  // The pack's photos, in order (carousel). Falls back to the single `image` for older packs.
  images: Array.isArray(p.images) && p.images.length ? [...p.images] : p.image ? [p.image] : [],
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
  images: f.images, // the carousel photos, in order; [] clears them (the server syncs `image`)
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
            <GreensCard greens={data.greens || []} readOnly={readOnly} onSaved={reload} />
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
  const [uploading, setUploading] = useState(false);
  const set = (patch) => onChange({ ...pack, ...patch });
  const setPrice = (key) => (v) => onChange({ ...pack, rupees: { ...pack.rupees, [key]: v } });

  const MAX_IMAGES = 8;

  async function uploadImages(e) {
    const files = Array.from(e.target.files || []);
    e.target.value = ''; // allow re-picking the same file
    if (!files.length) return;
    const room = MAX_IMAGES - pack.images.length;
    if (room <= 0) {
      toast(`Up to ${MAX_IMAGES} photos per pack`, 'err');
      return;
    }
    setUploading(true);
    try {
      const urls = [];
      for (const file of files.slice(0, room)) {
        // Sequential: the upload endpoint hands back one URL per file.
        urls.push(await uploadImageFile(file));
      }
      onChange({ ...pack, images: [...pack.images, ...urls] });
      toast(`${urls.length} photo${urls.length > 1 ? 's' : ''} uploaded — Save pack to keep`);
    } catch (err) {
      toast(err.message || 'Could not upload image', 'err');
    } finally {
      setUploading(false);
    }
  }

  const removeImage = (idx) =>
    onChange({ ...pack, images: pack.images.filter((_, i) => i !== idx) });
  const moveImage = (idx, dir) => {
    const j = idx + dir;
    if (j < 0 || j >= pack.images.length) return;
    const next = [...pack.images];
    [next[idx], next[j]] = [next[j], next[idx]];
    onChange({ ...pack, images: next });
  };

  const allIds = communities.map((c) => c.id);
  const offeredHere = (id) => pack.communities == null || pack.communities.includes(id);
  const toggleCommunity = (id) => {
    if (readOnly) return;
    let next;
    if (pack.communities == null)
      next = allIds.filter((x) => x !== id); // everywhere → all but this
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
      <p className="muted" style={{ fontSize: 13, marginTop: -4 }}>
        {pack.summary}
      </p>

      <div style={{ marginTop: 10 }}>
        <label className="field__label">Pack photos</label>
        <p className="field__hint" style={{ marginTop: 0 }}>
          Shown on the pack card and detail as an auto-scrolling carousel. Up to 8; the first is the
          cover. Optional — without any, the app falls back to a leaf tile.
        </p>
        <div className="hstack" style={{ gap: 10, marginTop: 10, flexWrap: 'wrap' }}>
          {pack.images.map((url, i) => (
            <div key={`${url}-${i}`} style={{ position: 'relative', width: 96 }}>
              <Thumb name={pack.name} image={url} tint="mint" width={96} />
              {i === 0 ? (
                <span
                  style={{
                    position: 'absolute',
                    top: 4,
                    left: 4,
                    fontSize: 10,
                    fontWeight: 600,
                    padding: '2px 6px',
                    borderRadius: 6,
                    background: 'rgba(0,0,0,0.6)',
                    color: '#fff',
                  }}
                >
                  Cover
                </span>
              ) : null}
              {!readOnly ? (
                <div className="hstack" style={{ gap: 4, marginTop: 4, justifyContent: 'center' }}>
                  <button
                    type="button"
                    className="btn btn--ghost btn--xs"
                    disabled={uploading || i === 0}
                    aria-label={`Move ${pack.name} photo ${i + 1} earlier`}
                    onClick={() => moveImage(i, -1)}
                  >
                    ←
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--xs"
                    disabled={uploading}
                    aria-label={`Remove ${pack.name} photo ${i + 1}`}
                    onClick={() => removeImage(i)}
                  >
                    ✕
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--xs"
                    disabled={uploading || i === pack.images.length - 1}
                    aria-label={`Move ${pack.name} photo ${i + 1} later`}
                    onClick={() => moveImage(i, 1)}
                  >
                    →
                  </button>
                </div>
              ) : null}
            </div>
          ))}
          {pack.images.length < 8 ? (
            <label
              className="btn btn--ghost btn--sm"
              style={{
                cursor: uploading || readOnly ? 'default' : 'pointer',
                width: 96,
                height: 96,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                textAlign: 'center',
              }}
            >
              {uploading ? 'Uploading…' : pack.images.length ? '+ Add photos' : 'Upload photos'}
              <input
                type="file"
                accept={IMAGE_ACCEPT}
                multiple
                onChange={uploadImages}
                disabled={uploading || readOnly}
                style={{ display: 'none' }}
              />
            </label>
          ) : null}
        </div>
      </div>

      <div className="hstack" style={{ gap: 12, flexWrap: 'wrap', marginTop: 10 }}>
        {pack.sizes.map((s) => (
          <div className="field" key={s.key} style={{ flex: '0 0 150px' }}>
            <label className="field__label">{SIZE_LABELS[s.key] || s.label}</label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span className="muted" style={{ fontSize: 15 }}>
                ₹
              </span>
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
            Offered in{' '}
            {pack.communities == null
              ? 'every community'
              : `${pack.communities.length} of ${communities.length}`}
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
              No communities selected — no one can subscribe to this pack. Turn it off instead, or
              pick a community.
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

/** One green's photo row — saves on upload/remove straight away (a green has nothing else to edit). */
function GreenRow({ green, readOnly, onSaved }) {
  const [busy, setBusy] = useState(false);

  async function save(image, okMsg) {
    setBusy(true);
    try {
      await api.put(`/admin/microgreens/greens/${green.key}`, { image });
      toast(okMsg);
      onSaved();
    } catch (err) {
      toast(err.message || 'Could not save photo', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function pick(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    try {
      const url = await uploadImageFile(file);
      await save(url, `${green.name} photo saved`);
    } catch (err) {
      toast(err.message || 'Could not upload image', 'err');
      setBusy(false);
    }
  }

  return (
    <div className="hstack" style={{ gap: 12, alignItems: 'center' }}>
      <Thumb name={green.name} image={green.image || null} tint="mint" width={120} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <p style={{ fontWeight: 600, margin: 0 }}>{green.name}</p>
        <p className="muted" style={{ fontSize: 12, margin: 0 }}>
          {green.image ? 'Photo set' : 'No photo — shows its leaf tile'}
        </p>
      </div>
      <label
        className="btn btn--ghost btn--sm"
        style={{ cursor: busy || readOnly ? 'default' : 'pointer' }}
      >
        {busy ? '…' : green.image ? 'Replace' : 'Upload'}
        <input
          type="file"
          accept={IMAGE_ACCEPT}
          onChange={pick}
          disabled={busy || readOnly}
          style={{ display: 'none' }}
        />
      </label>
      {green.image ? (
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          disabled={busy || readOnly}
          aria-label={`Remove ${green.name} photo`}
          onClick={() => save(null, `${green.name} photo removed`)}
        >
          ✕
        </button>
      ) : null}
    </div>
  );
}

/** The twelve greens, each with its own photo (the real M14a photography), shown in "What's inside". */
function GreensCard({ greens, readOnly, onSaved }) {
  return (
    <div className="glass card reveal">
      <div className="card__head">
        <h2 className="card__title">Green photos</h2>
      </div>
      <p className="muted" style={{ fontSize: 12, marginTop: -4 }}>
        A photo for each green, shown in “What’s inside” on the pack page. Optional, and saved as
        soon as you upload — a green with no photo shows its designed leaf tile.
      </p>
      <div className="vstack" style={{ gap: 12, marginTop: 12 }}>
        {greens.length === 0 ? (
          <p className="muted" style={{ fontSize: 13 }}>
            No greens to show.
          </p>
        ) : (
          greens.map((g) => (
            <GreenRow key={g.key} green={g} readOnly={readOnly} onSaved={onSaved} />
          ))
        )}
      </div>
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

      <label className="field__label" style={{ marginTop: 14, display: 'block' }}>
        Add-on on delivery days
      </label>
      <label className="hstack" style={{ gap: 8, alignItems: 'center' }}>
        <input
          type="checkbox"
          disabled={readOnly}
          checked={settings.addOnNoMinimum !== false}
          onChange={(e) => onChange({ ...settings, addOnNoMinimum: e.target.checked })}
        />
        <span className="field__hint">Subscribers can add veg with no ₹200 minimum (M11)</span>
      </label>

      <label className="field__label" style={{ marginTop: 14, display: 'block' }}>
        Non-delivery weekdays
      </label>
      <div className="hstack" style={{ gap: 6, flexWrap: 'wrap' }}>
        {WEEKDAYS.map((d, i) => {
          const on = (settings.nonDeliveryWeekdays || []).includes(i);
          return (
            <button
              key={i}
              type="button"
              disabled={readOnly}
              style={chipStyle(on)}
              onClick={() => {
                const set = new Set(settings.nonDeliveryWeekdays || []);
                if (on) set.delete(i);
                else set.add(i);
                onChange({ ...settings, nonDeliveryWeekdays: [...set].sort((a, b) => a - b) });
              }}
            >
              {d}
            </button>
          );
        })}
      </div>
      <p className="field__hint">A box that lands on one moves to the next delivery day (R3)</p>

      <label className="field__label" style={{ marginTop: 12, display: 'block' }}>
        Holiday dates
      </label>
      <div className="hstack" style={{ gap: 6, flexWrap: 'wrap' }}>
        {(settings.nonDeliveryDates || []).map((d) => (
          <button
            key={d}
            type="button"
            disabled={readOnly}
            style={chipStyle(true)}
            onClick={() =>
              onChange({
                ...settings,
                nonDeliveryDates: (settings.nonDeliveryDates || []).filter((x) => x !== d),
              })
            }
          >
            {d} ✕
          </button>
        ))}
      </div>
      <input
        type="date"
        disabled={readOnly}
        className="field__input"
        style={{ marginTop: 6 }}
        onChange={(e) => {
          const v = e.target.value;
          if (v && !(settings.nonDeliveryDates || []).includes(v))
            onChange({
              ...settings,
              nonDeliveryDates: [...(settings.nonDeliveryDates || []), v].sort(),
            });
          e.target.value = '';
        }}
      />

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
