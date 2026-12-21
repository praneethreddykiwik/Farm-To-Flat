/**
 * Orders — filter by status (chips carry live counts), search across order no / name / mobile /
 * flat, open an order to see items + timeline and advance its fulfilment state, and export the
 * current filter as a packing list or driver manifest CSV.
 */
import { useEffect, useMemo, useState } from 'react';
import { promptAsk, toast, usePager, useResource } from '../lib/useApi.js';
import { api } from '../lib/api.js';
import { Drawer, ErrorNote, Pager, StatusBadge, TableSkeleton } from '../components/ui.jsx';
import { IconDownload, IconSearch } from '../components/icons.jsx';
import { CloseStaleDialog } from '../components/CloseStaleDialog.jsx';
import {
  BagStepper,
  RefundReasonList,
  askRefundReason,
  bagLine,
  useDeliveryOptions,
} from '../components/RefundReason.jsx';
import { viewOnlyNow } from '../lib/nav-access.js';
import {
  billRows,
  inr,
  safeHref,
  shortDate,
  titleCase,
  ordinal,
  todayIST,
  unitWord,
} from '../lib/format.js';
import { getCredential, getOperator } from '../lib/auth.js';
import { isStepBack, moveLabel, moveToast } from '../lib/order-moves.js';

/** Mirrors the server's fulfilment state machine (routes/admin/orders.js). */
const NEXT = {
  PENDING_PAYMENT: ['CONFIRMED', 'CANCELLED', 'PAYMENT_FAILED'],
  CONFIRMED: ['PACKING', 'CANCELLED'],
  PACKING: ['OUT_FOR_DELIVERY', 'CONFIRMED'],
  OUT_FOR_DELIVERY: ['DELIVERED', 'PACKING'],
  DELIVERED: [],
  CANCELLED: [],
  // The server lets a failed payment go only to Cancelled; offering Confirmed here was a button
  // that always answered with an error.
  PAYMENT_FAILED: ['CANCELLED'],
};
// PAYMENT_FAILED belongs here with the rest. Leaving it out meant those orders showed up only
// under "All", so the tab counts never summed to the total and a failed payment was something you
// could find only by scrolling — with nothing to filter on when chasing them up.
const FILTERS = [
  'CONFIRMED',
  'PACKING',
  'OUT_FOR_DELIVERY',
  'PENDING_PAYMENT',
  'PAYMENT_FAILED',
  'DELIVERED',
  'CANCELLED',
];

// A live cancellation request is an order the customer asked to cancel that the team hasn't decided
// on yet (it keeps its real status until then). Delivered/cancelled orders can't be "requested".
const isCancelRequest = (o) => o.cancelRequested && !['CANCELLED', 'DELIVERED'].includes(o.status);

// An order still open after its delivery day. The server derives this; the board's job is to make
// them findable, because nothing retires them on its own and they were being counted into the
// procurement buy list.
const isStale = (o) => o.stale === true;

/**
 * "My Home Avatar · B 1204" from whatever parts of the address this operator may see. Flat, block
 * and area are withheld from some roles and for an erased customer; the separators must go with
 * them (it read "My Home Avatar ·  " and ", · ").
 */
const placeLine = (a) =>
  [a?.communityName, [a?.block, a?.flat].filter(Boolean).join(' ')].filter(Boolean).join(' · ');

export function Orders() {
  const [status, setStatus] = useState('all');
  const [q, setQ] = useState('');
  // What is actually searched for: the box, once typing has paused. Every letter used to fetch the
  // whole order list again.
  const [term, setTerm] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setTerm(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const query = new URLSearchParams();
  // "Cancel requests", "Stale" and "New customers" are client-side views over ALL orders
  // (the server filters by status only).
  const cancelView = status === 'CANCEL_REQUESTED';
  const staleView = status === 'STALE';
  const firstView = status === 'FIRST_ORDER';
  if (status !== 'all' && !cancelView && !staleView && !firstView) query.set('status', status);
  if (term) query.set('q', term);
  const qs = query.toString();
  const { data, loading, error, reload } = useResource(`/admin/orders${qs ? `?${qs}` : ''}`);
  const [openId, setOpenId] = useState(null);
  const [closing, setClosing] = useState(false);

  const counts = data?.counts || {};
  const all = useMemo(() => data?.orders || [], [data]);
  const orders = useMemo(
    () =>
      cancelView
        ? all.filter(isCancelRequest)
        : staleView
          ? all.filter(isStale)
          : firstView
            ? all.filter((o) => o.firstOrder)
            : all,
    [all, cancelView, staleView, firstView],
  );
  // Count of open cancellation requests — known whenever we're looking at the unfiltered list.
  // From the server, which counts across every order. Deriving these from `all` only worked while
  // `all` WAS every order — the moment a status filter was applied the client could no longer see
  // the rest, so the badge was hidden and the count looked broken.
  const cancelCount = counts.CANCEL_REQUESTED ?? null;
  const staleCount = counts.STALE ?? null;
  // Derived from the loaded page; accurate on the unfiltered / New-customers views, hidden under a
  // status filter (where `all` is only that status) — same pattern as the cancel/stale counts.
  const firstCount = status === 'all' || firstView ? all.filter((o) => o.firstOrder).length : null;
  const pager = usePager(orders, 25, `${status}|${term}`);

  // Only real statuses: the counts also carry two cross-cutting views (cancel requests, past
  // delivery day) whose orders are already counted under their own status.
  const totalOrders = Object.keys(NEXT).reduce((sum, k) => sum + (counts[k] || 0), 0);
  // Closing stale orders refunds them and is owner-only on the server; do not offer it to anyone
  // the server will refuse.
  const isOwner = getOperator()?.role === 'SUPER_ADMIN' || getCredential()?.kind === 'token';
  // The sheets are built by the server, which knows the status tabs only. On these three tabs it
  // would hand over the "All" sheet — a different list from the one on screen — so they are off.
  const noSheet =
    cancelView || staleView || firstView
      ? 'Not available on this tab — the sheet cannot be limited to these orders. Pick All or a status tab.'
      : undefined;

  async function download(type) {
    const p = new URLSearchParams(query);
    p.set('type', type);
    const day = todayIST();
    try {
      await api.download(`/admin/orders/export.xlsx?${p.toString()}`, `f2f-${type}-${day}.xlsx`);
      toast(`${titleCase(type)} sheet exported`);
    } catch (e) {
      toast(e.message || 'Could not export', 'err');
    }
  }

  return (
    <>
      <header className="topbar">
        <div>
          <h1 className="page-title">Orders</h1>
          <p className="page-sub">
            {/* The three views filtered on this page count what is on this page; the server's
                total only knows its own status filter and said "11 matching" above 7 rows. */}
            {data ? (cancelView || staleView || firstView ? orders.length : data.total) : '—'}{' '}
            matching · {totalOrders} total
          </p>
        </div>
        <div className="topbar__actions">
          {/* Only in the stale view. A bulk-refund control on the default Orders header is
              asking for an accident. */}
          {staleView && orders.length > 0 && isOwner && (
            <button
              className="btn btn--ghost"
              onClick={() => setClosing(true)}
              style={{ borderColor: 'var(--tomato)', color: 'var(--tomato)' }}
            >
              Close {orders.length} and refund
            </button>
          )}
          <button
            data-write
            className="btn btn--ghost"
            onClick={() => download('packing')}
            disabled={!!noSheet}
            title={noSheet}
          >
            <IconDownload size={17} /> Packing sheet
          </button>
          <button
            data-write
            className="btn btn--ghost"
            onClick={() => download('manifest')}
            disabled={!!noSheet}
            title={noSheet}
          >
            <IconDownload size={17} /> Driver manifest
          </button>
        </div>
      </header>

      <div className="toolbar">
        <div className="search">
          <IconSearch size={18} style={{ color: 'var(--ink-3)' }} />
          <input
            placeholder="Search order, name, mobile, flat…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
      </div>
      <div className="toolbar" style={{ gap: 7 }}>
        <button
          className={`chip${status === 'all' ? ' is-active' : ''}`}
          onClick={() => setStatus('all')}
        >
          All
        </button>
        {FILTERS.map((s) => (
          <button
            key={s}
            className={`chip${status === s ? ' is-active' : ''}`}
            onClick={() => setStatus(s)}
          >
            {titleCase(s)}
            <span className="chip__count">{counts[s] || 0}</span>
          </button>
        ))}
        <button
          className={`chip${cancelView ? ' is-active' : ''}`}
          onClick={() => setStatus('CANCEL_REQUESTED')}
          style={cancelCount ? { borderColor: 'var(--tomato)', color: 'var(--tomato)' } : undefined}
        >
          Cancel requests
          {cancelCount != null && <span className="chip__count">{cancelCount}</span>}
        </button>
        <button
          className={`chip${staleView ? ' is-active' : ''}`}
          onClick={() => setStatus('STALE')}
          title="Still open after their delivery day — these were being counted into the buy list"
          style={staleCount ? { borderColor: 'var(--amber)', color: 'var(--amber)' } : undefined}
        >
          Past delivery day
          {staleCount != null && <span className="chip__count">{staleCount}</span>}
        </button>
        <button
          className={`chip${firstView ? ' is-active' : ''}`}
          onClick={() => setStatus('FIRST_ORDER')}
          title="First-ever order from this customer — add a welcome goodie"
          style={firstCount ? { borderColor: 'var(--leaf)', color: 'var(--leaf)' } : undefined}
        >
          New customers
          {firstCount != null && <span className="chip__count">{firstCount}</span>}
        </button>
      </div>

      <div className="glass" style={{ overflow: 'hidden' }}>
        {error ? (
          <ErrorNote error={error} onRetry={reload} />
        ) : loading ? (
          <TableSkeleton />
        ) : orders.length === 0 ? (
          <div className="empty">No orders match this filter.</div>
        ) : (
          <>
            {/* The pager must sit OUTSIDE .table-wrap: inside a horizontal scroller it is laid out at
              the viewport width, so its rule and background stopped short of the table's right edge,
              and scrolling the table sideways on a phone carried the whole footer off-screen. */}
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>Order</th>
                    <th>Customer</th>
                    <th>Delivery</th>
                    <th style={{ textAlign: 'right' }}>Items</th>
                    <th style={{ textAlign: 'right' }}>Total</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {pager.slice.map((o) => (
                    <tr key={o.id} onClick={() => setOpenId(o.id)} style={{ cursor: 'pointer' }}>
                      <td className="mono" style={{ fontWeight: 600 }}>
                        {o.orderNumber}
                      </td>
                      <td>
                        <div
                          style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}
                        >
                          {o.customerName}
                          {o.firstOrder && (
                            <span
                              title="First-ever order — add a welcome goodie"
                              style={{
                                fontSize: 10,
                                fontWeight: 700,
                                letterSpacing: '0.04em',
                                textTransform: 'uppercase',
                                color: 'var(--leaf, #1e7a4c)',
                                background: 'var(--leaf-soft, #ddf0e4)',
                                borderRadius: 999,
                                padding: '2px 7px',
                              }}
                            >
                              ★ New
                            </span>
                          )}
                          {/* Which of their orders this is, for everyone past the first. The first
                              keeps its own louder badge, because it is the one to act on. */}
                          {o.test && (
                            <span
                              className="order-no"
                              title={`Test order (${o.testWhy}) — packed as normal, left out of every report`}
                              style={{ color: 'var(--tomato)', borderColor: 'var(--tomato)' }}
                            >
                              Test
                            </span>
                          )}
                          {!o.firstOrder && o.customerOrderNo ? (
                            <span
                              className="order-no"
                              title={`This customer's ${ordinal(o.customerOrderNo)} order of ${o.customerOrders}`}
                            >
                              {ordinal(o.customerOrderNo)} order
                            </span>
                          ) : null}
                        </div>
                        <div className="muted" style={{ fontSize: 12 }}>
                          {placeLine(o.address)}
                        </div>
                      </td>
                      <td>
                        <div style={{ fontSize: 13 }}>{shortDate(o.deliveryDate)}</div>
                        <div className="muted" style={{ fontSize: 12 }}>
                          {titleCase(o.window)}
                        </div>
                      </td>
                      <td className="num" style={{ textAlign: 'right' }}>
                        {o.itemCount}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <span className="rupee">{inr(o.totalPaise)}</span>
                      </td>
                      <td>
                        {/* A pending cancellation is the state that needs a decision, so it reads as
                          ONE state with the fulfilment status behind it. Showing both as equal
                          badges made an order look like it was "Confirmed" and "Cancellation
                          requested" at the same time, which reads as a contradiction. */}
                        {isCancelRequest(o) ? (
                          <div className="hstack" style={{ gap: 6, flexWrap: 'wrap' }}>
                            <span className="badge st-CANCELLED" title="Customer asked to cancel">
                              <span className="badge__dot" />
                              Cancellation requested
                            </span>
                            <span style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>
                              was {String(o.status).replace(/_/g, ' ').toLowerCase()}
                            </span>
                          </div>
                        ) : (
                          <StatusBadge status={o.status} />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager {...pager} onPage={pager.setPage} />
          </>
        )}
      </div>

      {openId && <OrderDrawer id={openId} onClose={() => setOpenId(null)} onChanged={reload} />}
      {closing && (
        <CloseStaleDialog
          orders={orders}
          onClose={() => setClosing(false)}
          onDone={() => {
            setClosing(false);
            reload();
          }}
        />
      )}
    </>
  );
}

export function OrderDrawer({ id, onClose, onChanged }) {
  const { data, loading, error, reload } = useResource(`/admin/orders/${id}`);
  const [busy, setBusy] = useState(false);
  const [otp, setOtp] = useState('');
  const o = data?.order;
  // WP-13: an item short at packing follows the customer's checkout choice.
  const [shortFor, setShortFor] = useState(/** @type {string|null} */ (null));
  const [replacement, setReplacement] = useState('');
  const canShort = o && ['CONFIRMED', 'PACKING'].includes(o.status) && !viewOnlyNow();
  async function markShort(it, { refund = false } = {}) {
    setBusy(true);
    try {
      const r = await api.post(`/admin/orders/${o.id}/short`, {
        productId: it.productId,
        ...(refund ? { refund: true } : { replacement: replacement.trim() || null }),
      });
      toast(
        Number(r.refundedPaise) > 0
          ? `${it.name} short — ${inr(r.refundedPaise)} back to the wallet`
          : `${it.name} marked short`,
      );
      setShortFor(null);
      setReplacement('');
      reload();
      onChanged?.();
    } catch (e) {
      toast(e.message || 'Could not mark it short', 'err');
    } finally {
      setBusy(false);
    }
  }
  // What is still owed at the door. Zero on a prepaid order and zero once settled, so this is the
  // figure to ask for — never the order value.
  const due = Number(o?.codDuePaise || 0);
  const atTheDoor = o?.status === 'OUT_FOR_DELIVERY';
  // WP-3: the customer asked for it to be left at the door. The photo is then the proof; a driver
  // who hands it over after all can still type the code.
  const door = o?.handover === 'DOOR';
  const [doorShot, setDoorShot] = useState(
    /** @type {{contentType:string,dataBase64:string,preview:string}|null} */ (null),
  );
  const needsCode = !!o?.deliveryOtpPending && !(door && doorShot);
  function pickDoorPhoto(file) {
    if (!file) return;
    if (file.size > 6 * 1024 * 1024) {
      toast('The photo must be under 6 MB', 'err');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result || '');
      setDoorShot({
        contentType: file.type || 'image/jpeg',
        dataBase64: url.split(',')[1] || '',
        preview: url,
      });
    };
    reader.readAsDataURL(file);
  }
  // Reusable bags (Build List row 4): optional, never in the way of the hand-over.
  const opts = useDeliveryOptions();
  const bagsOn = !!opts?.bags?.enabled;
  const [bagsOut, setBagsOut] = useState(/** @type {number|null} */ (null));
  const [bagsBack, setBagsBack] = useState(0);
  const [packed, setPacked] = useState(/** @type {number|null} */ (null));
  const startBags = o?.bags?.packed ?? opts?.bags?.defaultPerOrder ?? 1;
  const outShown = bagsOut ?? startBags;
  const packedShown = packed ?? o?.bags?.packed ?? opts?.bags?.defaultPerOrder ?? 1;

  async function savePacked() {
    setBusy(true);
    try {
      await api.post(`/admin/orders/${id}/bags`, { packed: packedShown });
      toast(`${packedShown} bag${packedShown === 1 ? '' : 's'} packed`);
      setPacked(null);
      reload();
    } catch (e) {
      toast(e.message || 'Could not save the bags', 'err');
    } finally {
      setBusy(false);
    }
  }

  /** Answer a reported problem. The customer's own words and photos are never rewritten. */
  async function answerIssue(issueId, status) {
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
    setBusy(true);
    try {
      await api.post(`/admin/orders/${id}/issues/${issueId}`, {
        status,
        resolution,
        ...(how || {}),
      });
      toast(status === 'RESOLVED' ? 'Marked as put right' : 'Report declined');
      reload();
      onChanged?.();
    } catch (e) {
      toast(e.message || 'Could not update the report', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function completeDelivery() {
    setBusy(true);
    try {
      await api.post(`/admin/orders/${id}/deliver`, {
        ...(needsCode ? { otp: otp.trim() } : {}),
        ...(due > 0 ? { collectedPaise: due } : {}),
        ...(bagsOn ? { bagsOut: outShown, bagsReturned: bagsBack } : {}),
        ...(door && doorShot
          ? { doorPhoto: { contentType: doorShot.contentType, dataBase64: doorShot.dataBase64 } }
          : {}),
      });
      setDoorShot(null);
      setBagsOut(null);
      setBagsBack(0);
      toast(due > 0 ? `Delivered · ${inr(due)} collected` : 'Delivered');
      setOtp('');
      reload();
      onChanged?.();
    } catch (e) {
      toast(e.message || 'Could not complete the delivery', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function move(status) {
    // Cancelling refunds the customer at once and cannot be undone: ask first, say how much, and
    // ask why (Build List row 5) — the server refuses a cancel without a reason from the list.
    let why = null;
    if (status === 'CANCELLED') {
      why = await askRefundReason({
        message: `Cancel ${o?.orderNumber || 'this order'} and refund what was paid (up to ${inr(o?.totalPaise || 0)})? This cannot be undone.`,
        okLabel: 'Cancel and refund',
        danger: true,
        defaultReason: o?.cancelRequested ? 'CUSTOMER_CANCELLED' : '',
      });
      if (!why) return;
    }
    setBusy(true);
    try {
      await api.patch(`/admin/orders/${id}/status`, { status, ...(why || {}) });
      toast(moveToast(o?.status, status));
      reload();
      onChanged?.();
    } catch (e) {
      toast(e.message || 'Could not update', 'err');
    } finally {
      setBusy(false);
    }
  }

  // DELIVERED is deliberately not a plain "move": it needs the customer's code and, on a cash
  // order, the money. The panel below handles it, and the API refuses the shortcut anyway.
  // What this operator may do, mirroring the server's rules so no button answers "your role cannot".
  const role = getOperator()?.role;
  const adminUp = role === 'ADMIN' || role === 'SUPER_ADMIN' || getCredential()?.kind === 'token';
  const nexts = (o ? NEXT[o.status] || [] : [])
    .filter((s) => !(atTheDoor && s === 'DELIVERED'))
    .filter((s) => adminUp || s !== 'CANCELLED');

  // Five wrong door codes lock the order. The server could always lift the lock; nothing called it.
  async function unlockCode() {
    setBusy(true);
    try {
      await api.post(`/admin/orders/${id}/deliver-unlock`, {});
      toast('Door code unlocked');
      reload();
      onChanged?.();
    } catch (e) {
      toast(e.message || 'Could not unlock', 'err');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Drawer
      title={o ? o.orderNumber : 'Order'}
      subtitle={o ? [o.customerName, o.mobile].filter(Boolean).join(' · ') : undefined}
      onClose={onClose}
      footer={
        atTheDoor ? (
          <div style={{ width: '100%', display: 'grid', gap: 8 }}>
            {door && (
              <div className="vstack" style={{ gap: 6 }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>
                  Leave at the door — take a photo of the bag there
                </span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  capture="environment"
                  aria-label="Photo of the bag at the door"
                  onChange={(e) => pickDoorPhoto(e.target.files?.[0])}
                />
                {doorShot && (
                  <img
                    src={doorShot.preview}
                    alt="The bag at the door"
                    style={{ maxHeight: 140, borderRadius: 8, objectFit: 'cover' }}
                  />
                )}
              </div>
            )}
            {due > 0 && (
              <div
                className="hstack"
                style={{
                  justifyContent: 'space-between',
                  padding: '10px 12px',
                  borderRadius: 10,
                  background: 'rgba(214,92,63,0.10)',
                  border: '1px solid rgba(214,92,63,0.28)',
                }}
              >
                <span style={{ fontSize: 13, fontWeight: 600 }}>Collect in cash</span>
                <span style={{ fontSize: 20, fontWeight: 700, color: 'var(--tomato)' }}>
                  {inr(due)}
                </span>
              </div>
            )}
            {bagsOn && (
              <div className="vstack" style={{ gap: 6 }}>
                <BagStepper
                  id="bags-out"
                  label="Bags handed over"
                  value={outShown}
                  max={opts?.bags?.max || 20}
                  onChange={setBagsOut}
                />
                <BagStepper
                  id="bags-back"
                  label="Bags collected back"
                  value={bagsBack}
                  max={opts?.bags?.max || 20}
                  onChange={setBagsBack}
                />
                {Number(o?.householdBagsHeld) > 0 && (
                  <span className="muted" style={{ fontSize: 12 }}>
                    This household already has {o.householdBagsHeld} of our bags.
                  </span>
                )}
              </div>
            )}
            <div className="hstack" style={{ gap: 8 }}>
              {needsCode && (
                <input
                  className="field__input"
                  style={{ width: 130, letterSpacing: 4, fontSize: 18, textAlign: 'center' }}
                  value={otp}
                  onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="0000"
                  inputMode="numeric"
                  aria-label="Code the customer read out"
                />
              )}
              <button
                className="btn btn--primary"
                style={{ flex: 1 }}
                disabled={busy || (needsCode && otp.length !== 4)}
                onClick={completeDelivery}
              >
                {due > 0 ? `Collected ${inr(due)} · mark delivered` : 'Mark delivered'}
              </button>
            </div>
            <span className="muted" style={{ fontSize: 12 }}>
              {door && doorShot
                ? 'The photo is the proof of delivery — no code needed.'
                : needsCode
                  ? door
                    ? 'Take the door photo, or ask for the code if they open the door.'
                    : 'Ask the customer for the four-digit code in their app.'
                  : o?.paymentMethod === 'COD'
                    ? // A cash order dispatched before codes were required has none, and cannot be
                      // settled without one. Say what to do rather than leaving a dead field.
                      'This cash order went out before door codes were required. Send it out for delivery again to issue one.'
                    : 'No code required for a prepaid order — the operator turned that off.'}
            </span>
          </div>
        ) : nexts.length > 0 ? (
          <>
            {/* "Advance to" alone did not say what it acted on or what would happen — a tester
                asked what the button was for. Name the thing being moved. */}
            <span
              data-write
              className="muted"
              style={{ fontSize: 12.5, marginRight: 'auto', alignSelf: 'center' }}
              title="Moves this order to the next fulfilment stage. The customer sees the change immediately."
            >
              Next step
            </span>
            {/* Forward steps first; a step back is a quiet "Undo" at the end, never a green
                button named after the earlier status (row 162: "Confirmed" on a Packing order). */}
            {[
              ...nexts.filter((s) => !isStepBack(o.status, s)),
              ...nexts.filter((s) => isStepBack(o.status, s)),
            ].map((s) => (
              <button
                key={s}
                className={`btn btn--sm ${s === 'CANCELLED' || s === 'PAYMENT_FAILED' || isStepBack(o.status, s) ? 'btn--ghost' : 'btn--primary'}`}
                disabled={busy}
                onClick={() => move(s)}
                style={s === 'CANCELLED' ? { color: 'var(--tomato)' } : undefined}
                title={
                  isStepBack(o.status, s)
                    ? `Moves the order back a step, to ${titleCase(s)}`
                    : undefined
                }
              >
                {moveLabel(o.status, s)}
              </button>
            ))}
          </>
        ) : (
          <span className="muted" style={{ fontSize: 12.5 }}>
            No further transitions.
          </span>
        )
      }
    >
      {error ? (
        <ErrorNote error={error} onRetry={reload} />
      ) : loading || !o ? (
        <div className="skeleton" style={{ height: 300 }} />
      ) : (
        <>
          {/* WP-7 clean numbers: a test order is packed as normal but never counted in a report. */}
          <div
            className="hstack"
            style={{
              justifyContent: 'space-between',
              gap: 12,
              padding: '8px 12px',
              marginBottom: 12,
              borderRadius: 10,
              background: o.test ? 'rgba(214,92,63,0.10)' : 'var(--surface-2, #f4f6f2)',
            }}
          >
            <span style={{ fontSize: 13 }}>
              {o.test ? (
                <>
                  <strong>Test order</strong> ({o.testWhy}) — left out of every report.
                </>
              ) : (
                'Counted in reports.'
              )}
            </span>
            {adminUp && (
              <button
                className="btn btn--sm"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await api.post(`/admin/orders/${id}/test`, { test: !o.test });
                    toast(o.test ? 'Counted in reports again' : 'Marked as a test order');
                    reload();
                    onChanged?.();
                  } catch (e) {
                    toast(e.message || 'Could not save', 'err');
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {o.test ? 'Not a test' : 'Mark as test'}
              </button>
            )}
          </div>
          {o.deliveryCodeLocked && (
            <div
              className="hstack"
              style={{
                justifyContent: 'space-between',
                gap: 12,
                padding: '10px 12px',
                marginBottom: 12,
                borderRadius: 10,
                background: 'rgba(214,92,63,0.10)',
                border: '1px solid rgba(214,92,63,0.28)',
              }}
            >
              <span style={{ fontSize: 13 }}>
                <strong>Door code locked.</strong> Too many wrong codes were entered.
                {adminUp ? '' : ' Ask an admin to unlock it.'}
              </span>
              {adminUp && (
                <button className="btn btn--sm btn--primary" disabled={busy} onClick={unlockCode}>
                  Unlock
                </button>
              )}
            </div>
          )}
          <div className="hstack" style={{ justifyContent: 'space-between', marginBottom: 18 }}>
            <StatusBadge status={o.status} />
            <span className="muted" style={{ fontSize: 12.5 }}>
              {shortDate(o.deliveryDate)} · {titleCase(o.window)}
            </span>
          </div>
          {isCancelRequest(o) && (
            <div
              className="glass--flat glass"
              style={{
                padding: 14,
                marginBottom: 18,
                borderLeft: '3px solid var(--tomato)',
              }}
            >
              <div style={{ fontWeight: 600, color: 'var(--tomato)' }}>
                Customer requested cancellation
              </div>
              <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>
                {o.cancelReason ? `“${o.cancelReason}” · ` : ''}
                Approve or decline it on the Fulfilment board (Cancellation requests column).
              </div>
            </div>
          )}

          <div className="glass--flat glass" style={{ padding: 14, marginBottom: 18 }}>
            <div style={{ fontWeight: 600 }}>{o.address?.communityName}</div>
            <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>
              {[[o.address?.block, o.address?.flat].filter(Boolean).join(', '), o.address?.area]
                .filter(Boolean)
                .join(' · ')}
            </div>
          </div>

          {/* What the customer sent when something was wrong with the bag. Above everything else
              in the drawer, because it is the only thing here that is waiting on a decision. */}
          {(o.issues || []).length > 0 && (
            <div className="vstack" style={{ gap: 10, marginBottom: 18 }}>
              {o.issues.map((iss) => (
                <div
                  key={iss.id}
                  className="glass--flat glass"
                  style={{
                    padding: 14,
                    borderLeft: `3px solid ${iss.status === 'OPEN' ? 'var(--tomato)' : 'var(--ink-3)'}`,
                  }}
                >
                  <div className="hstack" style={{ justifyContent: 'space-between' }}>
                    <span style={{ fontWeight: 600 }}>
                      {titleCase(String(iss.reason || 'OTHER').replace(/_/g, ' '))}
                    </span>
                    <span className="muted" style={{ fontSize: 12 }}>
                      {iss.status === 'OPEN' ? 'Waiting on you' : titleCase(iss.status)}
                    </span>
                  </div>
                  {iss.note && <div style={{ fontSize: 14, marginTop: 4 }}>{iss.note}</div>}
                  {iss.photos?.length > 0 && (
                    <div className="hstack" style={{ gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                      {iss.photos.map((u) => (
                        // Opens full size: a bruise is often not visible in a thumbnail.
                        <a key={u} href={safeHref(u)} target="_blank" rel="noreferrer">
                          <img
                            src={u}
                            alt="Reported problem"
                            style={{
                              width: 88,
                              height: 88,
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
                    <div className="muted" style={{ fontSize: 13, marginTop: 8 }}>
                      {iss.resolution}
                    </div>
                  )}
                  {iss.status === 'OPEN' && (
                    <div data-write className="hstack" style={{ gap: 8, marginTop: 12 }}>
                      <button
                        className="btn btn--primary btn--sm"
                        disabled={busy}
                        onClick={() => answerIssue(iss.id, 'RESOLVED')}
                      >
                        Put right
                      </button>
                      <button
                        className="btn btn--ghost btn--sm"
                        disabled={busy}
                        onClick={() => answerIssue(iss.id, 'DECLINED')}
                      >
                        Decline
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* What the customer asked for when they ordered. It was captured at checkout and then
              shown to nobody — the one person who needs it is whoever packs and delivers. */}
          {o.handover === 'DOOR' && (
            <div
              className="glass--flat glass"
              style={{
                padding: 14,
                marginBottom: 18,
                borderLeft: '3px solid var(--leaf, #2f7a4a)',
              }}
            >
              <div className="field__label" style={{ marginBottom: 4 }}>
                Leave at the door
              </div>
              {o.doorPhoto ? (
                <img
                  src={o.doorPhoto}
                  alt="The bag left at the door"
                  style={{ maxWidth: '100%', maxHeight: 220, borderRadius: 8 }}
                />
              ) : (
                <div style={{ fontSize: 14 }}>The customer asked for no hand-over.</div>
              )}
            </div>
          )}
          {o.deliveryNote && (
            <div
              className="glass--flat glass"
              style={{
                padding: 14,
                marginBottom: 18,
                borderLeft: '3px solid var(--sprout-deep, #7aa83e)',
              }}
            >
              <div className="field__label" style={{ marginBottom: 4 }}>
                Delivery instructions
              </div>
              <div style={{ fontSize: 14 }}>{o.deliveryNote}</div>
            </div>
          )}

          <div className="field__label">
            Items ({o.items.length}) · if short:{' '}
            {o.onShort === 'REPLACE' ? 'something similar' : 'refund it'}
          </div>
          {(o.shorts || []).map((x) => (
            <div key={x.productId} className="muted" style={{ fontSize: 12.5 }}>
              {x.name} short —{' '}
              {x.outcome === 'REPLACED' ? `replaced with ${x.replacedWith}` : 'refunded'}
            </div>
          ))}
          <div className="vstack" style={{ gap: 0, marginBottom: 18 }}>
            {o.items.map((it) => (
              <div
                key={it.id}
                className="hstack"
                style={{
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  padding: '9px 0',
                  borderBottom: '1px solid var(--hairline)',
                }}
              >
                <div>
                  <span style={{ fontWeight: 500 }}>{it.name}</span>
                  {it.note && (
                    <div className="muted" style={{ fontSize: 12 }}>
                      “{it.note}”
                    </div>
                  )}
                </div>
                <div className="hstack" style={{ gap: 14 }}>
                  <span className="mono muted" style={{ fontSize: 12.5 }}>
                    {Number(it.quantity)} {unitWord(it.unit)}
                  </span>
                  <span className="rupee" style={{ minWidth: 60, textAlign: 'right' }}>
                    {inr(it.lineTotalPaise)}
                  </span>
                  {canShort &&
                    !it.free &&
                    !(o.shorts || []).some((x) => x.productId === it.productId) && (
                      <button
                        className="btn btn--ghost btn--sm"
                        disabled={busy}
                        onClick={() => setShortFor(shortFor === it.productId ? null : it.productId)}
                      >
                        Short
                      </button>
                    )}
                </div>
                {shortFor === it.productId && (
                  <div
                    className="hstack"
                    style={{ gap: 8, marginTop: 8, flexWrap: 'wrap', width: '100%' }}
                  >
                    {o.onShort === 'REPLACE' ? (
                      <>
                        <input
                          className="field__input"
                          style={{ flex: 1, minWidth: 160 }}
                          placeholder="What went in its place, e.g. Mint"
                          value={replacement}
                          maxLength={60}
                          onChange={(e) => setReplacement(e.target.value)}
                        />
                        <button
                          className="btn btn--primary btn--sm"
                          disabled={busy || !replacement.trim()}
                          onClick={() => markShort(it)}
                        >
                          Replaced
                        </button>
                        <button
                          className="btn btn--sm"
                          disabled={busy}
                          onClick={() => markShort(it, { refund: true })}
                        >
                          Nothing similar: refund
                        </button>
                      </>
                    ) : (
                      <button
                        className="btn btn--primary btn--sm"
                        disabled={busy}
                        onClick={() => markShort(it, { refund: true })}
                      >
                        Refund {inr(it.lineTotalPaise)}
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* The bill as the customer sees it: every fee and the tax this order was placed with. */}
          <div className="vstack" style={{ gap: 6, padding: '4px 0 10px' }}>
            {billRows(o).map((r) => (
              <div
                key={r.key}
                className="hstack"
                style={{ justifyContent: 'space-between', fontSize: 13.5 }}
              >
                <span className="muted">{r.label}</span>
                <span className="rupee">{r.paise < 0 ? `− ${inr(-r.paise)}` : inr(r.paise)}</span>
              </div>
            ))}
          </div>

          <div
            className="hstack"
            style={{ justifyContent: 'space-between', padding: '4px 0 18px' }}
          >
            <span style={{ fontWeight: 600, fontFamily: 'var(--font-display)', fontSize: 17 }}>
              Total
            </span>
            <span className="rupee" style={{ fontSize: 20 }}>
              {inr(o.totalPaise)}
            </span>
          </div>

          {/* Bags, on-time and refund reasons (Build List rows 4 + 5). */}
          {(bagLine(o.bags) ||
            o.status === 'DELIVERED' ||
            (bagsOn && ['CONFIRMED', 'PACKING'].includes(o.status))) && (
            <div className="glass--flat glass" style={{ padding: 14, marginBottom: 18 }}>
              {o.status === 'DELIVERED' && (
                <div style={{ fontSize: 13.5 }}>
                  Delivered{' '}
                  {o.deliveredAt
                    ? new Date(o.deliveredAt).toLocaleString('en-IN', {
                        day: 'numeric',
                        month: 'short',
                        hour: 'numeric',
                        minute: '2-digit',
                      })
                    : ''}{' '}
                  ·{' '}
                  {o.onTime === true ? (
                    <b style={{ color: 'var(--leaf)' }}>on time</b>
                  ) : o.onTime === false ? (
                    <b style={{ color: 'var(--tomato)' }}>after the window closed</b>
                  ) : (
                    <span className="muted">window not known</span>
                  )}
                </div>
              )}
              {bagLine(o.bags) && (
                <div style={{ fontSize: 13.5, marginTop: 4 }}>Bags: {bagLine(o.bags)}</div>
              )}
              {Number(o.householdBagsHeld) !== 0 && (
                <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>
                  Bags with this household now: {o.householdBagsHeld}
                </div>
              )}
              {bagsOn && ['CONFIRMED', 'PACKING'].includes(o.status) && !viewOnlyNow() && (
                <div className="hstack" style={{ gap: 10, marginTop: 10, flexWrap: 'wrap' }}>
                  <BagStepper
                    id="bags-packed"
                    label="Bags packed"
                    value={packedShown}
                    max={opts?.bags?.max || 20}
                    onChange={setPacked}
                  />
                  <button
                    data-write
                    className="btn btn--sm btn--primary"
                    disabled={busy || (packed == null && o.bags?.packed != null)}
                    onClick={savePacked}
                  >
                    Save
                  </button>
                </div>
              )}
            </div>
          )}
          {(o.refundReasons || []).length > 0 && (
            <div style={{ marginBottom: 18 }}>
              <div className="field__label">Refunds and replacements</div>
              <RefundReasonList rows={o.refundReasons} />
            </div>
          )}

          <OrderSource orderId={o.id} />

          <div className="field__label">Timeline</div>
          <div className="vstack" style={{ gap: 0 }}>
            {o.timeline.map((t, i) => (
              <div key={i} className="hstack" style={{ gap: 12, padding: '8px 0' }}>
                <span
                  style={{
                    width: 9,
                    height: 9,
                    borderRadius: '50%',
                    background: i === o.timeline.length - 1 ? 'var(--leaf)' : 'var(--ink-3)',
                    flex: 'none',
                  }}
                />
                <span style={{ fontWeight: 500, fontSize: 13.5 }}>{titleCase(t.status)}</span>
                <span className="spacer" />
                <span className="muted mono" style={{ fontSize: 11.5 }}>
                  {new Date(t.at).toLocaleString('en-IN', {
                    day: 'numeric',
                    month: 'short',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>
            ))}
          </div>
        </>
      )}
    </Drawer>
  );
}

/**
 * Where the order came from — the promoter code it was credited to and, on a household's first
 * order, its "how did you hear" answer. Editable so a wrong code typed at the counter can be put
 * right; every correction is audit-logged on the server (ORDER_SOURCE_CORRECTED).
 */
function OrderSource({ orderId }) {
  const { data, error, reload } = useResource(`/admin/orders/${orderId}/source`);
  const [editing, setEditing] = useState(false);
  const [promoter, setPromoter] = useState('');
  const [heard, setHeard] = useState('');
  const [busy, setBusy] = useState(false);
  // Choices load only once the form is opened.
  const [promoterList, setPromoterList] = useState(/** @type {any[]|null} */ (null));
  const [answerList, setAnswerList] = useState(/** @type {any[]|null} */ (null));

  function open() {
    setPromoter(data?.promoterCode || '');
    setHeard(data?.heardFromKey || '');
    setEditing(true);
    if (!promoterList)
      api
        .get('/admin/growth/promoters')
        .then((d) => setPromoterList(d?.promoters || []))
        .catch((e) => toast(e.message || 'Could not load the promoters', 'err'));
    if (!answerList && data?.isFirstOrder)
      api
        .get('/admin/business/settings/sourceQuestion')
        .then((d) => setAnswerList(d?.settings?.options || []))
        .catch((e) => toast(e.message || 'Could not load the answers', 'err'));
  }

  async function save() {
    setBusy(true);
    try {
      const res = await api.patch(`/admin/orders/${orderId}/source`, {
        promoterCode: promoter || null,
        ...(data?.isFirstOrder ? { heardFrom: heard || null } : {}),
      });
      // The server writes (and audit-logs) nothing when the answers are the ones already on file.
      toast(res?.unchanged ? 'Nothing was changed' : 'Order source corrected');
      setEditing(false);
      reload();
    } catch (e) {
      toast(e.message || 'Could not save the source', 'err');
    } finally {
      setBusy(false);
    }
  }

  if (error) return null; // older servers have no source route; the rest of the order still shows
  // Save stays off until something differs from what is on file, so "corrected" is never a lie.
  const dirty =
    promoter !== (data?.promoterCode || '') ||
    (!!data?.isFirstOrder && heard !== (data?.heardFromKey || ''));
  // Keep the current code selectable even if that promoter was since switched off or removed.
  const codes =
    promoter && !(promoterList || []).some((p) => p.code === promoter)
      ? [{ code: promoter, name: 'current' }, ...(promoterList || [])]
      : promoterList || [];
  const options = (answerList || []).filter((op) => op.enabled !== false || op.key === heard);

  return (
    <div className="glass--flat glass" style={{ padding: 14, marginBottom: 18 }}>
      <div className="hstack" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
        <span className="field__label" style={{ margin: 0 }}>
          Source
        </span>
        {data && !editing && (
          <button data-write className="btn btn--ghost btn--sm" onClick={open}>
            Edit
          </button>
        )}
      </div>
      {!data ? (
        <div className="skeleton" style={{ height: 40 }} />
      ) : editing ? (
        <div className="vstack" style={{ gap: 10 }}>
          <label className="field">
            <span className="field__label">Promoter code</span>
            <select
              className="field__input"
              value={promoter}
              onChange={(e) => setPromoter(e.target.value)}
              disabled={!promoterList}
            >
              <option value="">None</option>
              {codes.map((p) => (
                <option key={p.code} value={p.code}>
                  {p.code} · {p.name}
                </option>
              ))}
            </select>
          </label>
          {data.isFirstOrder ? (
            <label className="field">
              <span className="field__label">How did you hear about us</span>
              <select
                className="field__input"
                value={heard}
                onChange={(e) => setHeard(e.target.value)}
                disabled={!answerList}
              >
                <option value="">None</option>
                {options.map((op) => (
                  <option key={op.key} value={op.key}>
                    {op.label}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <span className="muted" style={{ fontSize: 12 }}>
              The “how did you hear” answer belongs to the household’s first order only.
            </span>
          )}
          <div className="hstack" style={{ gap: 8, justifyContent: 'flex-end' }}>
            <button
              className="btn btn--ghost btn--sm"
              onClick={() => setEditing(false)}
              disabled={busy}
            >
              Cancel
            </button>
            <button
              className="btn btn--primary btn--sm"
              onClick={save}
              disabled={busy || !dirty}
              title={dirty ? undefined : 'Choose a different promoter or answer first'}
            >
              Save
            </button>
          </div>
        </div>
      ) : (
        <div className="vstack" style={{ gap: 4, fontSize: 13.5 }}>
          <div>
            <span className="muted">Promoter: </span>
            {data.promoterCode || '—'}
          </div>
          {data.isFirstOrder && (
            <div>
              <span className="muted">Heard from: </span>
              {data.heardFrom || '—'}
            </div>
          )}
          {data.invitedBy?.name && (
            <div>
              <span className="muted">Invited by: </span>
              {data.invitedBy.name}
            </div>
          )}
          {data.isFirstOrder && (
            <span className="muted" style={{ fontSize: 12 }}>
              This is the household’s first order.
            </span>
          )}
        </div>
      )}
    </div>
  );
}
