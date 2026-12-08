/**
 * Weekly insights → Baskets (App Build List item 37, "basket-breaker report"): baskets started in the
 * app that never became an order, how long people take from the first item to ordering, how many
 * visits it takes, and what is left behind most often. Aggregates only — no customer is named.
 */
import { useResource } from '../lib/useApi.js';
import { ErrorNote, Stat, TableSkeleton } from '../components/ui.jsx';
import { Bar } from '../components/business.jsx';
import { IconClock, IconReceipt, IconRupee, IconUsers } from '../components/icons.jsx';
import { inr } from '../lib/format.js';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const duration = (min) => {
  if (min == null) return '—';
  if (min < 60) return plural(min, 'minute');
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${plural(h, 'hour')} ${m} min` : plural(h, 'hour');
};
const hourLabel = (h) => `${((h + 11) % 12) + 1} ${h < 12 ? 'am' : 'pm'}`;

/** @param {{ qs: string }} props */
export function BasketBreakers({ qs }) {
  const { data, loading, error, reload } = useResource(`/admin/insights/baskets?${qs}`);
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!data)
    return (
      <div className="glass card">
        <TableSkeleton rows={5} />
      </div>
    );

  const peak = Math.max(1, ...data.abandonedByHour);
  const busiest = data.abandonedByHour
    .map((n, h) => ({ n, h }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n)
    .slice(0, 6)
    .sort((a, b) => a.h - b.h);

  return (
    <div className="vstack" style={{ gap: 16, opacity: loading ? 0.6 : 1 }}>
      <div className="stat-grid stagger">
        <Stat
          icon={<IconReceipt size={18} />}
          value={data.started}
          label={`baskets started · ${data.ordered} became orders`}
        />
        <Stat
          icon={<IconUsers size={18} />}
          value={data.abandoned}
          label={`left without ordering (${data.abandonedPct}%)`}
        />
        <Stat
          icon={<IconRupee size={18} />}
          value={inr(data.abandonedValuePaise)}
          label={`left in baskets · about ${inr(data.averageAbandonedPaise)} each`}
        />
        <Stat
          icon={<IconClock size={18} />}
          value={duration(data.medianMinutesToOrder)}
          label="typical time from first item to order"
        />
      </div>

      <div className="grid-2 grid-2--even">
        <div className="glass card">
          <div className="card__head">
            <h2 className="card__title" style={{ fontSize: 15 }}>
              Where baskets break
            </h2>
          </div>
          <ul className="vstack" style={{ gap: 10, margin: 0, padding: 0, listStyle: 'none' }}>
            <li>
              <b>{plural(data.checkoutNoOrder, 'checkout visit')}</b> ended without an order within
              2 hours.
              {data.checkoutBelowMinimum > 0 && (
                <> {data.checkoutBelowMinimum} of them were below the minimum order.</>
              )}
            </li>
            <li>
              {data.averageVisitsBeforeOrder == null ? (
                'No first orders followed basket activity in this range.'
              ) : (
                <>
                  New customers came back to their basket on <b>{data.averageVisitsBeforeOrder}</b>{' '}
                  days on average before their first order.
                </>
              )}
            </li>
          </ul>
          <p className="field__hint" style={{ marginTop: 12 }}>
            A basket is one household’s basket activity on one day. It counts as ordered when that
            household placed an order within 24 hours of the day’s first change.
          </p>
        </div>

        <div className="glass card">
          <div className="card__head">
            <h2 className="card__title" style={{ fontSize: 15 }}>
              When abandoned baskets were last touched
            </h2>
          </div>
          {busiest.length === 0 ? (
            <div className="empty" style={{ padding: '28px 16px' }}>
              No abandoned baskets in this range.
            </div>
          ) : (
            <ul className="vstack" style={{ gap: 8, margin: 0, padding: 0, listStyle: 'none' }}>
              {busiest.map(({ n, h }) => (
                <li key={h} className="hstack" style={{ gap: 10 }}>
                  <span style={{ width: 54, flex: 'none' }} className="mono">
                    {hourLabel(h)}
                  </span>
                  <span style={{ flex: 1 }}>
                    <Bar pct={(n / peak) * 100} tone="tomato" />
                  </span>
                  <span style={{ width: 70, textAlign: 'right', flex: 'none' }}>
                    {plural(n, 'basket')}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="glass card" style={{ padding: 0 }}>
        <div className="card__head" style={{ padding: '18px 20px 0' }}>
          <h2 className="card__title" style={{ fontSize: 15 }}>
            Left behind most often
          </h2>
        </div>
        {data.leftBehind.length === 0 ? (
          <div className="empty" style={{ padding: '28px 16px' }}>
            Nothing was left in an abandoned basket in this range.
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Product</th>
                  <th className="num">Abandoned baskets it was in</th>
                </tr>
              </thead>
              <tbody>
                {data.leftBehind.map((p) => (
                  <tr key={p.productId}>
                    <td>{p.name}</td>
                    <td className="num">{p.baskets}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
