/**
 * Friday report — the eleven numbers in Rapture7's Developer Tracking Brief (19 Nov 2026), for one
 * Monday–Sunday week, plus what feeds them:
 *
 *   Report           the eleven metrics, and the weekly export (xlsx: Metrics, Orders, Customers,
 *                    Events). Households are one-way keys — no names, numbers or flats — so the
 *                    file can go to the agency as it is.
 *   Counter sessions when and where a counter ran, and who staffed it — "assisted first orders per
 *                    session" is measured against these.
 *   Events           the tracking events as they arrive (sign-in, order placed, delivered, …).
 *   Offer & reminder the launch offer (OFF until approved), the 5 PM reminder, morning capacity.
 *
 * API: GET /admin/report/weekly(.xlsx)?week=YYYY-MM-DD, /admin/growth/counter-sessions,
 * GET /admin/events, GET|PUT /admin/business/settings/:name.
 */
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { confirmAsk, toast, useResource } from '../lib/useApi.js';
import { api } from '../lib/api.js';
import { viewOnlyNow } from '../lib/nav-access.js';
import { Drawer as UiDrawer, ErrorNote, Needed, Stat, TableSkeleton } from '../components/ui.jsx';
import {
  IconDownload,
  IconEdit,
  IconPlus,
  IconRupee,
  IconTrash,
  IconTrend,
  IconTruck,
  IconUsers,
} from '../components/icons.jsx';
import { Bar, SetupBanner, Tabs, addDays, istToday, pctText } from '../components/business.jsx';
import { EventSwitches, LinksTab, MoreSettings, deleteEvent } from './ReportControls.jsx';
import { dateTime, inr, inrSigned, shortDate, titleCase } from '../lib/format.js';

/**
 * Drawers are portalled to <body>: the cards they open from are their own stacking layers, so a
 * drawer rendered inside one was painted under the cards that come after it.
 */
const Drawer = (props) => createPortal(<UiDrawer {...props} />, document.body);

const TABS = [
  { key: 'report', label: 'Report' },
  { key: 'links', label: 'Links & QR' },
  { key: 'sessions', label: 'Counter sessions' },
  { key: 'events', label: 'Events' },
  { key: 'settings', label: 'Settings' },
];

/** Monday of the week that holds `iso`. */
function mondayOf(iso) {
  const wd = (new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7;
  return addDays(iso, -wd);
}

// Signed: a week that lost money reads "−₹1,850", not "₹-1,850".
const rupees = (paise) => (paise == null ? '—' : inrSigned(paise));

export function Report() {
  const [tab, setTab] = useState('report');
  // The default is the week that holds yesterday — on a Friday, the week so far.
  const [week, setWeek] = useState(() => mondayOf(addDays(istToday(), -1)));
  return (
    <>
      <header className="topbar">
        <div>
          <h1 className="page-title">Friday report</h1>
          <p className="page-sub">
            The tracking brief’s eleven numbers, week of {shortDate(week)} to{' '}
            {shortDate(addDays(week, 6))}.
          </p>
        </div>
        <div className="hstack" style={{ gap: 8 }}>
          <button className="btn" onClick={() => setWeek((w) => addDays(w, -7))}>
            ← Previous week
          </button>
          <button
            className="btn"
            disabled={addDays(week, 7) > istToday()}
            onClick={() => setWeek((w) => addDays(w, 7))}
          >
            Next week →
          </button>
        </div>
      </header>
      <SetupBanner />
      <Tabs tabs={TABS} value={tab} onChange={setTab} />
      {tab === 'report' && <WeeklyReport week={week} />}
      {tab === 'links' && <LinksTab week={week} />}
      {tab === 'sessions' && <CounterSessions week={week} />}
      {tab === 'events' && <Events week={week} />}
      {tab === 'settings' && <OfferSettings />}
    </>
  );
}

function Card({ title, children, hint = null, action = null }) {
  return (
    <div className="glass card reveal">
      {(title || action) && (
        <div
          className="card__head"
          style={
            action ? { justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' } : undefined
          }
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

function KeyTable({ rows, label = 'Group', value = 'Count', fmt = (x) => x, keyFmt = (k) => k }) {
  if (!rows || rows.length === 0)
    return (
      <div className="empty" style={{ padding: '20px 12px' }}>
        Nothing this week.
      </div>
    );
  return (
    <div className="table-wrap">
      <table className="data">
        <thead>
          <tr>
            <th>{label}</th>
            <th style={{ textAlign: 'right' }}>{value}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>{keyFmt(r.key)}</td>
              <td style={{ textAlign: 'right' }} className="mono">
                {fmt(r.n)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── the eleven metrics ──────────────────────────────────────────────────────

function WeeklyReport({ week }) {
  const { data: r, error, reload, loading } = useResource(`/admin/report/weekly?week=${week}`);
  const [busy, setBusy] = useState(false);
  async function exportXlsx() {
    setBusy(true);
    try {
      await api.download(`/admin/report/weekly.xlsx?week=${week}`, `fooducia-weekly-${week}.xlsx`);
      toast('Weekly export downloaded');
    } catch (e) {
      toast(e.message || 'Could not download the export.', 'err');
    } finally {
      setBusy(false);
    }
  }
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!r) return <TableSkeleton rows={8} />;
  return (
    <div className="vstack" style={{ gap: 16, opacity: loading ? 0.6 : 1 }}>
      <div
        className="hstack"
        style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}
      >
        <p className="field__hint" style={{ margin: 0 }}>
          Generated {dateTime(r.generatedAt)}. Households in the export are one-way keys — no names,
          phone numbers or flats.
        </p>
        <button className="btn btn--primary" data-read onClick={exportXlsx} disabled={busy}>
          <IconDownload size={17} /> {busy ? 'Preparing…' : 'Download weekly export (.xlsx)'}
        </button>
      </div>

      <div className="stat-grid stagger">
        <Stat
          icon={<IconUsers size={20} />}
          tint="sprout"
          value={r.northStar.households}
          label="1 · Households that ordered this week"
        />
        <Stat
          icon={<IconUsers size={20} />}
          value={r.assisted.perSession ?? '—'}
          label="2 · Assisted first orders per counter session"
        />
        <Stat
          icon={<IconTrend size={20} />}
          value={pctText(r.secondOrder.within7Pct)}
          label="3 · Second order within 7 days of first delivery"
        />
        <Stat
          icon={<IconTrend size={20} />}
          value={r.threeWeeks.households}
          label="4 · Households ordering three weeks running"
        />
      </div>

      <div className="grid-2 grid-2--even">
        <Card
          title="1 · Ordering households by community"
          hint="The north star: households that placed at least one order this week."
        >
          <KeyTable rows={r.northStar.byCommunity} label="Community" value="Households" />
        </Card>
        <Card
          title="2 · Counter sessions"
          hint="First orders during a session at that community, or tagged with a promoter who staffed it. Scans are anonymous QR counts."
        >
          {r.assisted.rows.length === 0 ? (
            <div className="empty" style={{ padding: '20px 12px' }}>
              No counter sessions logged this week. Add them on the Counter sessions tab.
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>Session</th>
                    <th style={{ textAlign: 'right' }}>Scans</th>
                    <th style={{ textAlign: 'right' }}>First orders</th>
                    <th style={{ textAlign: 'right' }}>Delivered</th>
                    <th style={{ textAlign: 'right' }}>Second orders</th>
                    <th style={{ textAlign: 'right' }}>Cost / first order</th>
                  </tr>
                </thead>
                <tbody>
                  {r.assisted.rows.map((s) => (
                    <tr key={s.id}>
                      <td>
                        {s.community}
                        <div className="muted" style={{ fontSize: 12 }}>
                          {shortDate(s.date)} · {s.start}–{s.end}
                          {s.promoters ? ` · ${s.promoters}` : ''}
                        </div>
                      </td>
                      <td style={{ textAlign: 'right' }} className="mono">
                        {s.scans}
                      </td>
                      <td style={{ textAlign: 'right' }} className="mono">
                        {s.assistedFirstOrders}
                      </td>
                      <td style={{ textAlign: 'right' }} className="mono">
                        {s.deliveredFirstOrders ?? '—'}
                      </td>
                      <td style={{ textAlign: 'right' }} className="mono">
                        {s.secondOrders ?? '—'}
                      </td>
                      <td style={{ textAlign: 'right' }} className="mono">
                        {s.costPerFirstOrderPaise == null ? '—' : inr(s.costPerFirstOrderPaise)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>

      <div className="grid-2 grid-2--even">
        <Card
          title="3 · Second order, by week of first delivery"
          hint={`Judged once the window has passed. 7 days: ${r.secondOrder.hit7}/${r.secondOrder.eligible7}. 30 days: ${r.secondOrder.hit30}/${r.secondOrder.eligible30} (${pctText(r.secondOrder.within30Pct)}).`}
        >
          {r.secondOrder.cohorts.length === 0 ? (
            <div className="empty" style={{ padding: '20px 12px' }}>
              No first deliveries old enough to judge yet.
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>Cohort week</th>
                    <th style={{ textAlign: 'right' }}>Within 7 days</th>
                    <th style={{ textAlign: 'right' }}>Within 30 days</th>
                  </tr>
                </thead>
                <tbody>
                  {r.secondOrder.cohorts.map((c) => (
                    <tr key={c.cohortWeek || c.key}>
                      <td>{c.cohortWeek ? shortDate(c.cohortWeek) : c.key}</td>
                      <td style={{ textAlign: 'right' }} className="mono">
                        {pctText(c.within7Pct)}
                      </td>
                      <td style={{ textAlign: 'right' }} className="mono">
                        {pctText(c.within30Pct)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <Card
          title="5 · Orders and kilos per morning"
          hint={`Measured against ${r.capacity.capacityKg} kg a morning; red from ${r.capacity.flagPct ?? 80}% or ${r.capacity.ordersAlert ?? 27} orders (Settings tab). Bunches, pieces and packs count at an average weight.`}
        >
          {r.capacity.days.length === 0 ? (
            <div className="empty" style={{ padding: '20px 12px' }}>
              No deliveries this week.
            </div>
          ) : (
            <div className="vstack" style={{ gap: 10 }}>
              {r.capacity.days.map((d) => (
                <div key={d.date}>
                  <div className="hstack" style={{ justifyContent: 'space-between', fontSize: 13 }}>
                    <span>
                      {shortDate(d.date)} · {d.orders} order{d.orders === 1 ? '' : 's'}
                    </span>
                    <span className="mono">
                      {d.kg} kg · {pctText(d.capacityPct)}
                    </span>
                  </div>
                  <Bar
                    pct={Math.min(100, d.capacityPct || 0)}
                    tone={d.flagged ? 'tomato' : 'leaf'}
                  />
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <div className="grid-2 grid-2--even">
        <Card
          title="3 · Second order within 30 days, by where they bought vegetables before"
          hint="Their answer to “Where do you buy vegetables today?”, asked once after they join their community. Judged once 30 days have passed since the first delivery."
        >
          <CurrentSourceTable rows={r.secondOrder.byCurrentSource || []} />
        </Card>
        <Card
          title="Who we can reach"
          hint={
            r.reach?.stored === false
              ? 'The answers cannot be saved until the OpsRecord table is set up, so these counts mean nothing yet.'
              : 'Every account today, not only this week. Reminders reach only households that allowed notifications; offers and reminders on WhatsApp go only to those who ticked the box.'
          }
        >
          <ReachTable reach={r.reach} />
        </Card>
      </div>

      {/* Build List D8 */}
      {r.signupsNoOrder && (
        <div className="grid-2 grid-2--even">
          <Card
            title={`Sign-ups without an order · ${r.signupsNoOrder.total}`}
            hint={`Accounts that signed in but never ordered (${r.signupsNoOrder.signedUpInRange} signed up this week). Staff and test numbers are left out.`}
          >
            <KeyTable rows={r.signupsNoOrder.byCommunity} label="Community" value="Accounts" />
          </Card>
          <Card
            title="Sign-ups without an order, by arrival"
            hint="How they came in, and how long ago."
          >
            <KeyTable rows={r.signupsNoOrder.bySource} label="Came from" value="Accounts" />
            <div style={{ marginTop: 10 }}>
              <KeyTable
                rows={r.signupsNoOrder.byAge.map((x) => ({ key: x.label, n: x.n }))}
                label="Signed up"
                value="Accounts"
              />
            </div>
          </Card>
        </div>
      )}

      <div className="stat-grid stagger">
        <Stat
          icon={<IconRupee size={20} />}
          value={rupees(r.basketValue.firstPaise)}
          label={`6 · Average 1st basket (${r.basketValue.counts.first})`}
        />
        <Stat
          icon={<IconRupee size={20} />}
          value={rupees(r.basketValue.secondPaise)}
          label={`6 · Average 2nd basket (${r.basketValue.counts.second})`}
        />
        <Stat
          icon={<IconRupee size={20} />}
          value={rupees(r.basketValue.laterPaise)}
          label={`6 · Average later basket (${r.basketValue.counts.later})`}
        />
        <Stat
          icon={<IconTruck size={20} />}
          tint="sprout"
          value={pctText(r.onTime.onTimePct)}
          label={`8 · On time, ${r.onTime.onTime}/${r.onTime.delivered} delivered`}
        />
      </div>

      <div className="grid-2 grid-2--even">
        <Card
          title="7 · Discount cost and the margin left"
          hint="Margin left = sales − discounts − packaging, delivery staff, transport and fuel expenses for the week (Finance)."
        >
          <div className="vstack" style={{ gap: 6, fontSize: 14 }}>
            <Row k="Sales (before discount)" v={rupees(r.discounts.revenuePaise)} />
            {r.discounts.byType.map((d) => (
              <Row key={d.type} k={`Discount · ${typeLabel(d.type)}`} v={`− ${rupees(d.paise)}`} />
            ))}
            <Row
              k="Packaging and delivery"
              v={`− ${rupees(r.discounts.packagingAndDeliveryPaise)}`}
            />
            <Row
              k={<b>Left after both</b>}
              v={
                <b>
                  {rupees(r.discounts.marginLeftPaise)} · {pctText(r.discounts.marginLeftPct)}
                </b>
              }
            />
          </div>
        </Card>
        <Card
          title="9 · Refunds and replacements"
          hint={`${r.refunds.refundedOrReplaced} of ${r.refunds.delivered} delivered orders (${pctText(r.refunds.ratePct)}).`}
        >
          <RefundsByReason r={r.refunds.reasons} />
          <details style={{ marginTop: 10 }}>
            <summary className="muted" style={{ fontSize: 12.5, cursor: 'pointer' }}>
              From the event log (includes refunds before reasons were asked)
            </summary>
            <KeyTable
              rows={r.refunds.byReason}
              label="Reason"
              value="Orders"
              keyFmt={refundReason}
            />
          </details>
        </Card>
      </div>

      <div className="grid-2 grid-2--even">
        <Card
          title="10 · First orders that came from a neighbour"
          hint={`${r.referral.withReferrer} of ${r.referral.firstOrders} first orders (${pctText(r.referral.sharePct)}).`}
        >
          <KeyTable rows={r.referral.byCommunity} label="Community" value="Referred first orders" />
        </Card>
        <Card
          title="11 · Waitlist votes"
          hint={`${r.waitlist.votes} votes this week for areas we do not deliver to yet.`}
        >
          <KeyTable rows={r.waitlist.byArea} label="Area / community" value="Votes" />
        </Card>
      </div>

      <Card title="8 · On time by community">
        <KeyTable
          rows={(r.onTime.byCommunity || []).map((x) => ({
            key: x.key,
            n: `${x.onTime}/${x.delivered} · ${pctText(x.onTimePct)}`,
          }))}
          label="Community"
          value="On time"
        />
      </Card>
    </div>
  );
}

/**
 * Why an order was refunded, in the words the customer tapped in the app — never the stored code
 * ("WRONG_ITEM"). Same wording as the API's ISSUE_REASON_LABEL (routes/customer-orders.js).
 */
const REFUND_REASON = {
  DAMAGED: 'Damaged',
  MISSING: 'Missing item',
  WRONG_ITEM: 'Wrong item',
  QUALITY: 'Not fresh',
  OTHER: 'Something else',
  COMPLAINT: 'Complaint, no reason picked',
  CANCELLED: 'Order cancelled',
  // The reasons an operator picks (Build List row 5; editable in Settings below).
  ITEM_MISSING: 'Item missing',
  SHORT_WEIGHT: 'Short weight',
  LATE_DELIVERY: 'Late delivery',
  CUSTOMER_CANCELLED: 'Cancelled by customer',
  WE_CANCELLED: 'Cancelled by us',
  PAYMENT_PROBLEM: 'Payment problem',
};

/**
 * "Refunds by reason" (Build List row 5): what the operators picked whenever money or a
 * replacement went back this week — times, how many were replacements, and the money.
 */
function RefundsByReason({ r }) {
  if (!r || !r.byReason?.length)
    return (
      <div className="empty" style={{ padding: '20px 12px' }}>
        No refunds or replacements with a reason this week.
      </div>
    );
  return (
    <div className="table-wrap">
      <table className="data">
        <thead>
          <tr>
            <th>Refunds by reason</th>
            <th style={{ textAlign: 'right' }}>Times</th>
            <th style={{ textAlign: 'right' }}>Replacements</th>
            <th style={{ textAlign: 'right' }}>Money back</th>
          </tr>
        </thead>
        <tbody>
          {r.byReason.map((x) => (
            <tr key={x.reason}>
              <td>{x.label}</td>
              <td style={{ textAlign: 'right' }} className="mono">
                {x.count}
              </td>
              <td style={{ textAlign: 'right' }} className="mono">
                {x.replacements}
              </td>
              <td style={{ textAlign: 'right' }} className="mono">
                {inr(x.amountPaise)}
              </td>
            </tr>
          ))}
          <tr>
            <td>
              <b>All</b>
            </td>
            <td style={{ textAlign: 'right' }} className="mono">
              <b>{r.total}</b>
            </td>
            <td />
            <td style={{ textAlign: 'right' }} className="mono">
              <b>{inr(r.amountPaise)}</b>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}
const refundReason = (k) => REFUND_REASON[k] || titleCase(k);

const typeLabel = (t) =>
  ({
    COUPON: 'coupons',
    LAUNCH_FIRST: 'launch offer, 1st order',
    LAUNCH_SECOND: 'launch offer, 2nd order',
    REFERRAL_CREDIT: 'neighbour invite credits',
  })[t] || String(t).toLowerCase();

/** Report D6: second order within 30 days, by the "where do you buy vegetables" answer. */
function CurrentSourceTable({ rows }) {
  if (!rows.length)
    return (
      <div className="empty" style={{ padding: '20px 12px' }}>
        No first deliveries yet.
      </div>
    );
  return (
    <div className="table-wrap">
      <table className="data">
        <thead>
          <tr>
            <th>Bought vegetables at</th>
            <th style={{ textAlign: 'right' }}>Households</th>
            <th style={{ textAlign: 'right' }}>Within 30 days</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((x) => (
            <tr key={x.key}>
              <td>{x.key}</td>
              <td style={{ textAlign: 'right' }} className="mono">
                {x.households}
              </td>
              <td style={{ textAlign: 'right' }} className="mono">
                {x.eligible30
                  ? `${x.hit30}/${x.eligible30} · ${pctText(x.within30Pct)}`
                  : 'Too early'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Build List row 2: how many households allowed notifications, and WhatsApp. */
function ReachTable({ reach }) {
  if (!reach || !reach.households)
    return (
      <div className="empty" style={{ padding: '20px 12px' }}>
        No accounts yet.
      </div>
    );
  const of = (n) => `${n} of ${reach.households}`;
  return (
    <div className="vstack" style={{ gap: 6, fontSize: 14 }}>
      <Row
        k={<b>Allowed notifications</b>}
        v={
          <b>
            {of(reach.notificationsAllowed)} · {pctText(reach.notificationsAllowedPct)}
          </b>
        }
      />
      <Row k="Refused on the phone" v={reach.notificationsRefused} />
      <Row k="Said “Not now”" v={reach.notificationsNotNow} />
      <Row k="Not asked yet" v={reach.notificationsUnanswered} />
      <Row
        k={<b>Said yes to WhatsApp updates</b>}
        v={
          <b>
            {of(reach.whatsappYes)} · {pctText(reach.whatsappYesPct)}
          </b>
        }
      />
      <Row k="Said no" v={reach.whatsappNo} />
      <Row k="Not answered" v={reach.whatsappUnanswered} />
    </div>
  );
}

const Row = ({ k, v }) => (
  <div className="hstack" style={{ justifyContent: 'space-between' }}>
    <span>{k}</span>
    <span className="mono">{v}</span>
  </div>
);

// ── counter sessions ────────────────────────────────────────────────────────

function CounterSessions({ week }) {
  const { data, error, reload } = useResource(
    `/admin/growth/counter-sessions?from=${week}&to=${addDays(week, 6)}`,
  );
  const communities = useResource('/admin/communities');
  const [edit, setEdit] = useState(null);
  async function remove(s) {
    if (!(await confirmAsk(`Delete the session at ${s.communityName} on ${shortDate(s.date)}?`)))
      return;
    try {
      await api.del(`/admin/growth/counter-sessions/${s.id}`);
      toast('Session deleted');
      reload();
    } catch (e) {
      toast(e.message, 'err');
    }
  }
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  const list = data?.sessions || [];
  return (
    <Card
      title="Counter sessions this week"
      hint="Log every counter: the report credits first orders placed at that community during the session, or tagged with a promoter who staffed it."
      action={
        <button
          data-write
          className="btn btn--primary"
          onClick={() =>
            setEdit({ date: istToday(), start: '17:00', end: '20:00', promoterCodes: [] })
          }
        >
          <IconPlus size={17} /> Add a session
        </button>
      }
    >
      {!data ? (
        <TableSkeleton rows={3} />
      ) : list.length === 0 ? (
        <div className="empty" style={{ padding: '20px 12px' }}>
          No sessions logged this week.
        </div>
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>When</th>
                <th>Community</th>
                <th>Promoters</th>
                <th>Note</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((s) => (
                <tr key={s.id}>
                  <td>
                    {shortDate(s.date)} · {s.start}–{s.end}
                  </td>
                  <td>{s.communityName}</td>
                  <td className="mono">{s.promoterCodes.join(', ') || '—'}</td>
                  <td style={{ overflowWrap: 'anywhere' }}>{s.note || '—'}</td>
                  <td className="row-actions-cell">
                    <div className="row-actions">
                      <button
                        data-write
                        className="icon-btn"
                        aria-label="Edit session"
                        title="Edit session"
                        onClick={() => setEdit(s)}
                      >
                        <IconEdit size={15} />
                      </button>
                      <button
                        data-write
                        className="icon-btn icon-btn--danger"
                        aria-label="Delete session"
                        title="Delete session"
                        onClick={() => remove(s)}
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
        <SessionDrawer
          session={edit}
          communities={communities.data?.communities || []}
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

function SessionDrawer({ session, communities, onClose, onSaved }) {
  const [f, setF] = useState({
    communityId: session.communityId || communities[0]?.id || '',
    date: session.date,
    start: session.start,
    end: session.end,
    promoterCodes: (session.promoterCodes || []).join(', '),
    note: session.note || '',
    // WP-15: what the session cost, in rupees.
    cost: session.costPaise == null ? '' : String(Number(session.costPaise) / 100),
  });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!f.communityId && communities[0]) setF((x) => ({ ...x, communityId: communities[0].id }));
  }, [communities, f.communityId]);
  // An existing session: Save stays off until something differs from what is on file.
  const codesOf = (text) =>
    text
      .split(/[\s,]+/)
      .filter(Boolean)
      .join(',');
  const dirty =
    !session.id ||
    f.communityId !== (session.communityId || '') ||
    f.date !== session.date ||
    f.start !== session.start ||
    f.end !== session.end ||
    codesOf(f.promoterCodes) !== (session.promoterCodes || []).join(',') ||
    f.note.trim() !== (session.note || '').trim() ||
    f.cost !== (session.costPaise == null ? '' : String(Number(session.costPaise) / 100));
  async function save() {
    // The same limits the server enforces (10 codes, 12 characters each), said in plain words
    // before the request goes out, instead of the server's bare "Invalid request." afterwards.
    const codes = f.promoterCodes.split(/[\s,]+/).filter(Boolean);
    const long = codes.find((c) => c.length > 12);
    if (!f.date || !f.start || !f.end) return toast('Fill in the date and both times.', 'err');
    if (codes.length > 10) return toast('A session can list at most 10 promoter codes.', 'err');
    const cost = f.cost.trim() === '' ? null : Number(f.cost);
    if (cost != null && !(cost >= 0 && cost <= 100000))
      return toast('The cost must be from ₹0 to ₹1,00,000.', 'err');
    if (long)
      return toast(
        `“${long.slice(0, 16)}${long.length > 16 ? '…' : ''}” is not a promoter code. Codes are short (12 characters at most), separated by commas.`,
        'err',
      );
    setBusy(true);
    const body = {
      communityId: f.communityId,
      date: f.date,
      start: f.start,
      end: f.end,
      promoterCodes: codes,
      note: f.note.trim() || null,
      costPaise: cost == null ? null : Math.round(cost * 100),
    };
    try {
      if (session.id) await api.patch(`/admin/growth/counter-sessions/${session.id}`, body);
      else await api.post('/admin/growth/counter-sessions', body);
      toast(session.id ? 'Session saved' : 'Session added');
      onSaved();
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      setBusy(false);
    }
  }
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  return (
    <Drawer
      title={session.id ? 'Edit counter session' : 'Add a counter session'}
      subtitle="Where and when the counter ran, and who staffed it."
      onClose={onClose}
      footer={
        <div className="hstack" style={{ justifyContent: 'flex-end', width: '100%' }}>
          <button
            className="btn btn--primary"
            onClick={save}
            disabled={busy || !f.communityId || !dirty}
            title={dirty ? undefined : 'Nothing was changed'}
          >
            {busy ? 'Saving…' : 'Save session'}
          </button>
        </div>
      }
    >
      <div className="vstack" style={{ gap: 12 }}>
        <label className="field">
          <span className="field__label">
            Community <Needed />
          </span>
          <select className="field__input" value={f.communityId} onChange={set('communityId')}>
            {communities.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field__label">
            Date <Needed />
          </span>
          <input type="date" className="field__input" value={f.date} onChange={set('date')} />
        </label>
        <div className="hstack" style={{ gap: 10 }}>
          <label className="field" style={{ flex: 1 }}>
            <span className="field__label">
              From <Needed />
            </span>
            <input type="time" className="field__input" value={f.start} onChange={set('start')} />
          </label>
          <label className="field" style={{ flex: 1 }}>
            <span className="field__label">
              To <Needed />
            </span>
            <input type="time" className="field__input" value={f.end} onChange={set('end')} />
          </label>
        </div>
        <label className="field">
          <span className="field__label">Promoter codes (optional)</span>
          <input
            className="field__input mono"
            placeholder="RAVI01, PR02"
            value={f.promoterCodes}
            onChange={set('promoterCodes')}
          />
          <span className="field__hint">
            The codes of the people at the counter (Referral program → Promoters). Up to 10,
            separated by commas. Anything else goes in the note.
          </span>
        </label>
        <label className="field">
          <span className="field__label">Note (optional)</span>
          <input
            className="field__input"
            placeholder="Gate 2, with tasting"
            value={f.note}
            onChange={set('note')}
            maxLength={200}
          />
          <span className="field__hint">{f.note.length} of 200 characters</span>
        </label>
        <label className="field">
          <span className="field__label">Cost (₹, optional)</span>
          <input
            className="field__input"
            type="number"
            min="0"
            step="1"
            placeholder="Stall, promoters’ pay, printing"
            value={f.cost}
            onChange={set('cost')}
          />
          <span className="field__hint">Used for cost per first order in the report.</span>
        </label>
      </div>
    </Drawer>
  );
}

// ── events ──────────────────────────────────────────────────────────────────

function Events({ week }) {
  const [name, setName] = useState('');
  const q = `/admin/events?from=${week}&to=${addDays(week, 6)}${name ? `&name=${name}` : ''}`;
  const { data, error, reload } = useResource(q);
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!data) return <TableSkeleton rows={6} />;
  return (
    <div className="vstack" style={{ gap: 16 }}>
      <EventSwitches names={data.names} onChanged={reload} />
      <Card
        title="Tracking events"
        hint="Recorded on our own server — no third-party analytics. Events carry business facts only: never a name, phone number or flat. The latest 500 are shown."
      >
        <div className="daterange" style={{ marginBottom: 12 }}>
          <button
            type="button"
            className={`chip${!name ? ' is-active' : ''}`}
            onClick={() => setName('')}
          >
            All
          </button>
          {data.names.map((n) => (
            <button
              key={n}
              type="button"
              className={`chip${name === n ? ' is-active' : ''}`}
              onClick={() => setName(n)}
            >
              {n} <span className="muted">{data.counts[n] || 0}</span>
            </button>
          ))}
        </div>
        {data.events.length === 0 ? (
          <div className="empty" style={{ padding: '20px 12px' }}>
            No events this week.
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Event</th>
                  <th>Properties</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.events.map((e) => (
                  <tr key={e.id}>
                    <td style={{ whiteSpace: 'nowrap' }}>{dateTime(e.at)}</td>
                    <td className="mono">{e.name}</td>
                    <td className="mono" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>
                      {Object.entries(e.props || {})
                        .filter(([, v]) => v !== null && v !== '')
                        .map(([k, v]) => `${k}=${v}`)
                        .join('  ')}
                    </td>
                    <td className="row-actions-cell">
                      <div className="row-actions">
                        <button
                          data-write
                          className="icon-btn icon-btn--danger"
                          aria-label="Delete event"
                          title="Delete event"
                          onClick={() => deleteEvent(e, reload)}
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
    </div>
  );
}

// ── launch offer, reminder, capacity ────────────────────────────────────────

function OfferSettings() {
  const offer = useResource('/admin/business/settings/launchOffer');
  const rep = useResource('/admin/business/settings/report');
  if (offer.error) return <ErrorNote error={offer.error} onRetry={offer.reload} />;
  if (rep.error) return <ErrorNote error={rep.error} onRetry={rep.reload} />;
  if (!offer.data || !rep.data) return <TableSkeleton rows={6} />;
  return (
    <div className="vstack" style={{ gap: 16 }}>
      <div className="grid-2 grid-2--even">
        <LaunchOffer s={offer.data.settings} onSaved={offer.reload} />
        <Capacity s={rep.data.settings} onSaved={rep.reload} />
      </div>
      <OfferExtras
        key={JSON.stringify(offer.data.settings)}
        s={offer.data.settings}
        onSaved={offer.reload}
      />
      <MoreSettings />
    </div>
  );
}

async function saveSettings(name, body, done) {
  try {
    await api.put(`/admin/business/settings/${name}`, body);
    toast('Saved');
    done();
  } catch (e) {
    toast(e.message, 'err');
  }
}

/** The launch offer's number boxes: key, label, lowest, highest, whole numbers only, unit sign. */
const OFFER_BOXES = /** @type {[string, string, number, number, boolean, string][]} */ ([
  ['firstOrderPct', 'First order, % off', 0, 50, false, ''],
  ['secondOrderWithinDays', '2nd order within (days)', 1, 60, true, ''],
  ['secondOrderThreshold', '2nd order, at or above ₹', 0, 100000, false, '₹'],
  ['secondOrderPct', '2nd order, % off', 0, 50, false, ''],
  ['secondOrderCap', '2nd order, capped at ₹', 0, 10000, false, '₹'],
  ['secondOrderLowPct', '2nd order below the threshold, % off', 0, 50, false, ''],
]);

function LaunchOffer({ s, onSaved }) {
  const [f, setF] = useState({
    ...s,
    secondOrderThreshold: s.secondOrderThresholdPaise / 100,
    secondOrderCap: s.secondOrderCapPaise / 100,
  });
  const num = (k) => (e) =>
    setF((x) => ({ ...x, [k]: e.target.value === '' ? '' : Number(e.target.value) }));
  const [busy, setBusy] = useState(false);
  const send = async (body) => {
    setBusy(true);
    await saveSettings('launchOffer', body, onSaved);
    setBusy(false);
  };
  // The rules as they would be sent. The on/off switch is NOT part of them: it has its own button,
  // which sends only itself — it used to carry every unsaved edit in this form along with it.
  const rules = {
    startDate: f.startDate,
    endDate: f.endDate,
    firstOrderPct: Number(f.firstOrderPct),
    secondOrderWithinDays: Number(f.secondOrderWithinDays),
    secondOrderThresholdPaise: Math.round(Number(f.secondOrderThreshold) * 100),
    secondOrderPct: Number(f.secondOrderPct),
    secondOrderCapPaise: Math.round(Number(f.secondOrderCap) * 100),
    secondOrderLowPct: Number(f.secondOrderLowPct),
  };
  const blank = OFFER_BOXES.find(([k]) => f[k] === '' || f[k] == null);
  const same = !blank && Object.keys(rules).every((k) => rules[k] === s[k]);
  // The server's own limits, checked here first and said with the name of the box.
  const problem = () => {
    if (!f.startDate || !f.endDate) return 'Pick both dates for the offer.';
    if (f.endDate < f.startDate) return 'The offer ends before it starts.';
    if (blank) return `“${blank[1]}” is empty — enter a number.`;
    for (const [k, label, min, max, whole, unit] of OFFER_BOXES) {
      const n = Number(f[k]);
      if (!(n >= min && n <= max) || (whole && !Number.isInteger(n)))
        return `“${label}” must be ${whole ? 'a whole number ' : ''}from ${unit}${min} to ${unit}${max.toLocaleString('en-IN')}.`;
    }
    return null;
  };
  const save = () => {
    const why = problem();
    if (why) return toast(why, 'err');
    return send(rules);
  };
  return (
    <Card
      title="Launch offer"
      hint="One discount per order: a coupon the customer applies wins and the offer stands aside. The app shows the offer in the cart and the bill. Switch it on only once the rules are approved."
    >
      <div
        className="hstack"
        style={{ justifyContent: 'space-between', marginBottom: 14, flexWrap: 'wrap', gap: 10 }}
      >
        <span className={`badge ${s.enabled ? 'badge--located' : 'badge--unlocated'}`}>
          {s.enabled ? 'On — customers see it' : 'Off'}
        </span>
        <button
          data-write
          className={`btn ${s.enabled ? '' : 'btn--primary'}`}
          disabled={busy}
          onClick={async () => {
            if (
              !s.enabled &&
              !(await confirmAsk(
                'Switch the launch offer on? Every eligible customer gets it from their next cart.',
              ))
            )
              return;
            send({ enabled: !s.enabled });
          }}
        >
          {s.enabled ? 'Switch off' : 'Switch on'}
        </button>
      </div>
      <div
        className="form-grid"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))',
          gap: 12,
        }}
      >
        <label className="field">
          <span className="field__label">Orders placed from</span>
          <input
            disabled={viewOnlyNow()}
            type="date"
            className="field__input"
            value={f.startDate}
            onChange={(e) => setF((x) => ({ ...x, startDate: e.target.value }))}
          />
        </label>
        <label className="field">
          <span className="field__label">Until (inclusive)</span>
          <input
            disabled={viewOnlyNow()}
            type="date"
            className="field__input"
            value={f.endDate}
            onChange={(e) => setF((x) => ({ ...x, endDate: e.target.value }))}
          />
        </label>
        <label className="field">
          <span className="field__label">First order, % off</span>
          <input
            disabled={viewOnlyNow()}
            type="number"
            min="0"
            max="50"
            className="field__input"
            value={f.firstOrderPct}
            onChange={num('firstOrderPct')}
          />
          <span className="field__hint">0 to 50%</span>
        </label>
        <label className="field">
          <span className="field__label">2nd order within (days of 1st delivery)</span>
          <input
            disabled={viewOnlyNow()}
            type="number"
            min="1"
            max="60"
            className="field__input"
            value={f.secondOrderWithinDays}
            onChange={num('secondOrderWithinDays')}
          />
          <span className="field__hint">1 to 60 days, a whole number</span>
        </label>
        <label className="field">
          <span className="field__label">2nd order, % off at or above ₹</span>
          <input
            disabled={viewOnlyNow()}
            type="number"
            min="0"
            className="field__input"
            value={f.secondOrderThreshold}
            onChange={num('secondOrderThreshold')}
          />
          <span className="field__hint">₹0 to ₹1,00,000</span>
        </label>
        <label className="field">
          <span className="field__label">… % off</span>
          <input
            disabled={viewOnlyNow()}
            type="number"
            min="0"
            max="50"
            className="field__input"
            value={f.secondOrderPct}
            onChange={num('secondOrderPct')}
          />
          <span className="field__hint">0 to 50%</span>
        </label>
        <label className="field">
          <span className="field__label">… capped at ₹</span>
          <input
            disabled={viewOnlyNow()}
            type="number"
            min="0"
            className="field__input"
            value={f.secondOrderCap}
            onChange={num('secondOrderCap')}
          />
          <span className="field__hint">₹0 to ₹10,000</span>
        </label>
        <label className="field">
          <span className="field__label">2nd order below the threshold, % off</span>
          <input
            disabled={viewOnlyNow()}
            type="number"
            min="0"
            max="50"
            className="field__input"
            value={f.secondOrderLowPct}
            onChange={num('secondOrderLowPct')}
          />
          <span className="field__hint">0 to 50%</span>
        </label>
      </div>
      <div className="hstack" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
        <button
          className="btn btn--primary"
          onClick={save}
          disabled={busy || same}
          title={same ? 'Nothing was changed' : undefined}
        >
          {busy ? 'Saving…' : 'Save rules'}
        </button>
      </div>
    </Card>
  );
}

/**
 * The rest of the approved offer (Build List rows 10 and 17): its dates per community (six weeks
 * from each community's launch), the first order's free item, and how the second-order offer is
 * shown in the app. Every number the app shows comes from these settings, via the server.
 */
function OfferExtras({ s, onSaved }) {
  const communities = useResource('/admin/communities');
  const products = useResource('/admin/products');
  const [dates, setDates] = useState(() => ({ ...(s.communityStartDates || {}) }));
  const [weeks, setWeeks] = useState(String(s.windowWeeks ?? 6));
  const [gift, setGift] = useState({
    productId: s.freeItemProductId || '',
    quantity: String(s.freeItemQuantity ?? 1),
  });
  const [busy, setBusy] = useState(false);
  const send = async (body) => {
    setBusy(true);
    await saveSettings('launchOffer', body, onSaved);
    setBusy(false);
  };
  const list = communities.data?.communities || [];
  const sellable = (products.data?.products || []).filter((p) => p.isActive !== false);
  const cleanDates = Object.fromEntries(Object.entries(dates).filter(([, v]) => !!v));
  const datesSame =
    JSON.stringify(cleanDates) === JSON.stringify(s.communityStartDates || {}) &&
    Number(weeks) === Number(s.windowWeeks ?? 6);
  const saveDates = () => {
    const n = Number(weeks);
    if (!Number.isInteger(n) || n < 1 || n > 52)
      return toast('“Weeks from launch” must be a whole number from 1 to 52.', 'err');
    return send({ communityStartDates: cleanDates, windowWeeks: n });
  };
  const giftSame =
    gift.productId === (s.freeItemProductId || '') &&
    Number(gift.quantity) === Number(s.freeItemQuantity ?? 1);
  const saveGift = () => {
    const q = Number(gift.quantity);
    if (!gift.productId) return toast('Choose the product to give free.', 'err');
    if (!(q > 0 && q <= 100))
      return toast('The free quantity must be more than 0, up to 100.', 'err');
    return send({ freeItemProductId: gift.productId, freeItemQuantity: q });
  };
  const toggle = (key, label) => (
    <label className="hstack" style={{ gap: 8 }}>
      <input
        type="checkbox"
        checked={s[key] !== false}
        disabled={viewOnlyNow() || busy}
        onChange={(e) => send({ [key]: e.target.checked })}
      />
      <span>{label}</span>
    </label>
  );
  return (
    <div className="grid-2 grid-2--even">
      <Card
        title="Offer dates per community"
        hint="A community with a launch date gets the offer for the set number of weeks from that date. A community left empty uses the dates on the Launch offer card."
      >
        <div className="vstack" style={{ gap: 10 }}>
          <label className="field">
            <span className="field__label">Weeks from launch</span>
            <input
              disabled={viewOnlyNow()}
              type="number"
              min="1"
              max="52"
              className="field__input"
              value={weeks}
              onChange={(e) => setWeeks(e.target.value)}
            />
            <span className="field__hint">1 to 52 weeks, a whole number (approved: 6)</span>
          </label>
          {communities.error ? (
            <ErrorNote error={communities.error} onRetry={communities.reload} />
          ) : !communities.data ? (
            <TableSkeleton rows={3} />
          ) : list.length === 0 ? (
            <span className="muted">No communities yet.</span>
          ) : (
            list.map((c) => (
              <label key={c.id} className="hstack" style={{ gap: 8, flexWrap: 'wrap' }}>
                <span style={{ flex: 1, minWidth: 160 }}>{c.name}</span>
                <input
                  disabled={viewOnlyNow()}
                  type="date"
                  className="field__input"
                  style={{ width: 170 }}
                  value={dates[c.id] || ''}
                  aria-label={`Launch date for ${c.name}`}
                  onChange={(e) => setDates((d) => ({ ...d, [c.id]: e.target.value }))}
                />
              </label>
            ))
          )}
          <div className="hstack" style={{ justifyContent: 'flex-end' }}>
            <button
              className="btn btn--primary"
              onClick={saveDates}
              disabled={busy || datesSame}
              title={datesSame ? 'Nothing was changed' : undefined}
            >
              {busy ? 'Saving…' : 'Save dates'}
            </button>
          </div>
        </div>
      </Card>
      <Card
        title="First-order gift and how the offer is shown"
        hint="The gift is added to a household’s first order at ₹0 while the offer is on — packed and delivered like any item. If the farm’s day limit for it is reached the order goes without it."
      >
        <div className="vstack" style={{ gap: 12 }}>
          <label className="hstack" style={{ gap: 8 }}>
            <input
              type="checkbox"
              checked={!!s.freeItemEnabled}
              disabled={viewOnlyNow() || busy || (!s.freeItemProductId && !s.freeItemEnabled)}
              title={!s.freeItemProductId ? 'Save a product first' : undefined}
              onChange={(e) => send({ freeItemEnabled: e.target.checked })}
            />
            <span>Free item with the first order</span>
          </label>
          <div className="hstack" style={{ gap: 8, flexWrap: 'wrap' }}>
            <label className="field" style={{ flex: 2, minWidth: 180 }}>
              <span className="field__label">Product</span>
              <select
                disabled={viewOnlyNow()}
                className="field__input"
                value={gift.productId}
                onChange={(e) => setGift((g) => ({ ...g, productId: e.target.value }))}
              >
                <option value="">Choose…</option>
                {sellable.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field" style={{ flex: 1, minWidth: 100 }}>
              <span className="field__label">Quantity</span>
              <input
                disabled={viewOnlyNow()}
                type="number"
                min="0"
                step="any"
                className="field__input"
                value={gift.quantity}
                onChange={(e) => setGift((g) => ({ ...g, quantity: e.target.value }))}
              />
            </label>
          </div>
          <div className="hstack" style={{ justifyContent: 'flex-end' }}>
            <button
              className="btn"
              data-write
              onClick={saveGift}
              disabled={busy || giftSame}
              title={giftSame ? 'Nothing was changed' : undefined}
            >
              Save gift
            </button>
          </div>
          {toggle(
            'popupEnabled',
            'One-time pop-up after the first order (“10% off your next order…”)',
          )}
          {toggle('bannerEnabled', 'Home-screen banner with the days left')}
          {toggle(
            'deliveredPushEnabled',
            'Mention the offer on the first “Delivered” notification',
          )}
        </div>
      </Card>
    </div>
  );
}

const UNIT_WORD = { BUNCH: 'A bunch', PIECE: 'A piece', DOZEN: 'A dozen', PACK: 'A pack' };
function Capacity({ s, onSaved }) {
  const [kg, setKg] = useState(s.capacityKgPerMorning);
  // WP-15: the flag, the order alert, and the average weights for items not sold by the kg.
  const [flag, setFlag] = useState(s.capacityFlagPct ?? 80);
  const [alertAt, setAlertAt] = useState(s.ordersAlertPerMorning ?? 27);
  const [unitKg, setUnitKg] = useState({
    BUNCH: 0.25,
    PIECE: 0.5,
    DOZEN: 0.6,
    PACK: 0.25,
    ...(s.unitKg || {}),
  });
  const [busy, setBusy] = useState(false);
  const same =
    String(kg) !== '' &&
    Number(kg) === Number(s.capacityKgPerMorning) &&
    Number(flag) === Number(s.capacityFlagPct ?? 80) &&
    Number(alertAt) === Number(s.ordersAlertPerMorning ?? 27) &&
    Object.keys(UNIT_WORD).every(
      (u) =>
        Number(unitKg[u]) ===
        Number({ BUNCH: 0.25, PIECE: 0.5, DOZEN: 0.6, PACK: 0.25, ...(s.unitKg || {}) }[u]),
    );
  async function save() {
    const n = Number(kg);
    // The server's own ranges for these numbers.
    if (String(kg) === '' || !(n >= 1 && n <= 100000))
      return toast('“Kilos per morning” must be from 1 to 1,00,000.', 'err');
    if (!(Number(flag) >= 50 && Number(flag) <= 100))
      return toast('The flag must be from 50% to 100%.', 'err');
    if (!(Number.isInteger(Number(alertAt)) && Number(alertAt) >= 0))
      return toast('The order alert must be a whole number (0 turns it off).', 'err');
    const weights = {};
    for (const u of Object.keys(UNIT_WORD)) {
      const w = Number(unitKg[u]);
      if (!(w >= 0 && w <= 20)) return toast(`${UNIT_WORD[u]} must weigh 0 to 20 kg.`, 'err');
      weights[u] = w;
    }
    setBusy(true);
    await saveSettings(
      'report',
      {
        capacityKgPerMorning: n,
        capacityFlagPct: Number(flag),
        ordersAlertPerMorning: Number(alertAt),
        unitKg: weights,
      },
      onSaved,
    );
    setBusy(false);
  }
  return (
    <Card
      title="Morning capacity"
      hint="What one morning’s packing and delivery can carry. The report’s metric 5 measures each morning against it."
    >
      <div className="vstack" style={{ gap: 12 }}>
        <label className="field">
          <span className="field__label">Kilos per morning</span>
          <input
            disabled={viewOnlyNow()}
            type="number"
            min="1"
            className="field__input"
            value={kg}
            onChange={(e) => setKg(e.target.value)}
          />
          <span className="field__hint">1 to 1,00,000 kg</span>
        </label>
        <div className="hstack" style={{ gap: 10 }}>
          <label className="field" style={{ flex: 1 }}>
            <span className="field__label">Flag a morning at (%)</span>
            <input
              disabled={viewOnlyNow()}
              type="number"
              min="50"
              max="100"
              className="field__input"
              value={flag}
              onChange={(e) => setFlag(e.target.value)}
            />
          </label>
          <label className="field" style={{ flex: 1 }}>
            <span className="field__label">Alert staff at (orders)</span>
            <input
              disabled={viewOnlyNow()}
              type="number"
              min="0"
              className="field__input"
              value={alertAt}
              onChange={(e) => setAlertAt(e.target.value)}
            />
          </label>
        </div>
        <div className="field__label">Average weight of items not sold by the kg (kg)</div>
        <div className="hstack" style={{ gap: 10, flexWrap: 'wrap' }}>
          {Object.entries(UNIT_WORD).map(([u, word]) => (
            <label key={u} className="field" style={{ width: 110 }}>
              <span className="field__label">{word}</span>
              <input
                disabled={viewOnlyNow()}
                type="number"
                min="0"
                step="0.05"
                className="field__input"
                value={unitKg[u]}
                onChange={(e) => setUnitKg((x) => ({ ...x, [u]: e.target.value }))}
              />
            </label>
          ))}
        </div>
        <div className="hstack" style={{ justifyContent: 'flex-end' }}>
          <button
            className="btn btn--primary"
            onClick={save}
            disabled={busy || same}
            title={same ? 'Nothing was changed' : undefined}
          >
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </Card>
  );
}
