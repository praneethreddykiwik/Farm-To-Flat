/**
 * Alerts — everything the operators were told, in one place.
 *
 * Before this an alert ("Refund needs you", a cancellation request, a complaint) was a push on a
 * phone and nothing else: dismiss it and it was gone, with nowhere in the console to read it again
 * or to say it had been dealt with. Each line here is one problem; a refund that keeps failing is
 * one line that updates, with Razorpay's own reason and what to do about it.
 *
 * API: GET /admin/alerts · POST /admin/alerts/:id/done · POST /admin/alerts/:id/retry-refund
 * (admins and the owner).
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { promptAsk, useResource, toast } from '../lib/useApi.js';
import { api } from '../lib/api.js';
import { ErrorNote, TableSkeleton } from '../components/ui.jsx';
import { dateTime, inr } from '../lib/format.js';

/** What each kind of alert is called, and the page where it is dealt with. */
const KIND = {
  REFUND_FAILED: ['Refund', '/orders'],
  CANCEL_REQUEST: ['Cancellation request', '/orders'],
  ORDER_ISSUE: ['Complaint', '/complaints'],
  SUPPORT_TICKET: ['Support request', '/tickets'],
  PROCUREMENT_BUFFER: ['Buying cost', '/procurement'],
};
const TABS = [
  ['open', 'To do'],
  ['done', 'Done'],
];

function RefundDetail({ r }) {
  if (!r) return null;
  return (
    <div className="field__hint" style={{ marginTop: 8, lineHeight: 1.6 }}>
      <div>
        <strong>Why:</strong> {r.reason || 'Razorpay gave no reason.'}
      </div>
      {r.advice ? (
        <div>
          <strong>What to do:</strong> {r.advice}
        </div>
      ) : null}
      {r.orderTotalPaise ? (
        <div style={{ marginTop: 6 }}>
          <strong>The money:</strong> order total {inr(r.orderTotalPaise)}
          {Number(r.paidFromWalletPaise) > 0
            ? ` = ${inr(r.paidFromWalletPaise)} from wallet (returned to the wallet when it was cancelled) + card/UPI`
            : ''}
          {(r.orderPayments || []).map((p) => (
            <div key={p.id}>
              {p.kind === 'ITEMS_ADDED_LATER' ? 'Items added later' : 'Order payment'}:{' '}
              {inr(p.amountPaise)} through Razorpay
              {Number(p.refundedPaise) > 0
                ? ` · ${inr(p.refundedPaise)} refunded`
                : ' · not refunded'}
              {p.id === r.paymentId ? '  ← this alert' : ''}
            </div>
          ))}
          <div>Still to refund on this payment: {inr(r.amountPaise)}</div>
          {r.razorpayPaymentId ? (
            <div>
              Razorpay payment id: <code>{r.razorpayPaymentId}</code>
            </div>
          ) : null}
          {r.gatewayCanRead === false ? (
            <div>This server uses {r.keyMode} keys and they cannot open this payment.</div>
          ) : null}
        </div>
      ) : null}
      <div>
        Tried {r.attempts} of {r.maxAttempts} times
        {r.lastTriedAt ? ` · last ${dateTime(r.lastTriedAt)}` : ''}
        {r.resolved
          ? ' · refunded'
          : r.stopped
            ? ' · no more automatic tries'
            : r.nextRetryAt
              ? ` · next ${dateTime(r.nextRetryAt)}`
              : ''}
      </div>
    </div>
  );
}

export function Alerts() {
  const [tab, setTab] = useState('open');
  const [busy, setBusy] = useState(null);
  const { data, loading, error, reload } = useResource(`/admin/alerts?status=${tab}`);
  const rows = data?.alerts || [];

  const markDone = async (a) => {
    const note = await promptAsk('What was done about it? (optional — kept with the alert)', {
      maxLength: 300,
      okLabel: 'Mark done',
    });
    if (note === null) return;
    setBusy(a.id);
    try {
      await api.post(`/admin/alerts/${a.id}/done`, note.trim() ? { note: note.trim() } : {});
      toast('Marked as done');
      reload();
    } catch (e) {
      toast(e?.message || 'Could not save that', 'err');
    } finally {
      setBusy(null);
    }
  };

  const retry = async (a) => {
    setBusy(a.id);
    try {
      const { result } = await api.post(`/admin/alerts/${a.id}/retry-refund`);
      if (result.ok)
        toast(
          result.code === 'ALREADY_REFUNDED'
            ? 'Razorpay shows this is already refunded'
            : `Refunded ${inr(result.refundedPaise)}`,
        );
      else toast(`Still not refunded: ${result.reason || 'Razorpay refused'}`, 'err');
      reload();
    } catch (e) {
      toast(e?.message || 'Could not try the refund', 'err');
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <header className="topbar">
        <div>
          <h1 className="page-title">Alerts</h1>
          <p className="page-sub">
            Everything the team was told that needs someone to look: refunds that did not go
            through, cancellation requests, complaints and support requests. Mark each one done when
            it has been dealt with.
          </p>
        </div>
      </header>

      <div className="glass card reveal" style={{ marginBottom: 16 }}>
        <div className="hstack" style={{ gap: 8, flexWrap: 'wrap' }}>
          {TABS.map(([k, label]) => (
            <button
              key={k}
              type="button"
              className={`btn btn--sm ${tab === k ? 'btn--primary' : 'btn--ghost'}`}
              aria-pressed={tab === k}
              onClick={() => setTab(k)}
            >
              {label}
              {data ? ` (${k === 'open' ? data.openCount : data.doneCount})` : ''}
            </button>
          ))}
          <button type="button" className="btn btn--sm btn--ghost" onClick={reload}>
            Refresh
          </button>
        </div>
      </div>

      {error ? (
        <ErrorNote error={error} onRetry={reload} />
      ) : loading && !data ? (
        <div className="glass card">
          <TableSkeleton rows={5} />
        </div>
      ) : rows.length === 0 ? (
        <div className="glass card empty">
          {tab === 'open' ? 'Nothing needs you right now.' : 'Nothing has been marked done yet.'}
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 12 }}>
          {rows.map((a) => {
            const [kind, page] = KIND[a.type] || ['Alert', null];
            const isRefund = a.type === 'REFUND_FAILED' && a.refund && !a.refund.resolved;
            return (
              <div key={a.id} className="glass card reveal">
                <div
                  className="hstack"
                  style={{ justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}
                >
                  <div className="muted">
                    {kind} · {dateTime(a.updatedAt)}
                    {a.count > 1 ? ` · told ${a.count} times since ${dateTime(a.createdAt)}` : ''}
                  </div>
                  <div className="hstack" style={{ gap: 8, flexWrap: 'wrap' }}>
                    {page ? (
                      <Link className="btn btn--sm btn--ghost" to={page}>
                        Open {kind.toLowerCase()}s
                      </Link>
                    ) : null}
                    {a.status === 'OPEN' && isRefund ? (
                      <button
                        type="button"
                        className="btn btn--sm btn--ghost"
                        disabled={busy === a.id}
                        onClick={() => retry(a)}
                      >
                        Retry refund now
                      </button>
                    ) : null}
                    {a.status === 'OPEN' ? (
                      <button
                        type="button"
                        className="btn btn--sm btn--primary"
                        disabled={busy === a.id}
                        onClick={() => markDone(a)}
                      >
                        Mark done
                      </button>
                    ) : null}
                  </div>
                </div>
                <div style={{ marginTop: 8 }}>
                  <strong>{a.title}</strong>
                </div>
                <div style={{ marginTop: 4 }}>{a.body}</div>
                <RefundDetail r={a.refund} />
                {a.status !== 'OPEN' ? (
                  <div className="field__hint" style={{ marginTop: 8 }}>
                    Done {a.doneAt ? dateTime(a.doneAt) : ''}
                    {a.doneBy ? ` by ${a.doneBy}` : ''}
                    {a.doneNote ? ` — ${a.doneNote}` : ''}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
