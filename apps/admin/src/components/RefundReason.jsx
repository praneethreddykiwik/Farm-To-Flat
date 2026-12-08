/**
 * Refund reasons and bag counts in the panel (Rapture7 App Build List rows 4 and 5).
 *
 *   askRefundReason(opts)   the one box every money-back button opens: a reason from the list
 *                           (required) and a short note; for a complaint, how it was put right too.
 *                           Resolves to the answer, or null when they backed out — like promptAsk.
 *   <RefundReasonHost />    mounted once in App, next to ConfirmHost.
 *   <RefundReasonFields />  the same two fields inline, for forms that already have a Save button.
 *   <RefundReasonList />    the reasons stored on an order or a customer, for the drawers.
 *   <BagStepper />          a − n + stepper with large targets.
 *
 * The reasons list comes from GET /admin/orders/options (editable on the Friday report page →
 * Settings). Nothing here decides anything: the server checks the reason again and refuses a cancel
 * without one.
 */
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api.js';
import { dateTime, inr } from '../lib/format.js';

let optionsCache = /** @type {Promise<any>|null} */ (null);
/** The bag settings and refund reasons, fetched once per page load (refetched after a failure). */
export function loadDeliveryOptions(fresh = false) {
  if (!optionsCache || fresh)
    optionsCache = api.get('/admin/orders/options').catch((e) => {
      optionsCache = null;
      throw e;
    });
  return optionsCache;
}

/** @returns {{ bags: any, refundReasons: any[] } | null} */
export function useDeliveryOptions() {
  const [opts, setOpts] = useState(/** @type {any} */ (null));
  useEffect(() => {
    let live = true;
    loadDeliveryOptions()
      .then((o) => live && setOpts(o))
      .catch(() => live && setOpts({ bags: { enabled: false }, refundReasons: [] }));
    return () => {
      live = false;
    };
  }, []);
  return opts;
}

/** What makes a picked reason incomplete, in plain words — or null when it will do. */
export function reasonProblem(value, reasons) {
  if (!value?.reason) return 'Pick a reason first.';
  const opt = (reasons || []).find((r) => r.key === value.reason);
  if (!opt) return 'Pick a reason from the list.';
  if (opt.noteRequired && String(value.note || '').trim().length < 3)
    return `Add a short note for “${opt.label}”.`;
  return null;
}

/** The two fields: a reason from the list, and a short note (required for "Other"). */
export function RefundReasonFields({
  value,
  onChange,
  reasons,
  idPrefix = 'rr',
  disabled = false,
}) {
  const opt = (reasons || []).find((r) => r.key === value?.reason);
  return (
    <div className="vstack" style={{ gap: 10 }}>
      <div className="field" style={{ marginBottom: 0 }}>
        <label className="field__label" htmlFor={`${idPrefix}-reason`}>
          Reason (required)
        </label>
        <select
          id={`${idPrefix}-reason`}
          className="field__select"
          value={value?.reason || ''}
          disabled={disabled}
          onChange={(e) => onChange({ ...value, reason: e.target.value })}
        >
          <option value="">Pick a reason…</option>
          {(reasons || []).map((r) => (
            <option key={r.key} value={r.key}>
              {r.label}
            </option>
          ))}
        </select>
      </div>
      <div className="field" style={{ marginBottom: 0 }}>
        <label className="field__label" htmlFor={`${idPrefix}-note`}>
          Note {opt?.noteRequired ? '(required)' : '(optional)'}
        </label>
        <input
          id={`${idPrefix}-note`}
          className="field__input"
          value={value?.note || ''}
          maxLength={200}
          disabled={disabled}
          placeholder="e.g. two tomatoes squashed"
          onChange={(e) => onChange({ ...value, note: e.target.value })}
        />
      </div>
    </div>
  );
}

let host = /** @type {((q: any) => void) | null} */ (null);

/**
 * Ask for a refund reason.
 * @param {{ message: string, okLabel?: string, defaultReason?: string, complaint?: boolean,
 *   danger?: boolean }} opts  complaint: also ask how it was put right (refund / replacement /
 *   neither), the items replaced and the amount refunded.
 * @returns {Promise<null | { refundReason?: { reason: string, note?: string }, outcome?: string,
 *   items?: { name: string, quantity?: string }[], amountPaise?: number }>}
 */
export function askRefundReason(opts) {
  if (!host) return Promise.resolve(null);
  return new Promise((resolve) => host?.({ ...opts, done: resolve }));
}

const OUTCOMES = [
  { key: 'REFUND', label: 'Refund' },
  { key: 'REPLACEMENT', label: 'Replacement' },
  { key: 'NONE', label: 'Neither (explained)' },
];

export function RefundReasonHost() {
  const [q, setQ] = useState(/** @type {any} */ (null));
  const [val, setVal] = useState(/** @type {any} */ ({}));
  const [outcome, setOutcome] = useState('REFUND');
  const [items, setItems] = useState('');
  const [rupees, setRupees] = useState('');
  const [err, setErr] = useState(/** @type {string|null} */ (null));
  const [reasons, setReasons] = useState(/** @type {any[]} */ ([]));
  const first = useRef(/** @type {HTMLDivElement|null} */ (null));

  useEffect(() => {
    host = (next) => {
      // A second question while one is open answers the first "backed out".
      setQ((cur) => {
        cur?.done(null);
        return next;
      });
      setVal({ reason: next.defaultReason || '', note: '' });
      setOutcome('REFUND');
      setItems('');
      setRupees('');
      setErr(null);
    };
    return () => {
      host = null;
    };
  }, []);
  useEffect(() => {
    if (!q) return undefined;
    loadDeliveryOptions()
      .then((o) => setReasons(o.refundReasons || []))
      .catch(() => setErr('Could not load the reasons. Close this and try again.'));
    first.current?.querySelector('select')?.focus();
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      q.done(null);
      setQ(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [q]);
  if (!q) return null;

  const back = () => {
    q.done(null);
    setQ(null);
  };
  const ok = () => {
    if (q.complaint && outcome === 'NONE') {
      q.done({ outcome });
      return setQ(null);
    }
    const why = reasonProblem(val, reasons);
    if (why) return setErr(why);
    const list = items
      .split(/\n|,/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((name) => ({ name: name.slice(0, 80) }));
    if (q.complaint && outcome === 'REPLACEMENT' && !list.length)
      return setErr('Say which items are being replaced (one per line).');
    const paise = Math.round(Number(rupees) * 100);
    if (q.complaint && outcome === 'REFUND' && rupees && !(paise >= 0 && paise <= 500000))
      return setErr('The amount must be between ₹0 and ₹5,000.');
    const refundReason = {
      reason: val.reason,
      ...(String(val.note || '').trim() ? { note: String(val.note).trim() } : {}),
    };
    q.done(
      q.complaint
        ? {
            outcome,
            refundReason,
            ...(outcome === 'REPLACEMENT' ? { items: list } : {}),
            ...(outcome === 'REFUND' && rupees ? { amountPaise: paise } : {}),
          }
        : { refundReason },
    );
    return setQ(null);
  };

  const needsReason = !(q.complaint && outcome === 'NONE');
  return (
    <div className="ask-scrim" onClick={back}>
      <div
        className="ask"
        role="alertdialog"
        aria-modal="true"
        aria-label="Reason for the refund"
        onClick={(e) => e.stopPropagation()}
        ref={first}
      >
        <p className="ask__text">{q.message}</p>
        {q.complaint && (
          <div className="field">
            <span className="field__label">How was it put right?</span>
            <div className="hstack" style={{ gap: 6, flexWrap: 'wrap' }}>
              {OUTCOMES.map((o) => (
                <button
                  key={o.key}
                  type="button"
                  className={`btn btn--sm ${outcome === o.key ? 'btn--primary' : 'btn--ghost'}`}
                  onClick={() => {
                    setOutcome(o.key);
                    setErr(null);
                  }}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
        )}
        {needsReason && (
          <RefundReasonFields
            value={val}
            reasons={reasons}
            idPrefix="ask-rr"
            onChange={(v) => {
              setVal(v);
              setErr(null);
            }}
          />
        )}
        {q.complaint && outcome === 'REPLACEMENT' && (
          <div className="field" style={{ marginTop: 10 }}>
            <label className="field__label" htmlFor="ask-rr-items">
              Items replaced (one per line)
            </label>
            <textarea
              id="ask-rr-items"
              className="field__input"
              rows={3}
              value={items}
              maxLength={1200}
              onChange={(e) => setItems(e.target.value)}
              placeholder={'Coriander, 1 bunch\nTomato, 500 g'}
            />
          </div>
        )}
        {q.complaint && outcome === 'REFUND' && (
          <div className="field" style={{ marginTop: 10 }}>
            <label className="field__label" htmlFor="ask-rr-amount">
              Amount refunded, ₹ (optional — the wallet credit itself is made on the customer page)
            </label>
            <input
              id="ask-rr-amount"
              className="field__input"
              inputMode="decimal"
              value={rupees}
              onChange={(e) => setRupees(e.target.value.replace(/[^\d.]/g, '').slice(0, 8))}
              style={{ width: 140 }}
            />
          </div>
        )}
        {err && (
          <p role="alert" style={{ color: 'var(--tomato)', fontSize: 13, margin: '10px 0 0' }}>
            {err}
          </p>
        )}
        <div className="hstack" style={{ gap: 8, justifyContent: 'flex-end', marginTop: 16 }}>
          <button className="btn btn--ghost" onClick={back}>
            Cancel
          </button>
          <button
            className="btn btn--primary"
            onClick={ok}
            disabled={needsReason && !val.reason}
            style={q.danger ? { background: 'var(--tomato)', borderColor: 'var(--tomato)' } : {}}
          >
            {q.okLabel || 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}

const KIND_WORDS = {
  CANCEL: 'Cancelled',
  CUSTOMER_CANCEL: 'Cancelled by the customer in the app',
  CLOSE_STALE: 'Closed after the delivery day',
  WALLET_CREDIT: 'Wallet credit',
  COMPLAINT_REFUND: 'Complaint · refund',
  REPLACEMENT: 'Complaint · replacement',
};

/** The reasons stored on an order or a customer, newest first. Renders nothing when there are none. */
export function RefundReasonList({ rows, showOrder = false }) {
  if (!rows?.length) return null;
  return (
    <div className="vstack" style={{ gap: 8 }}>
      {rows.map((r) => (
        <div
          key={r.id}
          className="glass--flat glass"
          style={{ padding: 12, borderLeft: '3px solid var(--sun, #e3a83b)' }}
        >
          <div className="hstack" style={{ justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontWeight: 600 }}>{r.reasonLabel || r.reason}</span>
            <span className="muted" style={{ fontSize: 12 }}>
              {dateTime(r.at)}
            </span>
          </div>
          <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>
            {[
              KIND_WORDS[r.kind] || r.kind,
              showOrder && r.orderNumber ? r.orderNumber : null,
              r.amountPaise != null && Number(r.amountPaise) > 0 ? inr(r.amountPaise) : null,
              r.items?.length
                ? r.items.map((i) => [i.name, i.quantity].filter(Boolean).join(' ')).join(', ')
                : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>
          {r.note && <div style={{ fontSize: 13, marginTop: 4 }}>{r.note}</div>}
        </div>
      ))}
    </div>
  );
}

/** − n + with targets big enough for a thumb. */
export function BagStepper({ label, value, onChange, max = 20, disabled = false, id }) {
  const n = Number(value) || 0;
  return (
    <div className="hstack" style={{ gap: 10, alignItems: 'center' }}>
      <span id={id} style={{ fontSize: 13, fontWeight: 600, minWidth: 140 }}>
        {label}
      </span>
      <button
        type="button"
        className="btn"
        style={{ minWidth: 44, minHeight: 40, fontSize: 18 }}
        aria-label={`${label}: one fewer`}
        disabled={disabled || n <= 0}
        onClick={() => onChange(Math.max(0, n - 1))}
      >
        −
      </button>
      <span
        className="num"
        aria-live="polite"
        aria-labelledby={id}
        style={{ minWidth: 28, textAlign: 'center', fontSize: 20, fontWeight: 700 }}
      >
        {n}
      </span>
      <button
        type="button"
        className="btn"
        style={{ minWidth: 44, minHeight: 40, fontSize: 18 }}
        aria-label={`${label}: one more`}
        disabled={disabled || n >= max}
        onClick={() => onChange(Math.min(max, n + 1))}
      >
        +
      </button>
    </div>
  );
}

/** "2 out · 1 back" for a stored bag record, or null when nothing was recorded. */
export function bagLine(b) {
  if (!b) return null;
  const parts = [];
  if (b.packed != null) parts.push(`${b.packed} packed`);
  if (b.out != null) parts.push(`${b.out} handed over`);
  if (b.returned != null) parts.push(`${b.returned} collected back`);
  return parts.length ? parts.join(' · ') : null;
}
