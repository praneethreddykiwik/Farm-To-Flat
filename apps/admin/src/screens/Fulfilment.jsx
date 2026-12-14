/**
 * Fulfilment board — the packing bench's live view.
 *  • Drag a card between columns to change its state (the same PATCH the buttons use), or use the
 *    one-tap advance button. Illegal moves (skipping a step) are refused with a toast.
 *  • Auto-listing: the board polls every few seconds, so an order placed in the app appears here on
 *    its own — new cards flash in. "Simulate incoming order" fabricates one to demo the flow until
 *    the customer app is pointed at this API.
 *  • Whatever state you set is stored + served by the API, so the customer app's tracking reflects
 *    it the moment it reads from here (USE_MOCKS=0). Tapping a card opens the full order drawer.
 */
import { askRefundReason } from '../components/RefundReason.jsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast, useResource } from '../lib/useApi.js';
import { api } from '../lib/api.js';
import { ErrorNote } from '../components/ui.jsx';
import { IconDownload, IconPlus } from '../components/icons.jsx';
import { OrderDrawer } from './Orders.jsx';
import { MorningTaps } from '../components/MorningTaps.jsx';
import { inr, shortDate, titleCase, todayIST } from '../lib/format.js';

const COLUMNS = [
  { status: 'CONFIRMED', title: 'Confirmed', next: 'PACKING', nextLabel: 'Start packing' },
  { status: 'PACKING', title: 'Packing', next: 'OUT_FOR_DELIVERY', nextLabel: 'Out for delivery' },
  {
    status: 'OUT_FOR_DELIVERY',
    title: 'On the road',
    next: 'DELIVERED',
    nextLabel: 'Mark delivered',
  },
  { status: 'DELIVERED', title: 'Delivered', next: null },
];
/** legal moves per column, mirroring the server state machine (drag may go forward or one step back) */
const ALLOWED = {
  CONFIRMED: ['PACKING'],
  PACKING: ['OUT_FOR_DELIVERY', 'CONFIRMED'],
  OUT_FOR_DELIVERY: ['DELIVERED', 'PACKING'],
  DELIVERED: [],
};
const POLL_MS = 6000;
const ON_BOARD = new Set(COLUMNS.map((c) => c.status));

/**
 * The delivery days the board can show, soonest first, each with how many orders are still to do.
 *
 * Tracker 11 Dec ("a problem with fulfilment"): the board used to pour every day into the same four
 * columns. Tomorrow's orders sat under Confirmed beside today's, "Ship all" on a community card moved
 * all of that community's days at once, and Delivered kept every order ever delivered. A delivered
 * order before today is history and stays off the picker; anything still open on a past day is
 * overdue and is listed, so it cannot be lost.
 * @param {any[]} orders @param {string} today
 */
export function boardDays(orders, today) {
  const m = new Map();
  for (const o of orders) {
    if (!ON_BOARD.has(o.status) || !o.deliveryDate) continue;
    if (o.status === 'DELIVERED' && o.deliveryDate < today) continue;
    const d = m.get(o.deliveryDate) || { date: o.deliveryDate, open: 0, all: 0 };
    d.all += 1;
    if (o.status !== 'DELIVERED') d.open += 1;
    m.set(o.deliveryDate, d);
  }
  if (!m.has(today)) m.set(today, { date: today, open: 0, all: 0 });
  return [...m.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Open cancellation requests for the day the board shows, and how many sit on other days.
 * Cancellation requests can come from any stage, so this filters on the flag, not on status. A
 * request on an order already CANCELLED or DELIVERED is settled and never shown: approving one on a
 * delivered order would refund goods the customer already has. Same predicate as the Orders screen.
 * @param {any[]} orders @param {string} day a YYYY-MM-DD date, or 'all'
 */
export function cancelRequestsFor(orders, day) {
  const open = orders.filter(
    (o) => o.cancelRequested === true && !['CANCELLED', 'DELIVERED'].includes(o.status),
  );
  const shown = day === 'all' ? open : open.filter((o) => o.deliveryDate === day);
  return { shown, elsewhere: open.length - shown.length };
}

/** The day the board opens on: the soonest day with work left (an overdue one first), else today. */
export function defaultBoardDay(days, today) {
  return days.find((d) => d.open > 0)?.date || today;
}

function dayChipLabel(date, today) {
  const t = new Date(`${today}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 1);
  const tomorrow = t.toISOString().slice(0, 10);
  if (date === today) return `Today · ${shortDate(date)}`;
  if (date === tomorrow) return `Tomorrow · ${shortDate(date)}`;
  if (date < today) return `${shortDate(date)} · overdue`;
  return shortDate(date);
}

export function Fulfilment() {
  const { data, loading, error, reload } = useResource('/admin/orders');
  const [openId, setOpenId] = useState(null);
  const [busy, setBusy] = useState(null);
  const [drag, setDrag] = useState(null); // { kind:'order'|'group', order?, orders?, community? }
  const [overCol, setOverCol] = useState(null);
  const [freshIds, setFreshIds] = useState(new Set());
  const [simulating, setSimulating] = useState(false);
  const [grouped, setGrouped] = useState(true);
  const knownIds = useRef(null);
  const dragging = useRef(false);
  const longPressTimer = useRef(null);
  const touchStart = useRef(null);
  const suppressClick = useRef(false);
  const [touchPicked, setTouchPicked] = useState(false);

  // Long-press touch fallback: HTML5 drag-and-drop (draggable + onDragStart) never fires on a
  // touchscreen, so mobile only had the one-tap "advance" button (forward-only). Long-press a card
  // to pick it up into the same `drag` state the mouse path uses, then tap a column to drop it.
  const startLongPress = useCallback((e, payload) => {
    const t = e.touches[0];
    touchStart.current = { x: t.clientX, y: t.clientY };
    clearTimeout(longPressTimer.current);
    longPressTimer.current = setTimeout(() => {
      dragging.current = true;
      suppressClick.current = true;
      setDrag(payload);
      setTouchPicked(true);
      if (navigator.vibrate) navigator.vibrate(15);
    }, 420);
  }, []);
  const cancelPickup = useCallback(() => {
    dragging.current = false;
    setDrag(null);
    setTouchPicked(false);
    setOverCol(null);
  }, []);
  const moveTouch = useCallback((e) => {
    if (!touchStart.current || !longPressTimer.current) return;
    const t = e.touches[0];
    const dx = Math.abs(t.clientX - touchStart.current.x);
    const dy = Math.abs(t.clientY - touchStart.current.y);
    if (dx > 12 || dy > 12) clearTimeout(longPressTimer.current);
  }, []);
  const endTouch = useCallback(() => {
    clearTimeout(longPressTimer.current);
    touchStart.current = null;
  }, []);

  const today = todayIST();
  const [pickedDay, setPickedDay] = useState(/** @type {string|null} */ (null));
  const days = useMemo(() => boardDays(data?.orders || [], today), [data, today]);
  // Until someone picks a day, follow the work: the soonest day with orders still to do.
  const day = pickedDay || defaultBoardDay(days, today);

  const cols = useMemo(() => {
    const orders = (data?.orders || []).filter((o) => day === 'all' || o.deliveryDate === day);
    const map = Object.fromEntries(COLUMNS.map((c) => [c.status, []]));
    for (const o of orders) if (map[o.status]) map[o.status].push(o);
    return map;
  }, [data, day]);

  // Cancellation requests for the day on screen (tracker 14 Dec, row 172: the column used to list
  // every day's requests whatever day was picked). The rest are counted so none is forgotten.
  const cancelSplit = useMemo(() => cancelRequestsFor(data?.orders || [], day), [data, day]);
  const cancelReqs = cancelSplit.shown;

  // detect newly-arrived orders and flash them
  useEffect(() => {
    const orders = data?.orders;
    if (!orders) return;
    const ids = new Set(orders.map((o) => o.id));
    if (knownIds.current) {
      const fresh = [...ids].filter((id) => !knownIds.current.has(id));
      if (fresh.length) {
        setFreshIds(new Set(fresh));
        setTimeout(() => setFreshIds(new Set()), 2400);
      }
    }
    knownIds.current = ids;
  }, [data]);

  // live polling — paused while a drag is in progress so it can't yank a card mid-move
  useEffect(() => {
    const t = setInterval(() => {
      if (!dragging.current) reload();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [reload]);

  const move = useCallback(
    async (order, next) => {
      // Delivering needs the customer's code, and the code input lives in the order drawer. The
      // board used to PATCH straight to DELIVERED, the API refused it, and the operator got a red
      // toast with nowhere to type the digits — "the OTP field is shown only after clicking on the
      // order". Open the drawer instead; it has the input and calls /deliver properly. Same for a
      // card dragged into the Delivered column, which comes through here too.
      if (next === 'DELIVERED' && order.deliveryOtpPending) {
        setOpenId(order.id);
        return;
      }
      setBusy(order.id);
      try {
        await api.patch(`/admin/orders/${order.id}/status`, { status: next });
        toast(`${order.orderNumber} → ${titleCase(next)}`);
        reload();
      } catch (e) {
        toast(e.message || 'Could not update', 'err');
      } finally {
        setBusy(null);
      }
    },
    [reload],
  );

  function onDrop(targetStatus) {
    dragging.current = false;
    setOverCol(null);
    setTouchPicked(false);
    const payload = drag;
    setDrag(null);
    if (!payload) return;
    const items = payload.kind === 'group' ? payload.orders : [payload.order];
    const from = items[0]?.status;
    if (!from || from === targetStatus) return;
    if (!(ALLOWED[from] || []).includes(targetStatus)) {
      toast(`Can't move ${titleCase(from)} → ${titleCase(targetStatus)}`, 'err');
      return;
    }
    if (payload.kind === 'group') shipGroup(payload.orders, targetStatus);
    else move(payload.order, targetStatus);
  }

  /** Advance every order of one community (in one column) together — one action, one notification batch. */
  async function shipGroup(orders, next) {
    const ids = orders.map((o) => o.id);
    setBusy(`grp:${ids[0]}`);
    try {
      const r = await api.post('/admin/orders/advance', { orderIds: ids, status: next });
      // The server skips what it cannot advance and says why. Shipping a whole community to
      // Delivered used to report only the ones that went through, so an order still waiting on the
      // customer's code silently stayed behind with nothing naming it.
      const needCode = (r.skipped || []).filter((x) => x.reason === 'DELIVERY_PROOF_REQUIRED');
      toast(
        `${r.count} order${r.count !== 1 ? 's' : ''} → ${titleCase(next)} · ${r.notified} notified`,
      );
      if (needCode.length) {
        toast(
          `${needCode.length} still need the customer's code: ${needCode
            .map((x) => x.orderNumber)
            .filter(Boolean)
            .join(', ')}`,
          'err',
        );
        if (needCode[0]?.id) setOpenId(needCode[0].id);
      }
      reload();
    } catch (e) {
      toast(e.message || 'Could not advance', 'err');
    } finally {
      setBusy(null);
    }
  }

  /** Approve or decline a cancellation request. Approve → CANCELLED (server refunds + releases coupon). */
  async function decideCancel(order, decision) {
    // Approving refunds the customer at once: one stray click on the board should not do that.
    // And it asks why (Build List row 5) — "Cancelled by customer" unless something else is true.
    let why = null;
    if (decision === 'APPROVE') {
      why = await askRefundReason({
        message: `Approve the cancellation of ${order.orderNumber} and refund the customer?${order.cancelReason ? `\n\nThey said: “${order.cancelReason}”` : ''}`,
        okLabel: 'Approve and refund',
        defaultReason: 'CUSTOMER_CANCELLED',
        danger: true,
      });
      if (!why) return;
    }
    setBusy(`cancel:${order.id}`);
    try {
      await api.post(`/admin/orders/${order.id}/cancel-decision`, { decision, ...(why || {}) });
      toast(decision === 'APPROVE' ? 'Cancellation approved' : 'Request declined');
      reload();
    } catch (e) {
      toast(e.message || 'Could not update', 'err');
    } finally {
      setBusy(null);
    }
  }

  const byCommunity = (arr) => {
    const m = {};
    for (const o of arr) (m[o.address?.communityName || '—'] ||= []).push(o);
    return Object.entries(m).sort((a, b) => a[0].localeCompare(b[0]));
  };

  async function simulate() {
    setSimulating(true);
    try {
      const { order } = await api.post('/admin/orders/simulate');
      toast(`New order ${order.orderNumber} · ${order.customerName}`);
      reload();
    } catch (e) {
      toast(e.message || 'Could not simulate', 'err');
    } finally {
      setSimulating(false);
    }
  }

  async function downloadPacking() {
    // The day on screen, so the sheet matches the board (it used to mix every day's orders).
    const forDay = day === 'all' ? '' : `&date=${day}`;
    try {
      await api.download(
        `/admin/orders/export.xlsx?type=packing${forDay}`,
        `fooducia-packing-${day === 'all' ? 'all-days' : day}.xlsx`,
      );
      toast('Packing sheet exported');
    } catch (e) {
      toast(e.message || 'Could not export', 'err');
    }
  }

  const renderCard = (o, col) => (
    <div
      key={o.id}
      className={`ocard${drag?.order?.id === o.id ? (touchPicked ? ' ocard--picked' : ' ocard--drag') : ''}${freshIds.has(o.id) ? ' ocard--fresh' : ''}`}
      draggable
      onDragStart={() => {
        dragging.current = true;
        setDrag({ kind: 'order', order: o });
      }}
      onDragEnd={() => {
        dragging.current = false;
        setDrag(null);
        setOverCol(null);
      }}
      onTouchStart={(e) => startLongPress(e, { kind: 'order', order: o })}
      onTouchMove={moveTouch}
      onTouchEnd={endTouch}
      onClick={() => {
        if (suppressClick.current) {
          suppressClick.current = false;
          return;
        }
        if (drag) return; // a different card is picked up — this tap targets the column, not this card
        setOpenId(o.id);
      }}
    >
      <div className="hstack" style={{ justifyContent: 'space-between' }}>
        <span className="ocard__no">{o.orderNumber}</span>
        <span className="rupee" style={{ fontSize: 13 }}>
          {inr(o.totalPaise)}
        </span>
      </div>
      <div className="ocard__name">{o.customerName}</div>
      <div className="ocard__meta">
        <span>
          {o.address?.block} {o.address?.flat}
        </span>
        <span>
          {o.itemCount} items · {titleCase(o.window)}
        </span>
      </div>
      {/* Cash to take at the door, on the card itself — the person loading the van needs to know
          before they open anything, and it disappears the moment the money is in. */}
      {Number(o.codDuePaise) > 0 && (
        <div
          className="hstack"
          style={{
            justifyContent: 'space-between',
            marginTop: 8,
            padding: '5px 9px',
            borderRadius: 8,
            background: 'rgba(214,92,63,0.10)',
            border: '1px solid rgba(214,92,63,0.26)',
          }}
        >
          <span style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.3 }}>COLLECT CASH</span>
          <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--tomato)' }}>
            {inr(o.codDuePaise)}
          </span>
        </div>
      )}
      {col.next && (
        <button
          className="btn btn--primary btn--sm"
          style={{ width: '100%', marginTop: 11 }}
          disabled={busy === o.id}
          onClick={(e) => {
            e.stopPropagation();
            if (drag) return; // a card is picked up — this tap targets the column, not this button
            move(o, col.next);
          }}
        >
          {busy === o.id ? '…' : col.nextLabel}
        </button>
      )}
    </div>
  );

  /** One community collapsed into a single draggable card — drag it to advance the whole community. */
  const renderGroupCard = (community, orders, col) => {
    const total = orders.reduce((s, o) => s + Number(o.totalPaise), 0);
    const items = orders.reduce((s, o) => s + o.itemCount, 0);
    // What the van has to bring back from this community. Sums only what is still OWED, so a cash
    // order already settled at the door stops counting.
    const cashDue = orders.reduce((s, o) => s + Number(o.codDuePaise || 0), 0);
    const isBusy = busy === `grp:${orders[0].id}`;
    const isDragging =
      drag?.kind === 'group' &&
      drag.community === community &&
      drag.orders[0]?.status === col.status;
    const groupPayload = { kind: 'group', community, orders };
    return (
      <div
        key={community}
        className={`ocard commcard${isDragging ? (touchPicked ? ' ocard--picked' : ' ocard--drag') : ''}`}
        draggable
        onDragStart={() => {
          dragging.current = true;
          setDrag(groupPayload);
        }}
        onDragEnd={() => {
          dragging.current = false;
          setDrag(null);
          setOverCol(null);
        }}
        onTouchStart={(e) => startLongPress(e, groupPayload)}
        onTouchMove={moveTouch}
        onTouchEnd={endTouch}
      >
        <div
          className="hstack"
          style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}
        >
          <span className="commcard__name">{community}</span>
          <span className="commcard__badge">{orders.length}</span>
        </div>
        <div className="ocard__meta" style={{ marginTop: 4 }}>
          <span>
            {orders.length} order{orders.length !== 1 ? 's' : ''} · {items} items
          </span>
          <span className="rupee">{inr(total)}</span>
        </div>
        {/* Grouping by community is the DEFAULT view, so the cash total has to be here too — the
            badge on the individual card is invisible to anyone who never ungroups, which is the
            person actually loading the van. */}
        {cashDue > 0 && (
          <div
            className="hstack"
            style={{
              justifyContent: 'space-between',
              marginTop: 8,
              padding: '5px 9px',
              borderRadius: 8,
              background: 'rgba(214,92,63,0.10)',
              border: '1px solid rgba(214,92,63,0.26)',
            }}
          >
            <span style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.3 }}>COLLECT CASH</span>
            <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--tomato)' }}>
              {inr(cashDue)}
            </span>
          </div>
        )}
        <div className="commcard__list">
          {orders.slice(0, 4).map((o) => (
            <button
              key={o.id}
              className="commcard__row"
              onClick={() => {
                if (drag) return; // a card is picked up — this tap targets the column, not this row
                setOpenId(o.id);
              }}
            >
              <span>
                {o.address?.block} {o.address?.flat}
                {Number(o.codDuePaise) > 0 && (
                  <span
                    style={{ color: 'var(--tomato)', fontWeight: 700, marginLeft: 6, fontSize: 11 }}
                    title={`Collect ${inr(o.codDuePaise)} in cash`}
                  >
                    ₹
                  </span>
                )}
              </span>
              <span className="muted mono">{o.orderNumber}</span>
            </button>
          ))}
          {orders.length > 4 && (
            <div className="muted commcard__more">+{orders.length - 4} more</div>
          )}
        </div>
        {col.next && (
          <button
            className="btn btn--accent btn--sm"
            style={{ width: '100%', marginTop: 10 }}
            disabled={isBusy}
            onClick={() => {
              if (drag) return; // a card is picked up — this tap targets the column, not this button
              shipGroup(orders, col.next);
            }}
          >
            {isBusy ? '…' : `Ship all → ${titleCase(col.next)}`}
          </button>
        )}
      </div>
    );
  };

  /** A cancellation-request card — an action list item, not a drag target. */
  const renderCancelCard = (o) => {
    const isBusy = busy === `cancel:${o.id}`;
    return (
      <div key={o.id} className="ocard ocard--cancel" onClick={() => setOpenId(o.id)}>
        <div className="hstack" style={{ justifyContent: 'space-between' }}>
          <span className="ocard__no">{o.orderNumber}</span>
          <span className="rupee" style={{ fontSize: 13 }}>
            {inr(o.totalPaise)}
          </span>
        </div>
        <div className="ocard__name">{o.customerName}</div>
        <div className="ocard__meta">
          <span>
            {o.address?.communityName} · {o.address?.block} {o.address?.flat}
          </span>
        </div>
        <div className="hstack" style={{ marginTop: 8 }}>
          <span className={`badge st-${o.status}`} style={{ fontSize: 11 }}>
            <span className="badge__dot" />
            {titleCase(o.status)}
          </span>
        </div>
        {o.cancelReason && (
          <div className="muted" style={{ fontSize: 12, marginTop: 8 }}>
            Reason: {o.cancelReason}
          </div>
        )}
        <div className="hstack" style={{ gap: 8, marginTop: 11, width: '100%' }}>
          <button
            className="btn btn--primary btn--sm"
            style={{
              flex: 2,
              minWidth: 0,
              justifyContent: 'center',
              background: 'var(--tomato)',
              boxShadow: 'none',
            }}
            disabled={isBusy}
            onClick={(e) => {
              e.stopPropagation();
              decideCancel(o, 'APPROVE');
            }}
          >
            {isBusy ? '…' : 'Approve'}
          </button>
          <button
            className="btn btn--sm"
            style={{
              flex: 1,
              minWidth: 0,
              justifyContent: 'center',
              color: 'var(--ink)',
              background: 'var(--panel, #fff)',
              border: '1px solid var(--line)',
              boxShadow: 'none',
            }}
            disabled={isBusy}
            onClick={(e) => {
              e.stopPropagation();
              decideCancel(o, 'DECLINE');
            }}
          >
            Decline
          </button>
        </div>
      </div>
    );
  };

  return (
    <>
      <header className="topbar">
        <div>
          <h1 className="page-title">Fulfilment</h1>
          <p className="page-sub">
            {grouped
              ? 'Each community is one card — drag (or long-press, then tap a column) to ship it'
              : 'Live board · drag a card between columns, long-press on mobile, or tap advance'}
            <span className="live-dot" title="Auto-refreshing" />
          </p>
        </div>
        <div className="topbar__actions">
          <button
            className={`chip${grouped ? ' is-active' : ''}`}
            onClick={() => setGrouped((v) => !v)}
            title="Group orders by community and ship each together"
          >
            Group by community
          </button>
          {/* Demo helper only — the API refuses it in production, so don't show it there either. */}
          {import.meta.env.DEV && (
            <button className="btn btn--ghost" onClick={simulate} disabled={simulating}>
              <IconPlus size={17} /> {simulating ? 'Adding…' : 'Simulate incoming order'}
            </button>
          )}
          <button className="btn btn--accent" onClick={downloadPacking}>
            <IconDownload size={17} /> Packing sheet
          </button>
        </div>
      </header>

      {/* Rapture7 WP-13: harvested / running late — the tracker's staff taps. */}
      <MorningTaps />

      {/* Which delivery day the board is showing (see boardDays). */}
      <div
        className="hstack"
        style={{ gap: 8, flexWrap: 'wrap', marginBottom: 14 }}
        role="group"
        aria-label="Delivery day"
      >
        {days.map((d) => (
          <button
            key={d.date}
            className={`chip${day === d.date ? ' is-active' : ''}`}
            onClick={() => setPickedDay(d.date)}
            title={`${d.open} order(s) still to do, ${d.all} in all`}
          >
            {dayChipLabel(d.date, today)} · {d.open}
          </button>
        ))}
        <button
          className={`chip${day === 'all' ? ' is-active' : ''}`}
          onClick={() => setPickedDay('all')}
          title="Every day together, as the board used to be"
        >
          All days
        </button>
      </div>

      {touchPicked && drag && (
        <div className="pickup-banner">
          <span>
            {drag.kind === 'group' ? drag.community : drag.order.orderNumber} picked up — tap a
            highlighted column to move it
          </span>
          <button onClick={cancelPickup}>Cancel</button>
        </div>
      )}

      {error ? (
        <ErrorNote error={error} onRetry={reload} />
      ) : loading && !data ? (
        <div className="glass card">
          <div className="skeleton" style={{ height: 300 }} />
        </div>
      ) : (
        <div className="board">
          {(() => {
            const pickedFrom = drag
              ? drag.kind === 'group'
                ? drag.orders[0]?.status
                : drag.order.status
              : null;
            const validTargets = pickedFrom ? ALLOWED[pickedFrom] || [] : [];
            return COLUMNS.map((col) => (
              <div
                key={col.status}
                className={`glass board__col${overCol === col.status ? ' board__col--over' : ''}${touchPicked && validTargets.includes(col.status) ? ' board__col--target' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (overCol !== col.status) setOverCol(col.status);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(/** @type {Node} */ (e.relatedTarget)))
                    setOverCol((s) => (s === col.status ? null : s));
                }}
                onDrop={() => onDrop(col.status)}
                onClick={() => {
                  if (touchPicked && drag) onDrop(col.status);
                }}
              >
                <div className="board__colhead">
                  <span className={`badge st-${col.status}`}>
                    <span className="badge__dot" />
                    {col.title}
                  </span>
                  <span className="board__count">{cols[col.status].length}</span>
                </div>

                {cols[col.status].length === 0 ? (
                  <div className="board__empty">Drop here</div>
                ) : grouped ? (
                  byCommunity(cols[col.status]).map(([community, orders]) =>
                    renderGroupCard(community, orders, col),
                  )
                ) : (
                  cols[col.status].map((o) => renderCard(o, col))
                )}
              </div>
            ));
          })()}

          {/* Cancellation requests — always the final stack, flat list, not a drag target */}
          <div className="glass board__col board__col--cancel">
            <div className="board__colhead">
              <span className="badge st-CANCELLED">
                <span className="badge__dot" />
                Cancellation requests
              </span>
              <span className="board__count">{cancelReqs.length}</span>
            </div>
            {cancelReqs.length === 0 ? (
              <div className="board__empty">
                {day === 'all' ? 'No requests' : `No requests for ${shortDate(day)}`}
              </div>
            ) : (
              cancelReqs.map((o) => renderCancelCard(o))
            )}
            {cancelSplit.elsewhere > 0 && (
              <button
                type="button"
                className="btn btn--sm btn--ghost"
                style={{ marginTop: 8 }}
                onClick={() => setPickedDay('all')}
              >
                {cancelSplit.elsewhere} more on other days · show all days
              </button>
            )}
          </div>
        </div>
      )}

      {openId && <OrderDrawer id={openId} onClose={() => setOpenId(null)} onChanged={reload} />}
    </>
  );
}
