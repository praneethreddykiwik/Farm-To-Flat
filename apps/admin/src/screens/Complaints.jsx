/**
 * Complaints — every problem a customer has reported about a delivery, in one queue.
 *
 * Before this the only way to reach a complaint was the order drawer, which meant an operator had to
 * already know which order it sat on, or catch the push the moment it arrived. A complaint nobody
 * can find is a complaint nobody answers, and the photograph a customer took at their door is the
 * only evidence either side will ever have.
 *
 * Open first and selected by default, because that is the whole job: the ones still waiting.
 * Answered ones stay reachable rather than disappearing — "what did we decide about that bag?" is a
 * question that gets asked days later.
 */
import { askRefundReason } from '../components/RefundReason.jsx';
import { useMemo, useState, useCallback, useEffect, useRef } from 'react';
import { promptAsk, toast, useResource } from '../lib/useApi.js';
import { api } from '../lib/api.js';
import { viewOnlyNow } from '../lib/nav-access.js';
import { ErrorNote } from '../components/ui.jsx';
import { IconAlert } from '../components/icons.jsx';
import { inr, safeHref, titleCase } from '../lib/format.js';

const TABS = [
  { key: 'OPEN', label: 'Waiting' },
  { key: 'RESOLVED', label: 'Put right' },
  { key: 'DECLINED', label: 'Declined' },
  { key: '', label: 'All' },
];

/** "3 Oct, 4:05 pm" — complaints are read against when the delivery happened, not a bare date. */
function when(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/**
 * Rapture7 WP-3: the rules customers see — how long after delivery a problem can be reported,
 * whether a photo is needed, and whether "Leave at the door" is offered at checkout. The Terms say
 * 3 hours with a photo; change the Terms page if these change.
 */
function ComplaintRules() {
  const c = useResource('/admin/business/settings/complaints');
  const h = useResource('/admin/business/settings/handover');
  const [hours, setHours] = useState('');
  const readOnly = viewOnlyNow();
  const s = c.data?.settings;
  const shownHours = hours !== '' ? hours : String(s?.windowHours ?? 3);
  async function save(name, body, done) {
    try {
      await api.put(`/admin/business/settings/${name}`, body);
      toast('Saved');
      done?.();
    } catch (e) {
      toast(e.message || 'Could not save', 'err');
    }
  }
  if (!s || !h.data?.settings) return null;
  return (
    <div
      className="glass glass--flat hstack"
      style={{ padding: 12, gap: 16, flexWrap: 'wrap', marginBottom: 14, fontSize: 13.5 }}
    >
      <label className="hstack" style={{ gap: 6 }}>
        Report within
        <input
          className="field__input"
          style={{ width: 64 }}
          type="number"
          min={1}
          max={168}
          value={shownHours}
          disabled={readOnly}
          onChange={(e) => setHours(e.target.value)}
          onBlur={() => {
            const n = Number(hours);
            if (hours === '' || n === s.windowHours) return;
            if (!(n >= 1 && n <= 168)) {
              toast('Use 1 to 168 hours', 'err');
              setHours('');
              return;
            }
            save('complaints', { windowHours: n }, () => {
              setHours('');
              c.reload();
            });
          }}
          aria-label="Hours after delivery a problem can be reported"
        />
        hours of delivery
      </label>
      <label className="hstack" style={{ gap: 6 }}>
        <input
          type="checkbox"
          checked={s.photoRequired !== false}
          disabled={readOnly}
          onChange={(e) =>
            save('complaints', { photoRequired: e.target.checked }, () => c.reload())
          }
        />
        Photo required
      </label>
      <label className="hstack" style={{ gap: 6 }}>
        <input
          type="checkbox"
          checked={h.data.settings.doorEnabled !== false}
          disabled={readOnly}
          onChange={(e) => save('handover', { doorEnabled: e.target.checked }, () => h.reload())}
        />
        Offer “Leave at the door” at checkout
      </label>
    </div>
  );
}

/**
 * The complaints queue without a page header, so it can sit as a tab on the Feedback page
 * (/feedback, and /complaints which opens Feedback on this tab).
 */
export function ComplaintsPanel() {
  const [tab, setTab] = useState('OPEN');
  const { data, loading, error, reload } = useResource(
    `/admin/issues${tab ? `?status=${tab}` : ''}`,
  );
  const issues = useMemo(() => data?.issues || [], [data]);
  const openCount = data?.openCount ?? 0;
  const [busy, setBusy] = useState(/** @type {string|null} */ (null));
  // Photo links are signed and expire, so a queue left open long enough shows broken thumbnails.
  // One refetch mints fresh ones; the ref stops a genuinely missing object from looping the panel.
  const photoRefetched = useRef(false);
  const refreshPhotos = useCallback(() => {
    if (photoRefetched.current) return;
    photoRefetched.current = true;
    reload();
  }, [reload]);
  useEffect(() => {
    photoRefetched.current = false;
  }, [tab]);

  /** Answer a report. The customer's own words and photos are never rewritten — only added to. */
  async function answer(iss, status) {
    // Put right: how (refund / replacement / neither) and why, from the list (Build List row 5).
    let how = null;
    if (status === 'RESOLVED') {
      how = await askRefundReason({
        message: 'How was this put right, and why?',
        okLabel: 'Next',
        complaint: true,
      });
      if (!how) return;
    }
    // Cancel must cancel. `prompt` returns null on Cancel and '' on OK-with-nothing, and the old
    // `|| undefined` flattened both to undefined — so a cancelled Decline fell straight through to
    // the POST and the complaint was declined anyway, with no reason attached.
    const answered = await promptAsk(
      status === 'RESOLVED'
        ? 'What did you do about it? (shown to the customer)'
        : 'Why are you declining it? (shown to the customer)',
      { maxLength: 400, okLabel: status === 'RESOLVED' ? 'Mark as put right' : 'Decline' },
    );
    if (answered === null) return;
    const resolution = answered.trim() || undefined;
    setBusy(iss.id);
    try {
      await api.post(`/admin/orders/${iss.order.id}/issues/${iss.id}`, {
        status,
        resolution,
        ...(how || {}),
      });
      toast(status === 'RESOLVED' ? 'Marked as put right' : 'Report declined');
      reload();
    } catch (e) {
      toast(e.message || 'Could not update the report', 'err');
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <ComplaintRules />
      <p className="muted" style={{ margin: '0 0 12px', fontSize: 13.5 }}>
        {!data
          ? '\u00a0'
          : openCount === 0
            ? 'No complaint is waiting on a decision.'
            : `${openCount} waiting on a decision.`}
      </p>

      <div className="hstack" style={{ gap: 6, marginBottom: 16, flexWrap: 'wrap' }}>
        {TABS.map((t) => (
          <button
            key={t.key || 'all'}
            className="daypill"
            onClick={() => setTab(t.key)}
            style={{
              width: 'auto',
              padding: '7px 14px',
              background: tab === t.key ? 'var(--leaf)' : 'rgba(14,27,20,0.05)',
              color: tab === t.key ? '#fff' : 'var(--ink-3)',
              fontSize: 13,
            }}
          >
            {t.label}
            {t.key === 'OPEN' && openCount > 0 ? ` · ${openCount}` : ''}
          </button>
        ))}
      </div>

      {error ? (
        <ErrorNote error={error} onRetry={reload} />
      ) : loading ? (
        <div className="glass card">
          <div className="skeleton" style={{ height: 200 }} />
        </div>
      ) : issues.length === 0 ? (
        <div className="glass card">
          <div className="empty">
            {tab === 'OPEN'
              ? 'No complaints waiting. Every report has been answered.'
              : 'Nothing here.'}
          </div>
        </div>
      ) : (
        <div className="vstack stagger" style={{ gap: 14 }}>
          {issues.map((iss) => (
            <ComplaintCard
              key={iss.id}
              iss={iss}
              onPhotoError={refreshPhotos}
              busy={busy === iss.id}
              onAnswer={(status) => answer(iss, status)}
            />
          ))}
        </div>
      )}
    </>
  );
}

function ComplaintCard({ iss, busy, onAnswer, onPhotoError }) {
  const o = iss.order || {};
  const open = iss.status === 'OPEN';
  return (
    <div
      className="glass card reveal"
      style={{ borderLeft: `3px solid ${open ? 'var(--tomato)' : 'var(--ink-3)'}` }}
    >
      <div className="hstack" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div className="hstack" style={{ gap: 12 }}>
          <div className="stat__icon" style={{ margin: 0 }}>
            <IconAlert size={20} />
          </div>
          <div>
            <div style={{ fontWeight: 600, fontSize: 16 }}>
              {titleCase(String(iss.reason || 'OTHER').replace(/_/g, ' '))}
            </div>
            {/* Everything needed to act without opening the order: who, where, which delivery. */}
            <div className="muted" style={{ fontSize: 12.5 }}>
              {[
                o.orderNumber,
                o.customerName,
                [o.community, o.block, o.flat && `Flat ${o.flat}`].filter(Boolean).join(' · '),
              ]
                .filter(Boolean)
                .join(' — ')}
            </div>
            <div className="muted" style={{ fontSize: 12 }}>
              {[
                o.deliveredAt ? `Delivered ${when(o.deliveredAt)}` : null,
                `Reported ${when(iss.createdAt)}`,
                o.totalPaise != null ? inr(o.totalPaise) : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
          </div>
        </div>
        <span className={`badge ${open ? 'st-CANCELLED' : 'st-CONFIRMED'}`}>
          <span className="badge__dot" />
          {open ? 'Waiting on you' : titleCase(iss.status)}
        </span>
      </div>

      {iss.note && <div style={{ fontSize: 14, marginTop: 12 }}>{iss.note}</div>}

      {iss.photos?.length > 0 && (
        <div className="hstack" style={{ gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
          {iss.photos.map((u) => (
            // Opens full size: a bruise or a short weight is often invisible in a thumbnail.
            <a key={u} href={safeHref(u)} target="_blank" rel="noreferrer">
              <img
                // A 104px square does not need a 1080x2400 photograph; the API resizes on the way
                // out. The anchor above still opens the full-size original.
                src={`${u}${u.includes('?') ? '&' : '?'}w=240`}
                alt="Reported problem"
                loading="lazy"
                // Photo links are signed and expire. A queue left open past the signature's life
                // showed broken thumbnails and said nothing; one refetch mints new links. Guarded
                // so a genuinely missing object cannot loop the panel.
                onError={onPhotoError}
                style={{
                  width: 104,
                  height: 104,
                  objectFit: 'cover',
                  borderRadius: 10,
                  border: '1px solid rgba(14,27,20,0.1)',
                }}
              />
            </a>
          ))}
        </div>
      )}

      {iss.resolution && (
        <div className="muted" style={{ fontSize: 13, marginTop: 10 }}>
          {iss.resolution}
        </div>
      )}

      {open && (
        <div className="hstack" style={{ gap: 8, marginTop: 14 }}>
          <button
            className="btn btn--primary btn--sm"
            disabled={busy}
            onClick={() => onAnswer('RESOLVED')}
          >
            Put right
          </button>
          <button
            className="btn btn--ghost btn--sm"
            disabled={busy}
            onClick={() => onAnswer('DECLINED')}
          >
            Decline
          </button>
        </div>
      )}
    </div>
  );
}
