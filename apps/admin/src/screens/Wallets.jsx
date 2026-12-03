/**
 * Wallet balances — every wallet that holds money, and where that money came from.
 *
 * Built for one job before launch: finding test balances so they can be cleared, without touching a
 * balance a customer paid for. Read-only. To change a balance, open the customer on the Customers
 * page and use "Credit / debit wallet" there (owner only, with a reason, and logged).
 *
 * API: GET /admin/wallet-audit (owner only — anyone else gets 403).
 */
import { useState } from 'react';
import { useResource } from '../lib/useApi.js';
import { ErrorNote, TableSkeleton } from '../components/ui.jsx';
import { dateTime, inr } from '../lib/format.js';

const LABEL = {
  NO_CASH: ['No cash behind it', 'var(--tomato)'],
  MIXED: ['Part paid, part given', 'var(--ink-2)'],
  CASH: ['Paid through Razorpay', 'var(--leaf)'],
};
const FILTERS = [
  ['ALL', 'All'],
  ['NO_CASH', 'No cash behind it'],
  ['MIXED', 'Mixed'],
  ['CASH', 'Paid through Razorpay'],
];
const money = (v) => (Number(v) > 0 ? inr(v) : '—');

export function Wallets() {
  const [show, setShow] = useState('ALL');
  const { data, loading, error, reload } = useResource('/admin/wallet-audit');
  const all = data?.wallets || [];
  const rows = show === 'ALL' ? all : all.filter((w) => w.backing === show);
  const t = data?.totals;

  return (
    <>
      <header className="topbar">
        <div>
          <h1 className="page-title">Wallet balances</h1>
          <p className="page-sub">
            Every wallet that holds money and where it came from. Nothing here changes a balance.
            Owner only.
          </p>
        </div>
      </header>

      {t && (
        <div className="glass card reveal" style={{ marginBottom: 16 }}>
          <div className="hstack" style={{ gap: 28, flexWrap: 'wrap' }}>
            <div>
              <div className="muted">Wallets with money</div>
              <strong>{t.count}</strong>
            </div>
            <div>
              <div className="muted">Total owed to customers</div>
              <strong>{inr(t.balancePaise)}</strong>
            </div>
            <div>
              <div className="muted">Of which no cash behind it</div>
              <strong style={{ color: 'var(--tomato)' }}>{inr(t.noCashPaise)}</strong>
            </div>
            <div>
              <div className="muted">Mixed</div>
              <strong>{inr(t.mixedPaise)}</strong>
            </div>
          </div>
          <p className="field__hint" style={{ marginTop: 12 }}>
            “Paid through Razorpay” means a Razorpay payment is recorded. A payment made while
            Razorpay was in test mode looks the same here, so check the date of the first payment
            against the day live payments were switched on. Referral rewards and goodwill credits
            are real promises to customers even though no cash came in: clear only what was put
            there for testing.
          </p>
          <div className="hstack" style={{ gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
            {FILTERS.map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={`btn btn--sm ${show === k ? 'btn--primary' : 'btn--ghost'}`}
                aria-pressed={show === k}
                onClick={() => setShow(k)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      {error ? (
        <ErrorNote error={error} onRetry={reload} />
      ) : loading && !data ? (
        <div className="glass card">
          <TableSkeleton rows={6} />
        </div>
      ) : rows.length === 0 ? (
        <div className="glass card empty">No wallet holds money in this group.</div>
      ) : (
        <div className="glass card reveal" style={{ padding: 0 }}>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th style={{ textAlign: 'right' }}>Balance</th>
                  <th>Backing</th>
                  <th style={{ textAlign: 'right' }}>From Razorpay</th>
                  <th>First payment</th>
                  <th style={{ textAlign: 'right' }}>Mock top-up</th>
                  <th style={{ textAlign: 'right' }}>Referral</th>
                  <th style={{ textAlign: 'right' }}>Staff credit</th>
                  <th style={{ textAlign: 'right' }}>Unknown</th>
                  <th>Last movement</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((w) => {
                  const [label, colour] = LABEL[w.backing] || [w.backing, 'inherit'];
                  return (
                    <tr key={w.key}>
                      <td className="data__name">
                        {w.erased ? 'Deleted account' : w.name || 'No name'}
                        <div className="muted mono" style={{ fontSize: 12 }}>
                          {w.mobileMasked || w.key}
                          {w.staffRole
                            ? ` · staff (${w.staffRole.toLowerCase().replace('_', ' ')})`
                            : ''}
                        </div>
                      </td>
                      <td style={{ textAlign: 'right', fontWeight: 600 }}>{inr(w.balancePaise)}</td>
                      <td style={{ color: colour, whiteSpace: 'nowrap' }}>{label}</td>
                      <td style={{ textAlign: 'right' }}>{money(w.gatewayPaise)}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {w.firstGatewayAt ? dateTime(w.firstGatewayAt) : '—'}
                      </td>
                      <td style={{ textAlign: 'right' }}>{money(w.mockPaise)}</td>
                      <td style={{ textAlign: 'right' }}>{money(w.referralPaise)}</td>
                      <td style={{ textAlign: 'right' }}>{money(w.staffCreditPaise)}</td>
                      <td style={{ textAlign: 'right' }}>{money(w.unknownPaise)}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {w.lastAt ? dateTime(w.lastAt) : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}
