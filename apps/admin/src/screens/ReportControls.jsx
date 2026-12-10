/**
 * The tracking brief's controls on the Friday report page — everything that used to be fixed in
 * code is created, edited, switched or deleted here:
 *
 *   Links & QR      saved /go links (counter QR, WhatsApp post, flyer) with their QR, scans and
 *                   installs; daily scan counts; which households arrived through an install link.
 *   Event switches  record all events or switch one off; delete a test event (in Events).
 *   Settings        the "how did you hear" and "where do you buy vegetables" answers, the
 *                   reminder's wording / preview / send now, the Home-screen nudges, the
 *                   neighbour-number referral and the ₹ rewards.
 *
 * API: /admin/growth/links, /admin/growth/link-scans, /admin/growth/install-sources,
 * /admin/events/:id, /admin/business/settings/:name, /admin/business/reminders/*,
 * /admin/growth/settings. Every change is audit-logged on the server.
 */
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import { confirmAsk, toast, useResource } from '../lib/useApi.js';
import { api } from '../lib/api.js';
import { viewOnlyNow } from '../lib/nav-access.js';
import { Drawer as UiDrawer, ErrorNote, Needed, TableSkeleton } from '../components/ui.jsx';
import { IconCopy, IconEdit, IconPlus, IconQr, IconTrash } from '../components/icons.jsx';
import { addDays } from '../components/business.jsx';
import { dateTime, shortDate } from '../lib/format.js';
import { RefundReasonsCard } from '../components/DeliverySettings.jsx';

/**
 * Drawers are portalled to <body>: the cards they open from are their own stacking layers, so a
 * drawer rendered inside one was painted under the cards that come after it.
 */
const Drawer = (props) => createPortal(<UiDrawer {...props} />, document.body);

export function Card({ title, children, hint = null, action = null }) {
  return (
    <div className="glass card reveal">
      {(title || action) && (
        <div
          className="card__head"
          style={{ justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}
        >
          <h2 className="card__title" style={{ fontSize: 15 }}>
            {title}
          </h2>
          {action}
        </div>
      )}
      {children}
      {hint && <p className="field__hint">{hint}</p>}
    </div>
  );
}

const Empty = ({ children }) => (
  <div className="empty" style={{ padding: '20px 12px' }}>
    {children}
  </div>
);

const Badge = ({ on, yes = 'On', no = 'Off' }) => (
  <span className={`badge ${on ? 'badge--located' : 'badge--unlocated'}`}>{on ? yes : no}</span>
);

async function call(fn, ok, done) {
  try {
    const r = await fn();
    if (ok) toast(ok);
    done?.(r);
    return r;
  } catch (e) {
    toast(e.message || 'Something went wrong.', 'err');
    return null;
  }
}

/**
 * One flag for a card's buttons: `run(fn)` holds them off until the request is back, so a second
 * click cannot send the same thing twice (a double click on "Save link" made two links).
 * @returns {[boolean, (fn: () => Promise<any>) => Promise<any>]}
 */
function useBusy() {
  const [busy, setBusy] = useState(false);
  const run = async (fn) => {
    if (busy) return null;
    setBusy(true);
    try {
      return await fn();
    } finally {
      setBusy(false);
    }
  };
  return [busy, run];
}

const SOURCES = ['counter', 'whatsapp', 'referral', 'resident_group', 'flyer', 'other'];
/** What a link tag may hold — the server's own rule: letters, digits, - and _. */
const tagChars = (v) => String(v).replace(/[^A-Za-z0-9_-]/g, '');

// ── Links & QR ──────────────────────────────────────────────────────────────

export function LinksTab({ week }) {
  return (
    <div className="vstack" style={{ gap: 16 }}>
      <TagLinks />
      <div className="grid-2 grid-2--even">
        <LinkScans week={week} />
        <InstallSources />
      </div>
    </div>
  );
}

function TagLinks() {
  const { data, error, reload } = useResource('/admin/growth/links');
  const [edit, setEdit] = useState(null);
  const [qr, setQr] = useState(null);
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  const links = data?.links || [];
  return (
    <Card
      title="Tagged links"
      hint="Each link opens fooducia.health/go. On Android it goes straight to Google Play and the app learns the tag on first open, so the stall, post or neighbour is credited without a code. Scans are anonymous daily counts; installs are households whose app arrived through the link."
      action={
        <button className="btn btn--primary" onClick={() => setEdit({ src: 'counter' })}>
          <IconPlus size={17} /> New link
        </button>
      }
    >
      {!data ? (
        <TableSkeleton rows={3} />
      ) : links.length === 0 ? (
        <Empty>No saved links yet. Make one per counter, WhatsApp post or flyer.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Name</th>
                <th>Link</th>
                <th style={{ textAlign: 'right' }}>Scans</th>
                <th style={{ textAlign: 'right' }}>Installs</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {links.map((l) => (
                <tr key={l.id} style={l.active === false ? { opacity: 0.55 } : undefined}>
                  <td>
                    {l.name}
                    <div className="muted" style={{ fontSize: 12 }}>
                      {l.active === false ? 'Paused · ' : ''}
                      {l.note || l.src}
                    </div>
                  </td>
                  <td className="mono" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>
                    {l.url}
                  </td>
                  <td style={{ textAlign: 'right' }} className="mono">
                    {l.scans}
                  </td>
                  <td style={{ textAlign: 'right' }} className="mono">
                    {l.installs}
                  </td>
                  <td className="row-actions-cell">
                    <div className="row-actions">
                      <button
                        className="icon-btn"
                        aria-label="Copy link"
                        title="Copy link"
                        onClick={() =>
                          navigator.clipboard?.writeText(l.url).then(() => toast('Link copied'))
                        }
                      >
                        <IconCopy size={15} />
                      </button>
                      <button
                        className="icon-btn"
                        aria-label="Show QR code"
                        title="Show QR code"
                        onClick={() => setQr(l)}
                      >
                        <IconQr size={15} />
                      </button>
                      <button
                        data-write
                        className="icon-btn"
                        aria-label="Edit link"
                        title="Edit link"
                        onClick={() => setEdit(l)}
                      >
                        <IconEdit size={15} />
                      </button>
                      <button
                        data-write
                        className="icon-btn icon-btn--danger"
                        aria-label="Delete link"
                        title="Delete link"
                        onClick={async () =>
                          (await confirmAsk(
                            `Delete “${l.name}”? Scans already counted stay in the report.`,
                          )) &&
                          call(() => api.del(`/admin/growth/links/${l.id}`), 'Link deleted', reload)
                        }
                      >
                        <IconTrash size={15} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {edit && (
        <LinkDrawer
          link={edit}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            reload();
          }}
        />
      )}
      {qr && <QrDrawer link={qr} onClose={() => setQr(null)} />}
    </Card>
  );
}

function LinkDrawer({ link, onClose, onSaved }) {
  const { data: comms } = useResource('/admin/communities');
  const { data: proms } = useResource('/admin/growth/promoters');
  const [f, setF] = useState({
    name: link.name || '',
    src: link.src || 'counter',
    p: link.p || '',
    c: link.c || '',
    r: link.r || '',
    note: link.note || '',
    active: link.active !== false,
  });
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const [busy, run] = useBusy();
  const body = {
    name: f.name.trim(),
    src: f.src.trim(),
    p: f.p.trim() || null,
    c: f.c.trim() || null,
    r: f.r.trim() || null,
    note: f.note.trim() || null,
    active: f.active,
  };
  // An existing link: Save stays off until something differs from what is on file.
  const dirty =
    !link.id ||
    body.name !== (link.name || '') ||
    body.src !== (link.src || 'counter') ||
    body.p !== (link.p || null) ||
    body.c !== (link.c || null) ||
    body.r !== (link.r || null) ||
    body.note !== (link.note || null) ||
    body.active !== (link.active !== false);
  const save = () =>
    run(() =>
      call(
        () =>
          link.id
            ? api.patch(`/admin/growth/links/${link.id}`, body)
            : api.post('/admin/growth/links', body),
        link.id ? 'Link saved' : 'Link created',
        onSaved,
      ),
    );
  return (
    <Drawer
      title={link.id ? 'Edit link' : 'New tagged link'}
      subtitle="Where the link will be shared, and who should be credited."
      onClose={onClose}
      footer={
        <div className="hstack" style={{ justifyContent: 'flex-end', width: '100%' }}>
          <button
            className="btn btn--primary"
            onClick={save}
            disabled={busy || f.name.trim().length < 2 || !dirty}
            title={
              f.name.trim().length < 2
                ? 'Give the link a name of at least 2 characters'
                : dirty
                  ? undefined
                  : 'Nothing was changed'
            }
          >
            {busy ? 'Saving…' : 'Save link'}
          </button>
        </div>
      }
    >
      <div className="vstack" style={{ gap: 12 }}>
        <label className="field">
          <span className="field__label">
            Name <Needed />
          </span>
          <input
            className="field__input"
            value={f.name}
            onChange={set('name')}
            placeholder="Aquantis gate counter"
            maxLength={80}
          />
        </label>
        <label className="field">
          <span className="field__label">Shared through</span>
          <select className="field__input" value={f.src} onChange={set('src')}>
            {[...new Set([...SOURCES, f.src])].map((s) => (
              <option key={s} value={s}>
                {s.replace('_', ' ')}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field__label">Promoter (optional)</span>
          <select className="field__input" value={f.p} onChange={set('p')}>
            <option value="">— none —</option>
            {(proms?.promoters || []).map((p) => (
              <option key={p.code} value={p.code}>
                {p.code} · {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field__label">Community (optional)</span>
          <select className="field__input" value={f.c} onChange={set('c')}>
            <option value="">— any —</option>
            {(comms?.communities || []).map((c) => {
              const slug = String(c.id).replace(/^com_/, '');
              return (
                <option key={c.id} value={slug}>
                  {c.name}
                </option>
              );
            })}
          </select>
        </label>
        <label className="field">
          <span className="field__label">Invite code (optional)</span>
          <input
            className="field__input mono"
            value={f.r}
            onChange={(e) => setF((x) => ({ ...x, r: tagChars(e.target.value) }))}
            placeholder="NBXXXXXX"
            maxLength={12}
          />
          <span className="field__hint">Letters, digits, - and _ only. Up to 12 characters.</span>
        </label>
        <label className="field">
          <span className="field__label">Note (optional)</span>
          <input className="field__input" value={f.note} onChange={set('note')} maxLength={200} />
        </label>
        <label className="hstack" style={{ gap: 8 }}>
          <input
            type="checkbox"
            checked={f.active}
            onChange={(e) => setF((x) => ({ ...x, active: e.target.checked }))}
          />
          <span>Active (untick to mark it paused in this list)</span>
        </label>
      </div>
    </Drawer>
  );
}

function QrDrawer({ link, onClose }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let live = true;
    QRCode.toDataURL(link.url, { width: 520, margin: 1 })
      .then((d) => live && setSrc(d))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [link.url]);
  return (
    <Drawer
      title={`QR · ${link.name}`}
      subtitle="Save or print it for the counter, poster or post."
      onClose={onClose}
    >
      <div className="vstack" style={{ gap: 12, alignItems: 'center' }}>
        {src ? (
          <img src={src} alt={`QR code for ${link.name}`} style={{ width: 260, height: 260 }} />
        ) : (
          <div className="skeleton" style={{ width: 260, height: 260 }} />
        )}
        <p className="mono" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>
          {link.url}
        </p>
        {src && (
          <a className="btn btn--primary" href={src} download={`fooducia-${link.id}.png`}>
            Download QR
          </a>
        )}
      </div>
    </Drawer>
  );
}

function LinkScans({ week }) {
  const { data, error, reload } = useResource(
    `/admin/growth/link-scans?from=${week}&to=${addDays(week, 6)}`,
  );
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  return (
    <Card
      title={`Scans this week${data ? ` · ${data.total}` : ''}`}
      hint="Opens of any /go link, per day and tag. No IP, device or cookie is kept. Delete a row to clear test scans."
    >
      {!data ? (
        <TableSkeleton rows={3} />
      ) : data.scans.length === 0 ? (
        <Empty>No scans this week.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Day</th>
                <th>Tag</th>
                <th style={{ textAlign: 'right' }}>Scans</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.scans.map((k) => (
                <tr key={k.id}>
                  <td>{shortDate(k.day)}</td>
                  <td className="mono" style={{ fontSize: 12 }}>
                    {[k.src, k.p, k.c].filter(Boolean).join(' · ')}
                  </td>
                  <td style={{ textAlign: 'right' }} className="mono">
                    {k.n}
                  </td>
                  <td className="row-actions-cell">
                    <div className="row-actions">
                      <button
                        data-write
                        className="icon-btn icon-btn--danger"
                        aria-label="Delete scan count"
                        title="Delete scan count"
                        onClick={async () =>
                          (await confirmAsk('Delete this scan count?')) &&
                          call(
                            () => api.del(`/admin/growth/link-scans/${encodeURIComponent(k.id)}`),
                            'Deleted',
                            reload,
                          )
                        }
                      >
                        <IconTrash size={15} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function InstallSources() {
  const { data, error, reload } = useResource('/admin/growth/install-sources');
  const [edit, setEdit] = useState(null);
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  return (
    <Card
      title="Installs from a link"
      hint="Households whose Android app arrived through a tagged link. Correct a wrong tag, or delete it to stop it crediting anyone."
    >
      {!data ? (
        <TableSkeleton rows={3} />
      ) : data.installs.length === 0 ? (
        <Empty>No installs through a link yet.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>When</th>
                <th>Household</th>
                <th>Tag</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.installs.map((i) => (
                <tr key={i.id}>
                  <td style={{ whiteSpace: 'nowrap' }}>{dateTime(i.at)}</td>
                  <td>
                    {i.customer?.name || '—'}
                    <div className="muted mono" style={{ fontSize: 12 }}>
                      {i.customer?.mobileMasked || 'deleted'}
                    </div>
                  </td>
                  <td className="mono" style={{ fontSize: 12 }}>
                    {[i.src, i.p, i.c, i.r].filter(Boolean).join(' · ')}
                  </td>
                  <td className="row-actions-cell">
                    <div className="row-actions">
                      <button
                        data-write
                        className="icon-btn"
                        aria-label="Correct tag"
                        title="Correct tag"
                        onClick={() => setEdit(i)}
                      >
                        <IconEdit size={15} />
                      </button>
                      <button
                        data-write
                        className="icon-btn icon-btn--danger"
                        aria-label="Delete install source"
                        title="Delete install source"
                        onClick={async () =>
                          (await confirmAsk(
                            'Remove this install source? The household stops being credited to it.',
                          )) &&
                          call(
                            () => api.del(`/admin/growth/install-sources/${i.id}`),
                            'Removed',
                            reload,
                          )
                        }
                      >
                        <IconTrash size={15} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {edit && (
        <InstallDrawer
          row={edit}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            reload();
          }}
        />
      )}
    </Card>
  );
}

function InstallDrawer({ row, onClose, onSaved }) {
  const [f, setF] = useState({
    src: row.src || '',
    p: row.p || '',
    c: row.c || '',
    r: row.r || '',
  });
  // Only what the server accepts in a tag can be typed, so nobody learns the rule from an error.
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: tagChars(e.target.value) }));
  const [busy, run] = useBusy();
  const dirty = ['src', 'p', 'c', 'r'].some((k) => f[k] !== (row[k] || ''));
  return (
    <Drawer
      title="Correct an install source"
      onClose={onClose}
      footer={
        <div className="hstack" style={{ justifyContent: 'flex-end', width: '100%' }}>
          <button
            className="btn btn--primary"
            disabled={busy || !dirty}
            title={dirty ? undefined : 'Nothing was changed'}
            onClick={() =>
              run(() =>
                call(
                  () => api.patch(`/admin/growth/install-sources/${row.id}`, f),
                  'Saved',
                  onSaved,
                ),
              )
            }
          >
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      }
    >
      <div className="vstack" style={{ gap: 12 }}>
        <p className="field__hint" style={{ margin: 0 }}>
          Each box takes letters, digits, - and _ only, up to 40 characters. “Community” is the
          short tag from the link (the part after c=), not the community’s full name.
        </p>
        {[
          ['src', 'Shared through'],
          ['p', 'Promoter code'],
          ['c', 'Community'],
          ['r', 'Invite code'],
        ].map(([k, label]) => (
          <label key={k} className="field">
            <span className="field__label">{label}</span>
            <input className="field__input mono" value={f[k]} onChange={set(k)} maxLength={40} />
          </label>
        ))}
      </div>
    </Drawer>
  );
}

// ── event switches + delete ─────────────────────────────────────────────────

export function EventSwitches({ names, onChanged }) {
  const { data, error, reload } = useResource('/admin/business/settings/tracking');
  const [busy, run] = useBusy();
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!data) return null;
  const s = data.settings;
  const off = new Set(s.disabledEvents || []);
  // The switches are off while one change is being saved: each click sends the whole list, so a
  // second click made from the old list used to undo the first.
  const save = (body) =>
    run(() =>
      call(
        () => api.put('/admin/business/settings/tracking', body),
        'Saved',
        () => {
          reload();
          onChanged?.();
        },
      ),
    );
  return (
    <Card
      title="What is recorded"
      hint="Switch an event off and it is no longer recorded from now on; what is already recorded stays. Switching tracking off stops every event (the Friday report then has nothing new to count)."
      action={
        <button
          data-write
          className={`btn ${s.enabled === false ? 'btn--primary' : ''}`}
          disabled={busy}
          onClick={async () =>
            (s.enabled === false || (await confirmAsk('Stop recording all tracking events?'))) &&
            save({ enabled: s.enabled === false })
          }
        >
          {s.enabled === false ? 'Turn tracking on' : 'Turn all tracking off'}
        </button>
      }
    >
      <div className="vstack" style={{ gap: 8 }}>
        {s.enabled === false && <Badge on={false} no="All tracking is off" />}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))',
            gap: 8,
          }}
        >
          {names.map((n) => (
            <label key={n} className="hstack" style={{ gap: 8, fontSize: 13 }}>
              <input
                type="checkbox"
                checked={!off.has(n)}
                disabled={viewOnlyNow() || s.enabled === false || busy}
                onChange={(e) => {
                  const next = new Set(off);
                  if (e.target.checked) next.delete(n);
                  else next.add(n);
                  save({ disabledEvents: [...next] });
                }}
              />
              <span className="mono">{n}</span>
            </label>
          ))}
        </div>
      </div>
    </Card>
  );
}

export const deleteEvent = async (e, done) =>
  (await confirmAsk(`Delete this ${e.name} event? Use this for test traffic only.`)) &&
  call(() => api.del(`/admin/events/${e.id}`), 'Event deleted', done);

// ── settings: source question, reminder, nudges, referrals ───────────────────

export function MoreSettings() {
  const sq = useResource('/admin/business/settings/sourceQuestion');
  const rem = useResource('/admin/business/settings/cutoffReminders');
  const tb = useResource('/admin/business/settings/tomorrowBasket');
  const nud = useResource('/admin/business/settings/appNudges');
  const gro = useResource('/admin/growth/settings');
  const cur = useResource('/admin/business/settings/currentSource');
  const wb = useResource('/admin/business/settings/winBack');
  // A settings document that failed to load used to leave this half of the page a skeleton for ever.
  const failed = [sq, rem, tb, nud, gro, cur, wb].filter((r) => r.error);
  if (failed.length)
    return <ErrorNote error={failed[0].error} onRetry={() => failed.forEach((r) => r.reload())} />;
  if (!sq.data || !rem.data || !tb.data || !nud.data || !gro.data || !cur.data || !wb.data)
    return <TableSkeleton rows={6} />;
  return (
    <>
      <CutoffReminders
        key={JSON.stringify(rem.data.settings)}
        s={rem.data.settings}
        onSaved={rem.reload}
      />
      <div className="grid-2 grid-2--even">
        <ReminderTest s={rem.data.settings} onSaved={rem.reload} />
        <WinBack s={wb.data.settings} onSaved={wb.reload} />
      </div>
      <div className="grid-2 grid-2--even">
        <SourceQuestion s={sq.data.settings} onSaved={sq.reload} />
        <TomorrowBasket s={tb.data.settings} onSaved={tb.reload} />
      </div>
      <div className="grid-2 grid-2--even">
        <Nudges s={nud.data.settings} onSaved={nud.reload} />
        <Referrals s={gro.data.settings} onSaved={gro.reload} />
      </div>
      <div className="grid-2 grid-2--even">
        <CurrentSourceQuestion s={cur.data.settings} onSaved={cur.reload} />
        {/* Customers' own words: kept from the View only login, like support tickets. */}
        {viewOnlyNow() ? null : <CurrentSourceAnswers />}
      </div>
      {/* Build List row 5: the reasons asked whenever money or a replacement goes back. */}
      <RefundReasonsCard />
    </>
  );
}

const putSettings = (name, body, done) =>
  call(() => api.put(`/admin/business/settings/${name}`, body), 'Saved', done);

/**
 * WP-9: the reminder test. A = the 1, 5 and 8 PM reminders and the 8:30 PM WhatsApp; B = one
 * reminder the evening before each chosen morning, plus the 8:30 PM WhatsApp only if the basket
 * is not confirmed. New households alternate A, B once it starts; one switch moves all to a winner.
 */
function ReminderTest({ s, onSaved }) {
  const [saving, run] = useBusy();
  const set = async (body, ask) =>
    (!ask || (await confirmAsk(ask))) && run(() => putSettings('cutoffReminders', body, onSaved));
  const started = s.abTestStartedAt
    ? new Date(s.abTestStartedAt).toLocaleDateString('en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : null;
  return (
    <Card
      title="Reminder test (A / B)"
      hint="A: reminders at 1, 5 and 8 PM, and WhatsApp at 8:30 PM if nothing was ordered or opened. B: one reminder the evening before each chosen morning, and WhatsApp at 8:30 PM only if the basket is not confirmed. Only households that join after the start take part; they alternate A, B. Results: Insights → Routine."
    >
      <div className="vstack" style={{ gap: 10, fontSize: 14 }}>
        <div>
          {s.abWinner ? (
            <b>Everyone is on design {s.abWinner}.</b>
          ) : s.abTestEnabled ? (
            <b>Running since {started}.</b>
          ) : (
            <b>Not running — everyone gets design A.</b>
          )}
        </div>
        <div className="hstack" style={{ gap: 8, flexWrap: 'wrap' }}>
          {!s.abWinner && (
            <button
              className={`btn ${s.abTestEnabled ? '' : 'btn--primary'}`}
              disabled={viewOnlyNow() || saving}
              onClick={() =>
                s.abTestEnabled
                  ? set({ abTestEnabled: false }, 'Stop the test? Everyone goes back to design A.')
                  : set(
                      { abTestEnabled: true },
                      'Start the reminder test? Households that join from now on alternate between design A and design B.',
                    )
              }
            >
              {s.abTestEnabled ? 'Stop the test' : 'Start the test'}
            </button>
          )}
          {['A', 'B'].map((k) =>
            s.abWinner === k ? null : (
              <button
                key={k}
                className="btn"
                disabled={viewOnlyNow() || saving}
                onClick={() =>
                  set({ abWinner: k }, `Move every household to design ${k}? This ends the test.`)
                }
              >
                Everyone on {k}
              </button>
            ),
          )}
          {s.abWinner && (
            <button
              className="btn"
              disabled={viewOnlyNow() || saving}
              onClick={() =>
                set({ abWinner: null }, 'Undo the winner? The test settings come back.')
              }
            >
              Undo
            </button>
          )}
        </div>
        <label className="hstack" style={{ gap: 8 }}>
          <input
            type="checkbox"
            checked={s.designBLastCall !== false}
            disabled={viewOnlyNow() || saving}
            onChange={(e) => set({ designBLastCall: e.target.checked })}
          />
          <span>Design B includes the 8:30 PM WhatsApp last call</span>
        </label>
      </div>
    </Card>
  );
}

/** WP-9: win-back — day 7 in-app, day 14 WhatsApp (template needed), nothing after day 30. */
function WinBack({ s, onSaved }) {
  const [saving, run] = useBusy();
  const [title, setTitle] = useState(s.day7Title || '');
  const [body, setBody] = useState(s.day7Body || '');
  const save = (patch) => run(() => putSettings('winBack', patch, onSaved));
  const edited = title.trim() !== s.day7Title || body.trim() !== s.day7Body;
  return (
    <Card
      title="Win-back"
      hint="For households whose last delivery was a while ago and who have nothing ordered. Day 7: one app notification. Day 14: one WhatsApp with their last basket — only with the approved template and their WhatsApp opt-in. Nothing after day 30. Muted households are left alone."
    >
      <div className="vstack" style={{ gap: 10, fontSize: 14 }}>
        <label className="hstack" style={{ gap: 8 }}>
          <input
            type="checkbox"
            checked={s.enabled !== false}
            disabled={viewOnlyNow() || saving}
            onChange={(e) => save({ enabled: e.target.checked })}
          />
          <span>Win-back on (sends at {s.time || '11:00'})</span>
        </label>
        <label className="hstack" style={{ gap: 8 }}>
          <input
            type="checkbox"
            checked={s.day7Push !== false}
            disabled={viewOnlyNow() || saving}
            onChange={(e) => save({ day7Push: e.target.checked })}
          />
          <span>Day 7 app notification</span>
        </label>
        <label className="hstack" style={{ gap: 8 }}>
          <input
            type="checkbox"
            checked={s.day14WhatsApp !== false}
            disabled={viewOnlyNow() || saving}
            onChange={(e) => save({ day14WhatsApp: e.target.checked })}
          />
          <span>Day 14 WhatsApp</span>
        </label>
        <label className="field">
          <span className="field__label">Day 7 title</span>
          <input
            className="field__input"
            value={title}
            maxLength={60}
            disabled={viewOnlyNow()}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label className="field">
          <span className="field__label">Day 7 message</span>
          <textarea
            className="field__input"
            rows={2}
            value={body}
            maxLength={200}
            disabled={viewOnlyNow()}
            onChange={(e) => setBody(e.target.value)}
          />
        </label>
        <div className="hstack" style={{ justifyContent: 'flex-end' }}>
          <button
            className="btn btn--primary"
            disabled={
              viewOnlyNow() ||
              saving ||
              !edited ||
              title.trim().length < 3 ||
              body.trim().length < 3
            }
            onClick={() => save({ day7Title: title.trim(), day7Body: body.trim() })}
          >
            {saving ? 'Saving…' : 'Save wording'}
          </button>
        </div>
      </div>
    </Card>
  );
}

function SourceQuestion({ s, onSaved }) {
  return (
    <AnswerList
      name="sourceQuestion"
      s={s}
      onSaved={onSaved}
      title="“How did you hear about Fooducia?”"
      hint="The answers the app offers at the first order, in this order. Reports group by the key, so an answer that has been used is switched off rather than deleted. New answers get a key like FLYER."
      flag="required"
      flagOn={['Make it optional', 'Required before the first order']}
      flagOff={['Make it required', 'Optional']}
      note="The five built-in answers are translated into Hindi and Telugu in the app; a new answer shows as typed here."
    />
  );
}

/**
 * Every answer to "Where do you buy vegetables today?" so far: counts by answer, then the newest
 * answers with what customers typed after "Somewhere else". Community and date only, no name or
 * number; a customer's own answer is on their page in Customers.
 */
function CurrentSourceAnswers() {
  const r = useResource('/admin/business/current-source/answers');
  if (r.error) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <TableSkeleton rows={4} />;
  const { total, counts, recent } = r.data;
  return (
    <Card
      title={`Answers so far (${total})`}
      hint="Newest first. “Somewhere else” shows what the customer typed, if they did. Their words are erased when they delete their account; the count stays."
      action={
        <button className="btn btn--ghost btn--sm" onClick={r.reload}>
          Refresh
        </button>
      }
    >
      {!total ? (
        <Empty>Nobody has answered yet.</Empty>
      ) : (
        <>
          <div className="hstack" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
            {counts.map((c) => (
              <span key={c.key} className="badge">
                {c.key} · <span className="mono">{c.n}</span>
              </span>
            ))}
          </div>
          <div className="table-wrap" style={{ maxHeight: 360, overflow: 'auto' }}>
            <table className="data">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Community</th>
                  <th>Answer</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((x, i) => (
                  <tr key={`${x.at}-${i}`}>
                    <td className="mono" style={{ whiteSpace: 'nowrap' }}>
                      {dateTime(x.at)}
                    </td>
                    <td>{x.community || '—'}</td>
                    <td>
                      {x.label}
                      {x.otherText ? (
                        <div className="muted" style={{ fontSize: 13 }}>
                          “{x.otherText}”
                        </div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Card>
  );
}

/** Build List row 25: "Where do you buy vegetables today?" — on/off and its answers. */
function CurrentSourceQuestion({ s, onSaved }) {
  return (
    <AnswerList
      name="currentSource"
      s={s}
      onSaved={onSaved}
      title="“Where do you buy vegetables today?”"
      hint="Asked once, as a one-tap pop-up, right after a customer joins their community; they can close it. The Friday report shows second orders within 30 days by this answer. Used answers are switched off rather than deleted."
      flag="enabled"
      flagOn={['Stop asking', 'Asked after sign-up']}
      flagOff={['Start asking', 'Not asked']}
      note="The four built-in answers are translated into Hindi and Telugu in the app; a new answer shows as typed here."
    />
  );
}

/**
 * An admin-editable list of answers for a one-tap question, with one on/off flag.
 * @param {{ name: string, s: any, onSaved: () => void, title: string, hint: string, flag: string, flagOn: [string, string], flagOff: [string, string], note: string }} props
 */
function AnswerList({ name, s, onSaved, title, hint, flag, flagOn, flagOff, note }) {
  const [opts, setOpts] = useState(() =>
    s.options.map((o) => ({ ...o, enabled: o.enabled !== false, saved: true, rid: o.key })),
  );
  const update = (i, patch) => setOpts((l) => l.map((o, j) => (j === i ? { ...o, ...patch } : o)));
  const move = (i, d) =>
    setOpts((l) => {
      const n = [...l];
      const [x] = n.splice(i, 1);
      n.splice(Math.max(0, Math.min(n.length, i + d)), 0, x);
      return n;
    });
  const [busy, run] = useBusy();
  const on = s[flag] !== false;
  const options = opts.map(({ key, label, enabled }) => ({ key, label: label.trim(), enabled }));
  // Save stays off while the list is exactly what is on file (same answers, wording, order).
  const same =
    JSON.stringify(options) ===
    JSON.stringify(
      s.options.map((o) => ({ key: o.key, label: o.label, enabled: o.enabled !== false })),
    );
  // The server's own rules for an answer, checked here first and said in plain words.
  const problem = () => {
    const badKey = options.find((o) => !/^[A-Z][A-Z0-9_]{1,19}$/.test(o.key));
    if (badKey)
      return `Answer key “${badKey.key || '(empty)'}” will not do: 2 to 20 capital letters, digits or _, starting with a letter.`;
    const twice = options.find((o, i) => options.findIndex((x) => x.key === o.key) !== i);
    if (twice) return `Two answers share the key ${twice.key}.`;
    const badLabel = options.find((o) => o.label.length < 2 || o.label.length > 60);
    if (badLabel) return `The answer for ${badLabel.key} needs wording of 2 to 60 characters.`;
    if (!options.some((o) => o.enabled)) return 'Keep at least one answer switched on.';
    return null;
  };
  const save = () => {
    const why = problem();
    if (why) return toast(why, 'err');
    return run(() =>
      putSettings(name, { options }, () => {
        // Now on file: a saved answer's key is fixed and it can no longer be deleted, only hidden.
        setOpts((l) => l.map((o) => ({ ...o, saved: true })));
        onSaved();
      }),
    );
  };
  return (
    <Card
      title={title}
      hint={hint}
      action={
        <button
          data-write
          className={`btn ${on ? '' : 'btn--primary'}`}
          disabled={busy}
          onClick={() => run(() => putSettings(name, { [flag]: !on }, onSaved))}
        >
          {on ? flagOn[0] : flagOff[0]}
        </button>
      }
    >
      <div className="vstack" style={{ gap: 8 }}>
        <Badge on={on} yes={flagOn[1]} no={flagOff[1]} />
        {opts.map((o, i) => (
          <div key={o.rid} className="hstack" style={{ gap: 6, flexWrap: 'wrap' }}>
            <input
              className="field__input mono"
              style={{ width: 210 }}
              value={o.key}
              disabled={viewOnlyNow() || o.saved}
              onChange={(e) =>
                update(i, {
                  key: e.target.value
                    .toUpperCase()
                    .replace(/[^A-Z0-9_]/g, '')
                    .slice(0, 20),
                })
              }
              aria-label="Answer key"
            />
            <input
              disabled={viewOnlyNow()}
              className="field__input"
              style={{ flex: 1, minWidth: 160 }}
              value={o.label}
              maxLength={60}
              onChange={(e) => update(i, { label: e.target.value })}
              aria-label="Answer shown to customers"
            />
            <label className="hstack" style={{ gap: 4, fontSize: 13 }}>
              <input
                disabled={viewOnlyNow()}
                type="checkbox"
                checked={o.enabled}
                onChange={(e) => update(i, { enabled: e.target.checked })}
              />
              shown
            </label>
            <button
              data-write
              className="btn btn--ghost btn--sm"
              aria-label="Move up"
              onClick={() => move(i, -1)}
            >
              ↑
            </button>
            <button
              data-write
              className="btn btn--ghost btn--sm"
              aria-label="Move down"
              onClick={() => move(i, 1)}
            >
              ↓
            </button>
            {!o.saved && (
              <button
                data-write
                className="btn btn--ghost btn--sm"
                aria-label="Remove answer"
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
            disabled={opts.length >= 12}
            onClick={() =>
              setOpts((l) => [
                ...l,
                { key: '', label: '', enabled: true, saved: false, rid: `new-${Date.now()}` },
              ])
            }
          >
            <IconPlus size={16} /> Add an answer
          </button>
          <button
            className="btn btn--primary"
            onClick={save}
            disabled={busy || same}
            title={same ? 'Nothing was changed' : undefined}
          >
            {busy ? 'Saving…' : 'Save answers'}
          </button>
        </div>
        <p className="field__hint" style={{ margin: 0 }}>
          Key: 2 to 20 capital letters, digits or _, starting with a letter. Wording: 2 to 60
          characters. Up to 12 answers.
        </p>
        <p className="field__hint" style={{ margin: 0 }}>
          {note}
        </p>
      </div>
    </Card>
  );
}

const SLOT_NAMES = { lunch: 'Lunch', tea: 'Evening snack', evening: 'Before dinner' };
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Cut-off reminders (Build List row 22): three app notifications a day — lunch, evening snack,
 * before dinner — each with its own switch, time and wording; the limits that keep them polite;
 * and the WhatsApp last call. "Send now" sends one slot's SAVED wording and counts as that slot's
 * reminder for today.
 */
function CutoffReminders({ s, onSaved }) {
  const prev = useResource('/admin/business/reminders/preview');
  const [slots, setSlots] = useState(() => s.slots.map((x) => ({ ...x })));
  const [lim, setLim] = useState({
    maxPerDay: String(s.maxPerDay),
    quietFrom: s.quietFrom,
    quietTo: s.quietTo,
    ignoredDays: String(s.ignoredDays),
    lastOnlySlot: s.lastOnlySlot,
    whatsappTime: s.whatsappTime,
    whatsappMaxPerWeek: String(s.whatsappMaxPerWeek),
  });
  const [saving, run] = useBusy();
  const [sending, setSending] = useState('');
  const edit = (i, patch) => setSlots((l) => l.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const clean = slots.map((x) => ({
    key: x.key,
    enabled: !!x.enabled,
    time: x.time,
    title: String(x.title).trim(),
    body: String(x.body).trim(),
  }));
  const slotsEdited = JSON.stringify(clean) !== JSON.stringify(s.slots);
  const limits = {
    maxPerDay: Number(lim.maxPerDay),
    quietFrom: lim.quietFrom,
    quietTo: lim.quietTo,
    ignoredDays: Number(lim.ignoredDays),
    lastOnlySlot: lim.lastOnlySlot,
    whatsappTime: lim.whatsappTime,
    whatsappMaxPerWeek: Number(lim.whatsappMaxPerWeek),
  };
  const limitsEdited = Object.keys(limits).some((k) => limits[k] !== s[k]);
  // The server's own limits, said with the name of the box.
  const slotProblem = () => {
    for (const x of clean) {
      const n = SLOT_NAMES[x.key];
      if (!HHMM.test(x.time || '')) return `${n}: pick the time to send at.`;
      if (x.title.length < 3 || x.title.length > 60)
        return `${n}: the title needs 3 to 60 characters.`;
      if (x.body.length < 3 || x.body.length > 200)
        return `${n}: the message needs 3 to 200 characters.`;
    }
    return null;
  };
  const limitProblem = () => {
    const whole = (v, a, b) => Number.isInteger(v) && v >= a && v <= b;
    if (!whole(limits.maxPerDay, 1, 10))
      return '“At most a day” must be a whole number from 1 to 10.';
    if (!whole(limits.ignoredDays, 0, 30))
      return '“Ignored days” must be a whole number from 0 to 30.';
    if (!whole(limits.whatsappMaxPerWeek, 0, 7))
      return '“WhatsApp at most a week” must be a whole number from 0 to 7.';
    if (![limits.quietFrom, limits.quietTo, limits.whatsappTime].every((t) => HHMM.test(t || '')))
      return 'Pick every time (quiet hours and WhatsApp).';
    return null;
  };
  const saveSlots = () => {
    const why = slotProblem();
    if (why) return toast(why, 'err');
    return run(() => putSettings('cutoffReminders', { slots: clean }, onSaved));
  };
  const saveLimits = () => {
    const why = limitProblem();
    if (why) return toast(why, 'err');
    return run(() => putSettings('cutoffReminders', limits, onSaved));
  };
  const sendNow = async (x) => {
    if (slotsEdited)
      return toast('Save the reminders first — “Send now” sends the saved wording.', 'err');
    if (
      !(await confirmAsk(
        `Send “${x.title}” now to ${prev.data?.reach ?? 'every eligible'} household(s)? It counts as today’s ${SLOT_NAMES[x.key].toLowerCase()} reminder.`,
      ))
    )
      return;
    setSending(x.key);
    await call(
      () => api.post('/admin/business/reminders/send-now', { slot: x.key }),
      null,
      (r) => {
        toast(`Sent to ${r.sent} household(s)`);
        prev.reload();
      },
    );
    setSending('');
  };
  const sentToday = prev.data?.sentToday || {};
  return (
    <Card
      title="Cut-off reminders"
      hint="App notifications to households with notifications on, no order for tomorrow and reminders not muted in their Profile. They stop for the day once a household orders. The meal planner’s own evening prompts are set on the phone and are not counted in the daily limit."
      action={
        <button
          data-write
          className={`btn ${s.enabled ? '' : 'btn--primary'}`}
          disabled={saving}
          onClick={() =>
            run(() => putSettings('cutoffReminders', { enabled: !s.enabled }, onSaved))
          }
        >
          {s.enabled ? 'Switch all off' : 'Switch on'}
        </button>
      }
    >
      <div className="vstack" style={{ gap: 14 }}>
        <Badge
          on={s.enabled}
          yes={`On — ${
            s.slots
              .filter((x) => x.enabled)
              .map((x) => x.time)
              .join(', ') || 'no slot switched on'
          } IST`}
        />
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
            gap: 12,
          }}
        >
          {slots.map((x, i) => (
            <div
              key={x.key}
              className="glass vstack"
              style={{ padding: 12, borderRadius: 14, gap: 8 }}
            >
              <label className="hstack" style={{ gap: 8 }}>
                <input
                  type="checkbox"
                  checked={!!x.enabled}
                  disabled={viewOnlyNow()}
                  onChange={(e) => edit(i, { enabled: e.target.checked })}
                />
                <b>{SLOT_NAMES[x.key]}</b>
              </label>
              <label className="field">
                <span className="field__label">Send at (IST)</span>
                <input
                  disabled={viewOnlyNow()}
                  type="time"
                  className="field__input"
                  value={x.time}
                  onChange={(e) => edit(i, { time: e.target.value })}
                />
              </label>
              <label className="field">
                <span className="field__label">Title</span>
                <input
                  disabled={viewOnlyNow()}
                  className="field__input"
                  maxLength={60}
                  value={x.title}
                  onChange={(e) => edit(i, { title: e.target.value })}
                />
                <span className="field__hint">{x.title.length} of 60 · at least 3</span>
              </label>
              <label className="field">
                <span className="field__label">Message</span>
                <textarea
                  disabled={viewOnlyNow()}
                  className="field__input"
                  rows={2}
                  maxLength={200}
                  value={x.body}
                  onChange={(e) => edit(i, { body: e.target.value })}
                />
                <span className="field__hint">{x.body.length} of 200 · at least 3</span>
              </label>
              <div className="hstack" style={{ justifyContent: 'space-between', gap: 8 }}>
                <span className="muted" style={{ fontSize: 12 }}>
                  {sentToday[x.key] ? 'Sent today' : 'Not sent today yet'}
                </span>
                <button
                  data-write
                  className="btn btn--sm"
                  disabled={!!sending || !!sentToday[x.key]}
                  onClick={() => sendNow(x)}
                >
                  {sending === x.key ? 'Sending…' : 'Send now'}
                </button>
              </div>
            </div>
          ))}
        </div>
        {prev.data && (
          <div className="muted" style={{ fontSize: 12.5 }}>
            Right now a reminder would reach {prev.data.reach} household(s);{' '}
            {prev.data.alreadyOrdered} already ordered for {shortDate(prev.data.forDate)};{' '}
            {prev.data.muted} muted reminders.
          </div>
        )}
        <div className="hstack" style={{ justifyContent: 'flex-end' }}>
          <button
            className="btn btn--primary"
            onClick={saveSlots}
            disabled={saving || !slotsEdited}
            title={slotsEdited ? undefined : 'Nothing was changed'}
          >
            {saving ? 'Saving…' : 'Save reminders'}
          </button>
        </div>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))',
            gap: 12,
          }}
        >
          <label className="field">
            <span className="field__label">At most a day (per household)</span>
            <input
              disabled={viewOnlyNow()}
              type="number"
              min="1"
              max="10"
              className="field__input"
              value={lim.maxPerDay}
              onChange={(e) => setLim((l) => ({ ...l, maxPerDay: e.target.value }))}
            />
          </label>
          <label className="field">
            <span className="field__label">Quiet from</span>
            <input
              disabled={viewOnlyNow()}
              type="time"
              className="field__input"
              value={lim.quietFrom}
              onChange={(e) => setLim((l) => ({ ...l, quietFrom: e.target.value }))}
            />
          </label>
          <label className="field">
            <span className="field__label">Quiet until</span>
            <input
              disabled={viewOnlyNow()}
              type="time"
              className="field__input"
              value={lim.quietTo}
              onChange={(e) => setLim((l) => ({ ...l, quietTo: e.target.value }))}
            />
          </label>
          <label className="field">
            <span className="field__label">After this many ignored days…</span>
            <input
              disabled={viewOnlyNow()}
              type="number"
              min="0"
              max="30"
              className="field__input"
              value={lim.ignoredDays}
              onChange={(e) => setLim((l) => ({ ...l, ignoredDays: e.target.value }))}
            />
            <span className="field__hint">0 switches this rule off</span>
          </label>
          <label className="field">
            <span className="field__label">…send only</span>
            <select
              disabled={viewOnlyNow()}
              className="field__input"
              value={lim.lastOnlySlot}
              onChange={(e) => setLim((l) => ({ ...l, lastOnlySlot: e.target.value }))}
            >
              {Object.entries(SLOT_NAMES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field__label">WhatsApp last call at</span>
            <input
              disabled={viewOnlyNow()}
              type="time"
              className="field__input"
              value={lim.whatsappTime}
              onChange={(e) => setLim((l) => ({ ...l, whatsappTime: e.target.value }))}
            />
          </label>
          <label className="field">
            <span className="field__label">WhatsApp at most a week</span>
            <input
              disabled={viewOnlyNow()}
              type="number"
              min="0"
              max="7"
              className="field__input"
              value={lim.whatsappMaxPerWeek}
              onChange={(e) => setLim((l) => ({ ...l, whatsappMaxPerWeek: e.target.value }))}
            />
          </label>
        </div>
        <div className="hstack" style={{ gap: 16, flexWrap: 'wrap' }}>
          <label className="hstack" style={{ gap: 8 }}>
            <input
              type="checkbox"
              checked={s.whatsappEnabled !== false}
              disabled={viewOnlyNow() || saving}
              onChange={(e) =>
                run(() =>
                  putSettings('cutoffReminders', { whatsappEnabled: e.target.checked }, onSaved),
                )
              }
            />
            <span>WhatsApp last call</span>
          </label>
          <label className="hstack" style={{ gap: 8 }}>
            <input
              type="checkbox"
              checked={s.includeOffer !== false}
              disabled={viewOnlyNow() || saving}
              onChange={(e) =>
                run(() =>
                  putSettings('cutoffReminders', { includeOffer: e.target.checked }, onSaved),
                )
              }
            />
            <span>Add the second-order offer to reminders (households that have it)</span>
          </label>
        </div>
        {prev.data && !prev.data.whatsappReady && (
          <p className="field__hint" style={{ margin: 0 }}>
            WhatsApp is not sending yet: it needs the approved template set on the server and the
            customer’s WhatsApp opt-in. Until both exist, only app notifications go.
          </p>
        )}
        <div className="hstack" style={{ justifyContent: 'flex-end' }}>
          <button
            className="btn btn--primary"
            onClick={saveLimits}
            disabled={saving || !limitsEdited}
            title={limitsEdited ? undefined : 'Nothing was changed'}
          >
            {saving ? 'Saving…' : 'Save limits'}
          </button>
        </div>
      </div>
    </Card>
  );
}

/** "Your days" — tomorrow's basket (Build List row 9). */
function TomorrowBasket({ s, onSaved }) {
  const [time, setTime] = useState(s.pushTime);
  const [busy, run] = useBusy();
  const put = (body) => run(() => putSettings('tomorrowBasket', body, onSaved));
  const same = time === s.pushTime;
  return (
    <Card
      title="Tomorrow’s basket"
      hint="When a household opens an empty basket (or from a small Home card) the app offers: same as last week’s same day, same as the last order, or choose my own. Choosing fills the basket to edit; nothing is ordered without checkout. Customers can switch it off, and back on in Profile."
    >
      <div className="vstack" style={{ gap: 12 }}>
        <label className="hstack" style={{ gap: 8 }}>
          <input
            type="checkbox"
            checked={s.enabled !== false}
            disabled={viewOnlyNow() || busy}
            onChange={(e) => put({ enabled: e.target.checked })}
          />
          <span>Offer it in the app</span>
        </label>
        <label className="hstack" style={{ gap: 8 }}>
          <input
            type="checkbox"
            checked={s.homeCard !== false}
            disabled={viewOnlyNow() || busy}
            onChange={(e) => put({ homeCard: e.target.checked })}
          />
          <span>Small card on Home</span>
        </label>
        <label className="hstack" style={{ gap: 8 }}>
          <input
            type="checkbox"
            checked={!!s.pushEnabled}
            disabled={viewOnlyNow() || busy}
            onChange={(e) => put({ pushEnabled: e.target.checked })}
          />
          <span>Evening notification “Tomorrow’s basket is ready: ₹X”</span>
        </label>
        <label className="field">
          <span className="field__label">Send it at (IST)</span>
          <div className="hstack" style={{ gap: 8 }}>
            <input
              disabled={viewOnlyNow()}
              type="time"
              className="field__input"
              value={time}
              onChange={(e) => setTime(e.target.value)}
            />
            <button
              data-write
              className="btn"
              disabled={busy || same || !HHMM.test(time || '')}
              onClick={() => put({ pushTime: time })}
            >
              Save
            </button>
          </div>
          <span className="field__hint">
            Counts toward the cut-off reminders’ daily limit, and never in quiet hours.
          </span>
        </label>
      </div>
    </Card>
  );
}

function Nudges({ s, onSaved }) {
  const [hours, setHours] = useState(s.countdownHours);
  const [busy, run] = useBusy();
  const same = String(hours) !== '' && Number(hours) === Number(s.countdownHours);
  const saveHours = () => {
    const n = Number(hours);
    // The server's own range for this number.
    if (String(hours) === '' || !Number.isInteger(n) || n < 1 || n > 24)
      return toast('The countdown hours must be a whole number from 1 to 24.', 'err');
    return run(() => putSettings('appNudges', { countdownHours: n }, onSaved));
  };
  return (
    <Card
      title="Home screen nudges"
      hint="What the app shows on Home. The countdown appears only while tomorrow morning’s window is open and closes within the hours set. Repeat basket appears after a delivered order when nothing else is on its way."
    >
      <div className="vstack" style={{ gap: 12 }}>
        <label className="hstack" style={{ gap: 8 }}>
          <input
            type="checkbox"
            checked={!!s.countdown}
            disabled={viewOnlyNow() || busy}
            onChange={(e) =>
              run(() => putSettings('appNudges', { countdown: e.target.checked }, onSaved))
            }
          />
          <span>Cut-off countdown (“Order in 2h 15m for tomorrow morning”)</span>
        </label>
        <label className="field">
          <span className="field__label">
            Show the countdown from this many hours before the cut-off
          </span>
          <div className="hstack" style={{ gap: 8 }}>
            <input
              disabled={viewOnlyNow()}
              type="number"
              min="1"
              max="24"
              className="field__input"
              value={hours}
              onChange={(e) => setHours(e.target.value)}
            />
            <button
              data-write
              className="btn"
              onClick={saveHours}
              disabled={busy || same}
              title={same ? 'Nothing was changed' : undefined}
            >
              Save
            </button>
          </div>
          <span className="field__hint">A whole number from 1 to 24.</span>
        </label>
        <label className="hstack" style={{ gap: 8 }}>
          <input
            type="checkbox"
            checked={!!s.repeatBasket}
            disabled={viewOnlyNow() || busy}
            onChange={(e) =>
              run(() => putSettings('appNudges', { repeatBasket: e.target.checked }, onSaved))
            }
          />
          <span>“Repeat your last basket”</span>
        </label>
      </div>
    </Card>
  );
}

function Referrals({ s, onSaved }) {
  const [f, setF] = useState({
    referrer: String(s.referrerRewardPaise / 100),
    referee: String(s.refereeRewardPaise / 100),
    minimum: String((s.referralMinOrderPaise || 0) / 100),
  });
  const [busy, run] = useBusy();
  const save = (body) =>
    run(() => call(() => api.put('/admin/growth/settings', body), 'Saved', onSaved));
  const referrerRewardPaise = Math.round(Number(f.referrer) * 100);
  const refereeRewardPaise = Math.round(Number(f.referee) * 100);
  const referralMinOrderPaise = Math.round(Number(f.minimum) * 100);
  const same =
    f.referrer !== '' &&
    f.referee !== '' &&
    f.minimum !== '' &&
    referrerRewardPaise === Number(s.referrerRewardPaise) &&
    refereeRewardPaise === Number(s.refereeRewardPaise) &&
    referralMinOrderPaise === Number(s.referralMinOrderPaise || 0);
  // The server allows ₹0 to ₹1,000 for each reward; said here in rupees before it is sent.
  const inRange = (text, paise) => text !== '' && paise >= 0 && paise <= 100000;
  const saveRewards = () => {
    if (!inRange(f.referrer, referrerRewardPaise))
      return toast('“Neighbour who invited gets” must be from ₹0 to ₹1,000.', 'err');
    if (!inRange(f.referee, refereeRewardPaise))
      return toast('“New household gets” must be from ₹0 to ₹1,000.', 'err');
    if (f.minimum === '' || !(referralMinOrderPaise >= 0 && referralMinOrderPaise <= 1000000))
      return toast('“First order of at least” must be from ₹0 to ₹10,000.', 'err');
    return save({ referrerRewardPaise, refereeRewardPaise, referralMinOrderPaise });
  };
  return (
    <Card
      title="Neighbour referrals"
      hint="Both rewards are wallet credit, paid once the invited household’s first order is delivered. The same settings live on Referral program → Settings."
    >
      <div className="vstack" style={{ gap: 12 }}>
        <label className="hstack" style={{ gap: 8 }}>
          <input
            type="checkbox"
            checked={!!s.referralEnabled}
            disabled={viewOnlyNow() || busy}
            onChange={(e) => save({ referralEnabled: e.target.checked })}
          />
          <span>Referrals on</span>
        </label>
        <label className="hstack" style={{ gap: 8 }}>
          <input
            type="checkbox"
            checked={s.mobileReferral !== false}
            disabled={viewOnlyNow() || busy}
            onChange={(e) => save({ mobileReferral: e.target.checked })}
          />
          <span>
            Accept a neighbour’s mobile number as the code (for iPhones, which have no install link)
          </span>
        </label>
        <div className="hstack" style={{ gap: 8, flexWrap: 'wrap' }}>
          <label className="field" style={{ flex: 1, minWidth: 140 }}>
            <span className="field__label">Neighbour who invited gets ₹</span>
            <input
              disabled={viewOnlyNow()}
              type="number"
              min="0"
              className="field__input"
              value={f.referrer}
              onChange={(e) => setF((x) => ({ ...x, referrer: e.target.value }))}
            />
            <span className="field__hint">₹0 to ₹1,000</span>
          </label>
          <label className="field" style={{ flex: 1, minWidth: 140 }}>
            <span className="field__label">New household gets ₹</span>
            <input
              disabled={viewOnlyNow()}
              type="number"
              min="0"
              className="field__input"
              value={f.referee}
              onChange={(e) => setF((x) => ({ ...x, referee: e.target.value }))}
            />
            <span className="field__hint">₹0 to ₹1,000</span>
          </label>
          <label className="field" style={{ flex: 1, minWidth: 140 }}>
            <span className="field__label">Invited first order of at least ₹</span>
            <input
              disabled={viewOnlyNow()}
              type="number"
              min="0"
              className="field__input"
              value={f.minimum}
              onChange={(e) => setF((x) => ({ ...x, minimum: e.target.value }))}
            />
            <span className="field__hint">₹0 = no minimum (approved offer: ₹300)</span>
          </label>
        </div>
        <div className="hstack" style={{ justifyContent: 'flex-end' }}>
          <button
            className="btn btn--primary"
            onClick={saveRewards}
            disabled={busy || same}
            title={same ? 'Nothing was changed' : undefined}
          >
            {busy ? 'Saving…' : 'Save rewards'}
          </button>
        </div>
      </div>
    </Card>
  );
}
