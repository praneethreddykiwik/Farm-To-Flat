/**
 * Rapture7 WP-13 — the morning's two staff taps for the customer tracker:
 *   "Harvested" once per farm batch (a note and a photo customers see on their tracker), and
 *   "Running late" when bags will reach doors after 11 AM (once per morning).
 * Nothing here runs on a timer: each stage moves only when someone taps it.
 */
import { useState } from 'react';
import { api } from '../lib/api.js';
import { confirmAsk, toast, useResource } from '../lib/useApi.js';
import { viewOnlyNow } from '../lib/nav-access.js';
import { shortDate, todayIST } from '../lib/format.js';

export function MorningTaps() {
  const date = todayIST();
  const list = useResource(`/admin/orders/harvest?date=${date}`);
  const [open, setOpen] = useState(false);
  const [farm, setFarm] = useState('');
  const [note, setNote] = useState('');
  const [shot, setShot] = useState(/** @type {any} */ (null));
  const [busy, setBusy] = useState(false);
  const batches = list.data?.batches || [];

  function pick(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 6 * 1024 * 1024) return toast('The photo must be under 6 MB', 'err');
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result || '');
      setShot({
        contentType: file.type || 'image/jpeg',
        dataBase64: url.split(',')[1] || '',
        name: file.name,
      });
    };
    reader.readAsDataURL(file);
  }

  async function harvest() {
    setBusy(true);
    try {
      await api.post('/admin/orders/harvest', {
        date,
        farm: farm.trim() || null,
        note: note.trim() || null,
        ...(shot ? { photo: { contentType: shot.contentType, dataBase64: shot.dataBase64 } } : {}),
      });
      toast('Harvested — customers’ trackers moved on');
      setOpen(false);
      setFarm('');
      setNote('');
      setShot(null);
      list.reload();
    } catch (e) {
      toast(e.message || 'Could not save', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function late() {
    if (
      !(await confirmAsk(
        `Tell every household whose order for today (${shortDate(date)}) is not delivered yet: “We’re running a little late this morning. Sorry; we’ll be with you shortly.” It can go once a morning.`,
      ))
    )
      return;
    try {
      const r = await api.post('/admin/orders/running-late', { date });
      toast(`Sent to ${r.sent} household(s)`);
    } catch (e) {
      toast(e.message || 'Could not send', 'err');
    }
  }

  return (
    <div className="card" style={{ padding: 14, marginBottom: 14 }}>
      <div className="hstack" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={{ marginRight: 'auto', minWidth: 220 }}>
          <b>This morning · {shortDate(date)}</b>
          {/* Tracker row 150 asked what this card is for. It is what customers see move on their
              order tracker today; nothing here changes an order. */}
          <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>
            What customers see on today’s tracker: mark the harvest done (with a note and photo), or
            tell them once that bags are running late.
          </div>
        </div>
        <span className="muted" style={{ fontSize: 13 }}>
          {batches.length
            ? `Harvested: ${batches.map((b) => b.farm || 'all farms').join(', ')}`
            : 'Not marked harvested yet'}
        </span>
        <button
          className="btn btn--sm btn--primary"
          disabled={viewOnlyNow()}
          onClick={() => setOpen((v) => !v)}
        >
          Harvested…
        </button>
        <button className="btn btn--sm" disabled={viewOnlyNow()} onClick={late}>
          Running late…
        </button>
      </div>
      {open && (
        <div className="vstack" style={{ gap: 10, marginTop: 12 }}>
          <label className="field">
            <span className="field__label">Farm (leave empty for every farm)</span>
            <input
              className="field__input"
              value={farm}
              maxLength={60}
              onChange={(e) => setFarm(e.target.value)}
              placeholder="As written on the product, e.g. Shankarpally"
            />
          </label>
          <label className="field">
            <span className="field__label">Harvest note customers see</span>
            <input
              className="field__input"
              value={note}
              maxLength={160}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Palakura and methi from Shankarpally, harvested overnight"
            />
          </label>
          {/* Tracker row 151: the browser's own "Choose file" box, restyled as the app's button. */}
          <div className="field">
            <span className="field__label">Photo (optional)</span>
            <div className="hstack" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <label className="btn btn--ghost btn--sm" style={{ cursor: 'pointer' }}>
                {shot ? 'Change photo' : 'Add a photo'}
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => {
                    pick(e);
                    e.target.value = '';
                  }}
                  style={{ display: 'none' }}
                />
              </label>
              {shot ? (
                <>
                  <span className="muted" style={{ fontSize: 13 }}>
                    {shot.name || 'Photo chosen'}
                  </span>
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => setShot(null)}
                  >
                    Remove
                  </button>
                </>
              ) : (
                <span className="muted" style={{ fontSize: 13 }}>
                  JPEG, PNG or WebP, under 6 MB
                </span>
              )}
            </div>
          </div>
          <div className="hstack" style={{ justifyContent: 'flex-end', gap: 8 }}>
            <button className="btn btn--ghost btn--sm" onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button className="btn btn--primary btn--sm" disabled={busy} onClick={harvest}>
              {busy ? 'Saving…' : 'Mark harvested'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
