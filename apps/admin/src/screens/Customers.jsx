/**
 * Customers — everyone who has ordered, and which of their orders each one was.
 *
 * The question this answers is "is this their first order, their second, or their twentieth?" —
 * across the whole book on the list, and order by order when a customer is opened.
 *
 * It is the one screen that sets every customer side by side, so it is built to show as little of
 * each as the job needs:
 *
 *   - The list has a name, the last four digits of a number, and a community. Never the whole
 *     number, never a flat.
 *   - A customer's history has what they ordered and what became of it. Where it went and who was
 *     rung are on the order itself, for the people delivering it.
 *   - The whole number is one deliberate step away: say why it is needed, and it is shown — and the
 *     asking is written to the audit trail, as is opening anyone's history at all.
 *   - Someone who deleted their account keeps their orders (the tax record must stand) and loses
 *     their name and number, here as everywhere.
 *
 * There is no export, and there should not be one: these numbers were given to have vegetables
 * delivered, not to be messaged. Marketing to customers needs a consent nobody has been asked for.
 */
import { RefundReasonList } from '../components/RefundReason.jsx';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast, usePager, useResource } from '../lib/useApi.js';
import { api } from '../lib/api.js';
import { viewOnlyNow } from '../lib/nav-access.js';
import {
  Drawer as UiDrawer,
  ErrorNote,
  Pager,
  Stat,
  StatusBadge,
  TableSkeleton,
} from '../components/ui.jsx';
import { IconReceipt, IconSearch, IconShield, IconUsers } from '../components/icons.jsx';
import { dateTime, inr, ordinal, shortDate } from '../lib/format.js';
import { DateRange, rangeLabel, useDateRange } from '../components/business.jsx';
import {
  AccountDrawer,
  AccountPanel,
  DeletionsDrawer,
  MobileLookup,
  SignupAnswers,
  hasAccount,
} from './CustomerAccount.jsx';

/** Drawers are portalled to <body> so no card's stacking layer paints over them. */
const Drawer = (props) => createPortal(<UiDrawer {...props} />, document.body);

const WITHIN = [
  { key: '', label: 'Any' },
  { key: '7', label: 'Within 7 days' },
  { key: '30', label: 'Within 30 days' },
];

/** "3.5 days" / "—" */
const days = (n) =>
  n == null ? (
    <span className="muted">—</span>
  ) : (
    `${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 1 })} ${Number(n) === 1 ? 'day' : 'days'}`
  );

const TABS = [
  { key: 'ALL', label: 'Everyone', has: () => true },
  { key: 'FIRST', label: 'First order', has: (c) => c.stage === 'FIRST' },
  { key: 'SECOND', label: 'Second order', has: (c) => c.stage === 'SECOND' },
  { key: 'REGULAR', label: 'Three or more', has: (c) => c.stage === 'REGULAR' },
];

/** Where a customer stands, in a word. */
function StageChip({ customer }) {
  const text =
    customer.stage === 'FIRST'
      ? '1st order'
      : customer.stage === 'SECOND'
        ? '2nd order'
        : `${customer.orders} orders`;
  return <span className={`cust__stage cust__stage--${customer.stage}`}>{text}</span>;
}

const whoIs = (c) => (c.erased ? 'Deleted account' : c.name || 'No name given');

export function Customers() {
  const [q, setQ] = useState('');
  const [asked, setAsked] = useState('');
  // The search runs on the server, because a mobile number can only be matched there — this page
  // never holds one. Wait for a pause in typing before asking.
  useEffect(() => {
    const t = setTimeout(() => setAsked(q.trim()), 320);
    return () => clearTimeout(t);
  }, [q]);
  // Date range like a bank statement: who ordered between these dates. "Came back within" keeps
  // only customers whose second order followed their first within that many days.
  const dr = useDateRange('all');
  const [within, setWithin] = useState('');
  const query = new URLSearchParams();
  if (asked) query.set('q', asked);
  if (dr.range.from) {
    query.set('from', dr.range.from);
    query.set('to', dr.range.to);
  }
  if (within) query.set('secondWithin', within);
  // WP-7: test households (staff, app review, marked) are hidden unless asked for.
  const [showTest, setShowTest] = useState(false);
  if (showTest) query.set('test', 'show');
  const qstr = query.toString();
  const ranged = !!dr.range.from;
  const { data, loading, error, reload } = useResource(`/admin/customers${qstr ? `?${qstr}` : ''}`);
  const customers = useMemo(() => data?.customers || [], [data]);
  const [tab, setTab] = useState('ALL');
  const [openKey, setOpenKey] = useState(/** @type {string|null} */ (null));
  const shown = useMemo(
    () => customers.filter(TABS.find((t) => t.key === tab)?.has || (() => true)),
    [customers, tab],
  );
  const pager = usePager(shown, 25, `${tab}|${qstr}`);
  const totals = data?.totals;
  // Account management: an account found by its number (it may have no orders), and every account
  // waiting out its 60 days before erasure.
  const [found, setFound] = useState(/** @type {any} */ (null));
  const [showDeletions, setShowDeletions] = useState(false);
  const deletions = useResource(viewOnlyNow() ? null : '/admin/deletions');
  const deletionCount = deletions.data?.deletions?.length || 0;
  const accountChanged = () => {
    deletions.reload();
    reload();
  };

  return (
    <>
      <header className="topbar">
        <div>
          <h1 className="page-title">Customers</h1>
          <p className="page-sub">Everyone who has ordered, and which order they are on.</p>
        </div>
        <div className="hstack" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          {!viewOnlyNow() && <MobileLookup onFound={setFound} />}
          <button data-write className="btn btn--ghost" onClick={() => setShowDeletions(true)}>
            Scheduled deletions
            {deletionCount > 0 && <span className="chip__count">{deletionCount}</span>}
          </button>
        </div>
      </header>

      {error ? (
        <ErrorNote error={error} onRetry={reload} />
      ) : !data ? (
        <div className="glass card">
          <TableSkeleton rows={6} />
        </div>
      ) : (
        <>
          <div className="stat-grid stagger">
            <Stat
              icon={<IconUsers size={20} />}
              value={totals.customers.toLocaleString('en-IN')}
              label="Customers who have ordered"
              tint="sprout"
            />
            <Stat
              icon={<IconReceipt size={20} />}
              value={totals.first.toLocaleString('en-IN')}
              label="On their first order"
            />
            <Stat
              icon={<IconReceipt size={20} />}
              value={totals.second.toLocaleString('en-IN')}
              label="On their second"
            />
            <Stat
              icon={<IconReceipt size={20} />}
              value={totals.regular.toLocaleString('en-IN')}
              label="Three orders or more"
            />
          </div>
          {totals.cameBackPct !== null && (
            <p className="cust__lead">
              <b>{totals.cameBackPct}%</b> of the people who have ordered came back and ordered
              again.
            </p>
          )}

          <div style={{ marginTop: 18 }}>
            <DateRange dr={dr} allowAll />
          </div>
          <div className="hstack" style={{ gap: 8, flexWrap: 'wrap', marginTop: -6 }}>
            <span className="muted" style={{ fontSize: 12.5, fontWeight: 600 }}>
              Came back for a 2nd order:
            </span>
            {WITHIN.map((w) => (
              <button
                key={w.key || 'any'}
                className={`chip${within === w.key ? ' is-active' : ''}`}
                onClick={() => setWithin(w.key)}
              >
                {w.label}
              </button>
            ))}
            <button
              className={`chip${showTest ? ' is-active' : ''}`}
              title="Staff numbers, app-review numbers and households marked as test are left out of every report. Show them here to mark or unmark one."
              onClick={() => setShowTest((v) => !v)}
            >
              {showTest ? 'Showing test households' : 'Show test households'}
            </button>
          </div>

          <div
            className="hstack"
            style={{ gap: 8, margin: '14px 0 14px', flexWrap: 'wrap', alignItems: 'center' }}
          >
            {TABS.map((t) => (
              <button
                key={t.key}
                className={`chip${tab === t.key ? ' is-active' : ''}`}
                onClick={() => setTab(t.key)}
              >
                {t.label}
                <span className="chip__count">{customers.filter(t.has).length}</span>
              </button>
            ))}
            <div className="cust__search">
              <IconSearch size={15} />
              <input
                className="field__input"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Name, order number or mobile"
                aria-label="Search customers"
              />
            </div>
          </div>

          <div
            className="glass card reveal"
            style={{ padding: 0, opacity: loading ? 0.6 : 1, transition: 'opacity 160ms' }}
          >
            {customers.length === 0 ? (
              <div className="empty">
                {asked || ranged || within ? (
                  <>
                    <p style={{ fontWeight: 600, color: 'var(--ink-2)' }}>
                      {asked
                        ? `Nobody matches “${asked}”${ranged || within ? ' with these filters' : ''}.`
                        : `Nobody matches these filters${ranged ? ` for ${rangeLabel(dr.range)}` : ''}.`}
                    </p>
                    <p style={{ marginTop: 6 }}>
                      {asked
                        ? 'Try a name, an order number, or at least four digits of a mobile number.'
                        : 'Widen the dates, or set “Came back” to Any.'}
                    </p>
                  </>
                ) : (
                  <>
                    <p style={{ fontWeight: 600, color: 'var(--ink-2)' }}>No orders yet.</p>
                    <p style={{ marginTop: 6 }}>
                      A customer appears here the moment their first order is placed.
                    </p>
                  </>
                )}
              </div>
            ) : shown.length === 0 ? (
              <div className="empty">Nobody is at this stage yet.</div>
            ) : (
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      <th>Customer</th>
                      <th>Community</th>
                      <th>On their</th>
                      <th className="num">Delivered</th>
                      <th>First order</th>
                      <th>Latest order</th>
                      <th className="num">Spent</th>
                      {ranged && <th className="num">Orders in range</th>}
                      <th className="num">Days to 2nd order</th>
                      <th className="num">Avg days between orders</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pager.slice.map((c) => (
                      <tr
                        key={c.key}
                        className="demand__row"
                        onClick={() => setOpenKey(c.key)}
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setOpenKey(c.key);
                          }
                        }}
                        aria-label={`${whoIs(c)}: ${c.orders} ${c.orders === 1 ? 'order' : 'orders'}`}
                      >
                        <td>
                          <div
                            className="data__name"
                            style={{
                              fontWeight: 600,
                              color: c.erased ? 'var(--ink-3)' : undefined,
                            }}
                          >
                            {whoIs(c)}
                          </div>
                          <div className="muted mono" style={{ fontSize: 12 }}>
                            {c.erased ? 'No details kept' : c.mobileMasked || 'No number'}
                          </div>
                        </td>
                        <td className="data__name">
                          {c.community || <span className="muted">—</span>}
                        </td>
                        <td>
                          <StageChip customer={c} />
                          {showTest && !viewOnlyNow() && (
                            <button
                              className="btn btn--sm"
                              style={{ marginLeft: 6, color: c.test ? 'var(--tomato)' : undefined }}
                              onClick={async (e) => {
                                e.stopPropagation();
                                try {
                                  await api.post(
                                    `/admin/households/${encodeURIComponent(c.key)}/test`,
                                    {
                                      test: !c.test,
                                    },
                                  );
                                  toast(c.test ? 'Counted in reports again' : 'Marked as test');
                                  reload();
                                } catch (err) {
                                  toast(err.message || 'Could not save', 'err');
                                }
                              }}
                            >
                              {c.test ? 'Test · undo' : 'Mark test'}
                            </button>
                          )}
                        </td>
                        <td className="num">
                          {c.delivered}
                          {c.cancelled > 0 && (
                            <span className="muted" style={{ fontSize: 12 }}>
                              {' '}
                              · {c.cancelled} cancelled
                            </span>
                          )}
                        </td>
                        <td className="data__name">{dateTime(c.firstOrderAt)}</td>
                        <td>
                          <div className="data__name">{dateTime(c.lastOrderAt)}</div>
                          <div style={{ marginTop: 4 }}>
                            <StatusBadge status={c.lastStatus} />
                          </div>
                        </td>
                        <td className="num" style={{ fontWeight: 600 }}>
                          {c.spentPaise ? inr(c.spentPaise) : <span className="muted">—</span>}
                        </td>
                        {ranged && <td className="num">{c.ordersInRange ?? 0}</td>}
                        <td className="num">{days(c.daysToSecond)}</td>
                        <td className="num">{days(c.avgDaysBetween)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <Pager {...pager} onPage={pager.setPage} />
          </div>

          <p className="field__hint cust__note">
            <IconShield size={14} />
            <span>
              Shown to serve and support customers, and to see how many come back. It is not a
              contact list: numbers stay hidden until one is needed, opening a customer and showing
              a number are both recorded, and there is no export. A customer who deletes their
              account stays in the counts without a name or number.
            </span>
          </p>
        </>
      )}

      {openKey && (
        <CustomerDrawer
          customerKey={openKey}
          reasons={data?.reasons || {}}
          onClose={() => setOpenKey(null)}
          onAccountChanged={accountChanged}
        />
      )}
      {found && (
        <AccountDrawer account={found} onClose={() => setFound(null)} onChanged={accountChanged} />
      )}
      {showDeletions && (
        <DeletionsDrawer
          data={deletions.data}
          error={deletions.error}
          reload={deletions.reload}
          onOpen={(d) => {
            setShowDeletions(false);
            setFound({ key: d.key, name: d.name, mobileMasked: d.mobileMasked });
          }}
          onClose={() => setShowDeletions(false)}
        />
      )}
    </>
  );
}

function CustomerDrawer({ customerKey, reasons, onClose, onAccountChanged }) {
  const { data, loading, error, reload } = useResource(
    `/admin/customers/${encodeURIComponent(customerKey)}`,
  );
  const c = data?.customer;
  const orders = data?.orders || [];

  return (
    <Drawer
      title={c ? whoIs(c) : 'Customer'}
      subtitle={
        c
          ? `${c.orders} ${c.orders === 1 ? 'order' : 'orders'} · first on ${dateTime(c.firstOrderAt)}`
          : undefined
      }
      onClose={onClose}
      footer={null}
    >
      {error ? (
        <ErrorNote error={error} onRetry={reload} />
      ) : loading && !data ? (
        <TableSkeleton rows={5} />
      ) : (
        <>
          <dl className="demand__facts" style={{ margin: 0 }}>
            <div className="demand__fact">
              <dt>On their</dt>
              <dd>{c.orders === 1 ? '1st order' : `${ordinal(c.orders)} order`}</dd>
            </div>
            <div className="demand__fact">
              <dt>Delivered</dt>
              <dd>
                {c.delivered}
                {c.inHand > 0 && ` · ${c.inHand} on the way`}
              </dd>
            </div>
            <div className="demand__fact">
              <dt>Spent</dt>
              <dd>{c.spentPaise ? inr(c.spentPaise) : '—'}</dd>
            </div>
            <div className="demand__fact">
              <dt>Community</dt>
              <dd>{c.community || '—'}</dd>
            </div>
          </dl>

          <section className="demand__section">
            <h4>Contact</h4>
            {c.erased ? (
              <p className="field__hint" style={{ margin: 0 }}>
                This customer deleted their account. Their orders are kept because the tax record
                has to be; their name and number were removed and are not shown anywhere.
              </p>
            ) : (
              <Contact customerKey={customerKey} masked={c.mobileMasked} reasons={reasons} />
            )}
          </section>

          {data?.signupAnswers && (
            <section className="demand__section">
              <h4>Sign-up answers</h4>
              <SignupAnswers answers={data.signupAnswers} />
            </section>
          )}

          {hasAccount(customerKey) && !c.erased && !viewOnlyNow() && (
            <section className="demand__section">
              <h4>Account</h4>
              <AccountPanel
                customerKey={customerKey}
                orders={orders}
                onChanged={() => {
                  // The heading and the figures above come from this drawer's own copy.
                  reload();
                  onAccountChanged?.();
                }}
              />
            </section>
          )}

          {/* Build List rows 4 + 5: bags still with them, and every refund with its reason. The
              Account panel above already lists the refunds, so they repeat here only when that
              panel is not shown (a View-only login, or an erased account). */}
          {(() => {
            const accountShown = hasAccount(customerKey) && !c.erased && !viewOnlyNow();
            const refunds = accountShown ? [] : data.refundReasons || [];
            if (Number(data.bagsHeld) === 0 && refunds.length === 0) return null;
            return (
              <section className="demand__section">
                <h4>{refunds.length ? 'Bags and refunds' : 'Bags'}</h4>
                {Number(data.bagsHeld) !== 0 && (
                  <p style={{ margin: '0 0 8px', fontSize: 13.5 }}>
                    Bags with them now: <b>{data.bagsHeld}</b>
                  </p>
                )}
                {refunds.length > 0 && <RefundReasonList rows={refunds} showOrder />}
              </section>
            );
          })()}

          <section className="demand__section">
            <h4>Orders — newest first</h4>
            <ol className="cust__orders">
              {orders.map((o) => (
                <li key={o.id} className="cust__order">
                  <div className={`cust__no${o.n === 1 ? ' cust__no--first' : ''}`}>
                    {o.label.replace(' order', '')}
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div className="hstack" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <span className="mono" style={{ fontWeight: 600 }}>
                        {o.orderNumber}
                      </span>
                      <StatusBadge status={o.status} />
                      {o.paymentMethod === 'COD' && <span className="cust__tag">Cash</span>}
                      {o.couponCode && <span className="cust__tag">{o.couponCode}</span>}
                    </div>
                    <div className="muted" style={{ fontSize: 12.5, marginTop: 4 }}>
                      Placed {dateTime(o.placedAt)}
                      {o.deliveryDate && ` · for ${shortDate(o.deliveryDate)}`}
                      {o.community && ` · ${o.community}`}
                    </div>
                    <div style={{ fontSize: 13, marginTop: 4, overflowWrap: 'anywhere' }}>
                      {o.items || `${o.itemCount} items`}
                    </div>
                  </div>
                  <div className="cust__amount">{inr(o.totalPaise)}</div>
                </li>
              ))}
            </ol>
          </section>

          <p className="field__hint" style={{ marginTop: 18 }}>
            Opening this was recorded. The flat an order went to, and the number that was rung, are
            on the order itself under Orders.
          </p>
        </>
      )}
    </Drawer>
  );
}

/**
 * The number, one deliberate step away. Hidden by default; shown for a stated reason, once per
 * opening of the drawer — closing it hides the number again.
 */
function Contact({ customerKey, masked, reasons }) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [mobile, setMobile] = useState(/** @type {string|null} */ (null));

  async function show() {
    if (!reason) return;
    setBusy(true);
    try {
      const r = await api.post(`/admin/customers/${encodeURIComponent(customerKey)}/contact`, {
        reason,
      });
      setMobile(r.mobile);
      setAsking(false);
    } catch (e) {
      toast(e.message || 'Could not show the number.', 'err');
    } finally {
      setBusy(false);
    }
  }

  if (mobile) {
    return (
      <div className="demand__confirm">
        <div className="mono" style={{ fontSize: 18, fontWeight: 600, userSelect: 'all' }}>
          +91 {mobile.slice(0, 5)} {mobile.slice(5)}
        </div>
        <p className="field__hint" style={{ margin: '6px 0 0' }}>
          Shown for: {reasons[reason] || reason}. Recorded against your name. Use it for that, and
          nothing else.
        </p>
      </div>
    );
  }

  return (
    <div className="demand__confirm">
      <div className="hstack" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <span className="mono" style={{ fontSize: 16, fontWeight: 600 }}>
          {masked || 'No number on record'}
        </span>
        {masked && !asking && (
          <button data-write className="btn btn--ghost btn--sm" onClick={() => setAsking(true)}>
            Show number
          </button>
        )}
      </div>
      {asking && (
        <div style={{ marginTop: 12 }}>
          <label className="field" style={{ margin: 0 }}>
            <span className="field__label">What do you need it for?</span>
            <select
              className="field__select"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              autoFocus
            >
              <option value="">Choose a reason</option>
              {Object.entries(reasons).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <div className="hstack" style={{ gap: 8, marginTop: 10, alignItems: 'center' }}>
            <button className="btn btn--primary btn--sm" onClick={show} disabled={!reason || busy}>
              {busy ? 'Showing…' : 'Show it'}
            </button>
            <button className="btn btn--ghost btn--sm" onClick={() => setAsking(false)}>
              Cancel
            </button>
            <span className="field__hint" style={{ margin: 0 }}>
              This is recorded, with the reason.
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
