/**
 * UI primitives shared across screens: animated background, status badge, count-up number,
 * stat card, product thumbnail, drawer, toaster, and loading skeletons. Kept in one file so the
 * design language stays consistent and easy to tune.
 */
import { useEffect, useRef, useState } from 'react';
import { IconX } from './icons.jsx';
import { onConfirmAsk, onToast } from '../lib/useApi.js';
import { inr, titleCase } from '../lib/format.js';

/** Aurora + grain background — fixed, behind everything. */
export function Background() {
  return (
    <div className="aurora" aria-hidden>
      <div className="aurora__blob aurora__blob--1" />
      <div className="aurora__blob aurora__blob--2" />
      <div className="aurora__blob aurora__blob--3" />
      <div className="aurora__grain" />
    </div>
  );
}

/** Status pill with a coloured dot; className drives the palette (.st-<STATUS>). */
export function StatusBadge({ status }) {
  return (
    <span className={`badge st-${status}`}>
      <span className="badge__dot" />
      {titleCase(status)}
    </span>
  );
}

/** Animate a number from 0 to `value` once, respecting reduced-motion. */
export function CountUp({
  value,
  format = (v) => Math.round(v).toLocaleString('en-IN'),
  duration = 900,
}) {
  const [n, setN] = useState(0);
  const raf = useRef(0);
  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) return setN(value);
    const start = performance.now();
    const tick = (t) => {
      const p = Math.min(1, (t - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      setN(value * eased);
      if (p < 1) raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, [value, duration]);
  return <span>{format(n)}</span>;
}

/** Money count-up (paise in). */
export const CountRupee = ({ paise, decimals = 0 }) => (
  <CountUp
    value={Number(paise)}
    // A loss reads "−₹350", not "₹-350".
    format={(v) => (v < 0 ? `−${inr(-v, { decimals })}` : inr(v, { decimals }))}
  />
);

/** @param {{ icon: any, value: any, label: any, delta?: { kind?: string, text: any }, tint?: string }} props */
export function Stat({ icon, value, label, delta, tint = 'leaf' }) {
  return (
    <div className="glass stat reveal">
      <div
        className="stat__icon"
        style={
          tint === 'sprout' ? { background: 'var(--sprout)', color: 'var(--night)' } : undefined
        }
      >
        {icon}
      </div>
      <div className="stat__value">{value}</div>
      <div className="stat__label">{label}</div>
      {delta && (
        <div className={`stat__delta stat__delta--${delta.kind || 'up'}`}>{delta.text}</div>
      )}
    </div>
  );
}

/** Product thumbnail — photo when available, else a tinted initial (mirrors the app). */
/**
 * Ask Storage for a thumbnail instead of the original.
 *
 * The catalogue stores whatever was uploaded — currently PNGs over 2 MB each. Painting 54 of them
 * into 48-pixel squares meant the product list pulled more than 100 MB on every load, which does
 * not fail cleanly: it just never finishes, and looks exactly like "the images stopped working".
 *
 * Only our own Storage URLs are rewritten; a stock photo or a future CDN URL is left alone,
 * because we cannot assume another host understands these parameters. Same ladder as the app, so
 * both share CDN cache entries rather than each minting their own.
 */
const OBJECT_MARKER = '/storage/v1/object/public/';
/**
 * Route a product image through our own API, not supabase.co.
 *
 * Same fix as the mobile app: some Indian ISPs hijack DNS for *.supabase.co and their TLS proxy
 * breaks the handshake, so images fail for an operator on such a connection while the rest of the
 * console (served from Cloudflare/Vercel) loads. The API image proxy sits behind Cloudflare and is
 * not intercepted. See apps/api/src/routes/img.js.
 */
const IMG_API = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
function thumbUrl(url, width = 120) {
  if (typeof url !== 'string') return url;
  const i = url.indexOf(OBJECT_MARKER);
  if (i === -1) return url; // not ours, or already a render URL
  const key = url.slice(i + OBJECT_MARKER.length).replace(/^product-images\//, '');
  // `v` is a cache epoch, not read by the server. The proxy once served these with
  // Cross-Origin-Resource-Policy: same-origin, which a browser enforces on an embed — so every
  // thumbnail here fell back to a letter tile, and Cloudflare had cached that bad response for a
  // year. The origin is fixed; bumping v changes the URL so the edge re-fetches instead of
  // serving the stale copy. Bump again only if a future header change needs to bypass the cache.
  return `${IMG_API}/api/v1/img/${key}?w=${width}&v=2`;
}

/** @param {{ name: string, image?: string|null, tint?: string, width?: number }} props */
export function Thumb({ name, image, tint, width = 120 }) {
  const [broke, setBroke] = useState(false);
  if (image && !broke) {
    return (
      <img
        className="thumb"
        src={thumbUrl(image, width)}
        alt=""
        loading="lazy"
        onError={() => setBroke(true)}
      />
    );
  }
  return (
    <div className={`thumb thumb--ph tint-${tint || 'mint'}`} aria-hidden>
      {(name || '?').charAt(0)}
    </div>
  );
}

/** Right-hand slide-in drawer. */
export function Drawer({ title, subtitle, onClose, children, footer, wide = false }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <>
      <div className="drawer-scrim" onClick={onClose} />
      {/* `wide` is for an editor that needs a form AND a preview side by side. */}
      <aside className={`drawer${wide ? ' drawer--wide' : ''}`} role="dialog" aria-modal="true">
        <div className="drawer__head">
          <div>
            <h3 className="card__title" style={{ fontSize: 20 }}>
              {title}
            </h3>
            {subtitle && <p className="page-sub">{subtitle}</p>}
          </div>
          <button className="btn btn--ghost btn--icon" onClick={onClose} aria-label="Close">
            <IconX size={18} />
          </button>
        </div>
        <div className="drawer__body">{children}</div>
        {footer && <div className="drawer__foot">{footer}</div>}
      </aside>
    </>
  );
}

/**
 * Global toast host — subscribes to the toast bus. The same message is shown ONCE while it's on
 * screen (repeated clicks on a failing "Add community" used to stack eight identical validation
 * toasts), and at most four toasts are visible at a time.
 */
export function Toaster() {
  const [items, setItems] = useState([]);
  useEffect(
    () =>
      onToast((t) => {
        let added = false;
        setItems((xs) => {
          if (xs.some((x) => x.message === t.message && x.kind === t.kind)) return xs;
          added = true;
          return [...xs, t].slice(-4);
        });
        // Only schedule removal for a toast that actually got shown.
        setTimeout(() => {
          if (added) setItems((xs) => xs.filter((x) => x.id !== t.id));
        }, 3200);
      }),
    [],
  );
  return (
    <div className="toast-host">
      {items.map((t) => (
        <div key={t.id} className={`toast ${t.kind === 'err' ? 'toast--err' : ''}`}>
          {t.message}
        </div>
      ))}
    </div>
  );
}

/**
 * The one confirmation box for the whole panel — see `confirmAsk` in lib/useApi.js. Centred, above
 * drawers and toasts. Yes has the focus (Enter confirms, as the browser's box did); Escape, Cancel
 * or a click outside all answer No. A second question while one is open answers the first No.
 */
export function ConfirmHost() {
  const [q, setQ] = useState(/** @type {any} */ (null));
  const [text, setText] = useState('');
  const yes = useRef(/** @type {HTMLButtonElement|null} */ (null));
  const box = useRef(/** @type {HTMLTextAreaElement|null} */ (null));
  // What "they backed out" resolves to: false for a yes/no question, null for a typed answer.
  const backedOut = (question) => (question?.input ? null : false);
  useEffect(
    () =>
      onConfirmAsk((next) =>
        setQ((cur) => {
          cur?.done(backedOut(cur));
          setText('');
          return next;
        }),
      ),
    [],
  );
  const answer = (ok) => {
    q?.done(q.input ? (ok ? text : null) : ok);
    setQ(null);
  };
  useEffect(() => {
    if (!q) return undefined;
    (q.input ? box.current : yes.current)?.focus();
    // Capture phase, and stopped here, so Escape closes the question and not the drawer under it.
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      q.done(backedOut(q));
      setQ(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [q]);
  if (!q) return null;
  const max = q.input?.maxLength;
  return (
    <div className="ask-scrim" onClick={() => answer(false)}>
      <div
        className="ask"
        role="alertdialog"
        aria-modal="true"
        aria-label={q.input ? 'Please answer' : 'Please confirm'}
        onClick={(e) => e.stopPropagation()}
      >
        <p className="ask__text">{q.message}</p>
        {q.input && (
          <div className="ask__input">
            <textarea
              ref={box}
              className="field__input"
              rows={3}
              value={text}
              maxLength={max}
              placeholder={q.input.placeholder || ''}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                // Enter sends, Shift+Enter makes a new line — the same as a chat box.
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  answer(true);
                }
              }}
            />
            {max ? (
              <div className="muted ask__count">
                {text.length} of {max} characters
              </div>
            ) : null}
          </div>
        )}
        <div className="hstack" style={{ gap: 8, justifyContent: 'flex-end' }}>
          <button className="btn btn--ghost" onClick={() => answer(false)}>
            Cancel
          </button>
          <button ref={yes} className="btn btn--primary" onClick={() => answer(true)}>
            {q.input ? q.input.okLabel || 'Save' : 'Yes'}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Pagination footer for a table. Pairs with `usePager` from lib/useApi.js. Shows the visible range
 * and Prev / numbered pages / Next; hidden entirely when everything fits on one page.
 */
export function Pager({ page, pageCount, from, to, total, onPage }) {
  if (pageCount <= 1) return null;
  // Show up to 7 page numbers around the current one; ellipsis where pages are skipped.
  const pages = [];
  const lo = Math.max(1, page - 3);
  const hi = Math.min(pageCount, page + 3);
  if (lo > 1) pages.push(1, lo > 2 ? '…' : null);
  for (let i = lo; i <= hi; i += 1) pages.push(i);
  if (hi < pageCount) pages.push(hi < pageCount - 1 ? '…' : null, pageCount);
  return (
    <nav className="pager" aria-label="Pagination">
      <span className="pager__range muted">
        Showing {from}–{to} of {total}
      </span>
      <div className="pager__pages">
        <button
          className="btn btn--ghost btn--sm"
          disabled={page <= 1}
          onClick={() => onPage(page - 1)}
        >
          ‹ Prev
        </button>
        {pages
          .filter((p) => p !== null)
          .map((p, i) =>
            p === '…' ? (
              <span key={`e${i}`} className="pager__gap muted">
                …
              </span>
            ) : (
              <button
                key={p}
                className={`pager__num${p === page ? ' is-active' : ''}`}
                onClick={() => onPage(p)}
                aria-current={p === page ? 'page' : undefined}
              >
                {p}
              </button>
            ),
          )}
        <button
          className="btn btn--ghost btn--sm"
          disabled={page >= pageCount}
          onClick={() => onPage(page + 1)}
        >
          Next ›
        </button>
      </div>
    </nav>
  );
}

export function TableSkeleton({ rows = 6 }) {
  return (
    <div style={{ padding: 16 }}>
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="skeleton"
          style={{ height: 44, marginBottom: 10, opacity: 1 - i * 0.08 }}
        />
      ))}
    </div>
  );
}

/**
 * The red star after a label the form will not save without. One component so every screen shows
 * the same mark that the store-review form introduced (tracker 4 Dec 2026, #20).
 */
export function Needed() {
  return (
    <span style={{ color: 'var(--tomato)' }} title="Needed" aria-label="needed">
      *
    </span>
  );
}

export function ErrorNote({ error, onRetry }) {
  return (
    <div className="glass card empty">
      <p style={{ fontWeight: 600, color: 'var(--tomato)' }}>Could not load</p>
      <p className="muted" style={{ marginTop: 6 }}>
        {error?.message || 'The API did not respond. Is @f2f/api running on :4000?'}
      </p>
      {onRetry && (
        <button className="btn btn--ghost btn--sm" style={{ marginTop: 14 }} onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}
