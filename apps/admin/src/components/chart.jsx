/**
 * Charts in the shadcn/ui style (ui.shadcn.com/charts), for the admin's Recharts charts.
 *
 * A port of shadcn's `chart.tsx` to this app's plain CSS (styles/theme.css, `.chart*`):
 *   ChartContainer       — sizes the chart, and turns a `config` into CSS colour variables:
 *                          { gmv: { label: 'Revenue', color: 'var(--leaf)' } } → var(--color-gmv)
 *   ChartTooltip         — Recharts' Tooltip, to pair with ChartTooltipContent
 *   ChartTooltipContent  — the shadcn card: the label, then a coloured mark, name and value a row
 *   ChartLegend / ChartLegendContent — the small squares and names under a chart
 *   AreaGradient         — the fade under an area (shadcn's "Area Chart - Gradient")
 *
 * Every series is named in `config`, so the tooltip and legend say "Revenue", not "gmv".
 */
import { createContext, useContext, useId } from 'react';
import { Legend, ResponsiveContainer, Tooltip } from 'recharts';

const ChartContext = createContext(/** @type {Record<string, any>} */ ({}));
const useChart = () => useContext(ChartContext);

/** @typedef {Record<string, { label?: string, color?: string }>} ChartConfig */

/**
 * @param {{ config: ChartConfig, height?: number|string, className?: string, style?: any, children: any }} props
 */
export function ChartContainer({ config, height = 260, className = '', style, children }) {
  const id = `chart-${useId().replace(/[^a-zA-Z0-9-]/g, '')}`;
  const vars = Object.fromEntries(
    Object.entries(config)
      .filter(([, c]) => c.color)
      .map(([k, c]) => [`--color-${cssKey(k)}`, c.color]),
  );
  return (
    <ChartContext.Provider value={config}>
      <div data-chart={id} className={`chart ${className}`} style={{ height, ...vars, ...style }}>
        <ResponsiveContainer width="100%" height="100%">
          {children}
        </ResponsiveContainer>
      </div>
    </ChartContext.Provider>
  );
}

/** A config key as a CSS custom-property name ("Back within 7 days" → "Back-within-7-days"). */
export const cssKey = (k) => String(k).replace(/[^a-zA-Z0-9_-]/g, '-');
/** The colour variable for one series of the nearest ChartContainer. */
export const colorVar = (k) => `var(--color-${cssKey(k)})`;

export const ChartTooltip = Tooltip;
export const ChartLegend = Legend;

/**
 * @param {{
 *   active?: boolean, payload?: any[], label?: any,
 *   indicator?: 'dot'|'line'|'dashed', hideLabel?: boolean,
 *   labelFormatter?: (label: any, payload: any[]) => any,
 *   formatter?: (value: any, name: string, item: any) => any,
 * }} props
 */
export function ChartTooltipContent({
  active,
  payload,
  label,
  indicator = 'dot',
  hideLabel = false,
  labelFormatter,
  formatter,
}) {
  const config = useChart();
  if (!active || !payload?.length) return null;
  const head = hideLabel ? null : labelFormatter ? labelFormatter(label, payload) : label;
  return (
    <div className="chart-tip">
      {head != null && head !== '' ? <div className="chart-tip__label">{head}</div> : null}
      <div className="chart-tip__rows">
        {payload.map((item) => {
          const key = item.dataKey ?? item.name;
          const conf = config[key] || config[item.name] || {};
          const color = item.payload?.fill || item.color || item.fill || conf.color;
          return (
            <div key={String(key)} className="chart-tip__row">
              <span
                className={`chart-tip__mark chart-tip__mark--${indicator}`}
                style={{
                  background: indicator === 'dashed' ? 'transparent' : color,
                  borderColor: color,
                }}
              />
              <span className="chart-tip__name">{conf.label || item.name}</span>
              <span className="chart-tip__value">
                {formatter
                  ? formatter(item.value, conf.label || item.name, item)
                  : Number(item.value).toLocaleString('en-IN')}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** @param {{ payload?: any[], nameKey?: string }} props */
export function ChartLegendContent({ payload, nameKey }) {
  const config = useChart();
  if (!payload?.length) return null;
  return (
    <div className="chart-legend">
      {payload.map((item) => {
        const key = nameKey ? item.payload?.[nameKey] : (item.dataKey ?? item.value);
        const conf = config[key] || {};
        return (
          <span key={String(key)} className="chart-legend__item">
            <span className="chart-legend__mark" style={{ background: item.color }} />
            {conf.label || item.value}
          </span>
        );
      })}
    </div>
  );
}

/**
 * The fade under an area, as shadcn draws it. Put it in the chart's <defs> and fill the Area with
 * `url(#fill-<key>)`.
 * @param {{ k: string, from?: number, to?: number }} props
 */
export function AreaGradient({ k, from = 0.8, to = 0.1 }) {
  return (
    <linearGradient id={`fill-${cssKey(k)}`} x1="0" y1="0" x2="0" y2="1">
      <stop offset="5%" stopColor={colorVar(k)} stopOpacity={from} />
      <stop offset="95%" stopColor={colorVar(k)} stopOpacity={to} />
    </linearGradient>
  );
}

/** Rupees on an axis: ₹850, ₹12k. */
export const rupeeTick = (v) => {
  const n = Number(v);
  if (Math.abs(n) < 1000) return `₹${n}`;
  const k = n / 1000;
  // ₹1.5k, not "₹2k" twice on one axis; whole thousands stay short (₹12k).
  return `₹${Number.isInteger(k) || Math.abs(k) >= 10 ? Math.round(k) : k.toFixed(1)}k`;
};
/** Rupees in a tooltip: ₹12,400. */
export const rupees = (v) => `₹${Number(v).toLocaleString('en-IN')}`;
