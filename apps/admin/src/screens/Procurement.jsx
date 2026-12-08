/**
 * Procurement — the buy list. Every open order's items, grouped by product, so the operator knows
 * exactly how much to procure: ordered quantity + a per-item buffer (spoilage / trim / short-weight,
 * editable inline) rounded up to a purchase unit, with the cost of buying it. Filter to one delivery
 * date to build a single run's list, apply a run-level buffer override, tick items off as bought
 * (shared checklist), and export the purchase CSV. Also summarised by farm/source.
 */
import { useEffect, useState } from 'react';
import { toast, useResource } from '../lib/useApi.js';
import { api } from '../lib/api.js';
import { viewOnlyNow } from '../lib/nav-access.js';
import { CountRupee, ErrorNote, TableSkeleton, Thumb } from '../components/ui.jsx';
import { IconCheck, IconDownload, IconCopy } from '../components/icons.jsx';
import { inr, num, shortDate, titleCase, unitWord } from '../lib/format.js';
import { Tabs } from '../components/business.jsx';
import { WastagePanel } from './Wastage.jsx';

const UNIT_SHORT = { KG: 'kg', BUNCH: 'bunch', PIECE: 'pc', DOZEN: 'dz', PACK: 'pack' };
const qty = (q, unit) =>
  `${Number(q).toLocaleString('en-IN', { maximumFractionDigits: 2 })} ${UNIT_SHORT[unit] || ''}`;

const LANG_OPTS = [
  { code: 'en', label: 'English' },
  { code: 'hi', label: 'हिंदी · Hindi' },
  { code: 'te', label: 'తెలుగు · Telugu' },
];

const PROC_TABS = [
  { key: 'buy', label: 'Buy list' },
  { key: 'wastage', label: 'Buffer & wastage' },
];

/** Procurement: the buy list, and (second tab) what the buffer cost and how much of it was wasted. */
export function Procurement() {
  const [tab, setTab] = useState('buy');
  const tabs = <Tabs tabs={PROC_TABS} value={tab} onChange={setTab} />;
  if (tab === 'buy') return <BuyList tabs={tabs} />;
  return (
    <>
      <header className="topbar">
        <div>
          <h1 className="page-title">Procurement</h1>
          <p className="page-sub">
            The extra bought on top of every order: what it cost, what was used, what was thrown
            away
          </p>
        </div>
      </header>
      {tabs}
      <WastagePanel />
    </>
  );
}

/** @param {{ tabs: any }} props */
function BuyList({ tabs }) {
  // '' means "whatever the next run is" — the server resolves it and tells us in filters.date.
  // Defaulting to 'all' here is what summed three weeks of orders into one buy list.
  const [date, setDate] = useState('');
  const [communityId, setCommunityId] = useState('all');
  const [win, setWin] = useState('all');
  const [override, setOverride] = useState(''); // run-level buffer override %, as applied
  // What is in the box. It is applied once typing pauses: "15" used to fetch the whole list for
  // "1" and then again for "15".
  const [overrideText, setOverrideText] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setOverride(overrideText), 400);
    return () => clearTimeout(t);
  }, [overrideText]);
  const [editBuf, setEditBuf] = useState({});
  const [langMenu, setLangMenu] = useState(false);

  const params = new URLSearchParams();
  if (date) params.set('date', date);
  if (communityId !== 'all') params.set('communityId', communityId);
  if (win !== 'all') params.set('window', win);
  if (override !== '' && Number(override) >= 0) params.set('bufferPct', override);
  const qs = params.toString() ? `?${params.toString()}` : '';
  const { data, loading, error, reload } = useResource(`/admin/procurement${qs}`);
  // The server resolves an empty date to the next run and reports it back, so the chips can show
  // which day the list on screen is for instead of leaving nothing selected.
  const activeDate = data?.filters?.date || date;

  // Cost-buffer approval — settings + the flagged buys awaiting a decision.
  const { data: settingsData, reload: reloadSettings } = useResource('/admin/procurement/settings');
  const settings = settingsData?.settings;
  const [bufPct, setBufPct] = useState('');
  const [autoApprove, setAutoApprove] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  useEffect(() => {
    if (settings) {
      setBufPct(String(settings.costBufferPct));
      setAutoApprove(!!settings.autoApprove);
    }
  }, [settings]);

  const {
    data: apprData,
    loading: apprLoading,
    error: apprError,
    reload: reloadApprovals,
  } = useResource('/admin/procurement/approvals');
  const approvals = apprData?.approvals || [];
  const apprCount = apprData?.count ?? approvals.length;
  const [deciding, setDeciding] = useState({});

  async function saveSettings(patch, msg) {
    setSavingSettings(true);
    try {
      const r = await api.patch('/admin/procurement/settings', patch);
      if (r?.settings) {
        setBufPct(String(r.settings.costBufferPct));
        setAutoApprove(!!r.settings.autoApprove);
      }
      toast(msg || 'Settings saved');
      reloadSettings();
    } catch (e) {
      toast(e.message || 'Could not save', 'err');
      if (settings) setAutoApprove(!!settings.autoApprove); // revert optimistic toggle
    } finally {
      setSavingSettings(false);
    }
  }
  // Named distinctly from the per-item `saveBuffer(productId, …)` below: two `function saveBuffer`
  // declarations in one scope meant the later one won, and this Save button silently did nothing.
  function saveCostBuffer() {
    const n = Number(bufPct);
    if (!Number.isInteger(n) || n < 0 || n > 100)
      return toast('Enter a whole number between 0 and 100.', 'err');
    if (settings && n === Number(settings.costBufferPct)) return;
    saveSettings({ costBufferPct: n }, 'Buffer saved');
  }
  // Save stays off until the number differs from the one on file — it used to be a live button
  // that did nothing.
  const costBufferSame =
    !!settings && bufPct !== '' && Number(bufPct) === Number(settings.costBufferPct);
  function toggleAutoApprove() {
    const next = !autoApprove;
    setAutoApprove(next); // optimistic — reverted on error
    saveSettings({ autoApprove: next }, next ? 'Auto-approve on' : 'Every buy needs approval');
  }

  // One product can be waiting for two delivery days at once, so a line is "day + product" — for
  // the React key, for the busy mark, and for the server, which files each cost under its day.
  // Sending the product alone made the server look under "all days" and answer "No submitted cost
  // for that line" for every cost entered against a particular day.
  const lineKey = (a) => `${a.dateKey || 'all'}|${a.productId}`;
  async function decide(a, decision) {
    const k = lineKey(a);
    setDeciding((s) => ({ ...s, [k]: decision }));
    try {
      await api.post('/admin/procurement/approve', {
        productId: a.productId,
        date: a.dateKey || undefined,
        decision,
      });
      toast(decision === 'APPROVE' ? 'Buy approved' : 'Buy rejected');
      reloadApprovals();
      reload();
    } catch (e) {
      toast(e.message || 'Could not update', 'err');
    } finally {
      setDeciding((s) => {
        const n = { ...s };
        delete n[k];
        return n;
      });
    }
  }

  // No estimate to compare with (the server sends null) is not "0%": say so, in a neutral colour.
  const varPct = (v) =>
    v == null
      ? 'no estimate'
      : `${v > 0 ? '+' : ''}${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`;
  const varTint = (v) =>
    v == null
      ? { bg: 'rgba(14, 27, 20, 0.06)', fg: 'var(--ink-2)' }
      : v > 0
        ? { bg: '#fbe3e1', fg: 'var(--tomato)' }
        : { bg: 'var(--leaf-soft)', fg: 'var(--leaf-deep)' };

  const dates = data?.dates || [];
  const communities = data?.communities || [];
  // key → the operator's own name for that window, for both the filter and the spreadsheet header.
  const windowLabels = new Map((data?.windows || []).map((w) => [w.key, w.label]));

  async function saveBuffer(productId, rawValue, currentPct) {
    setEditBuf((s) => {
      const n = { ...s };
      delete n[productId];
      return n;
    });
    const bufferPct = Number(rawValue);
    if (!Number.isFinite(bufferPct) || bufferPct < 0 || bufferPct > 100) return;
    if (bufferPct === Number(currentPct)) return;
    try {
      await api.patch(`/admin/products/${productId}`, { bufferPct });
      toast('Buffer updated');
      reload();
    } catch (e) {
      toast(e.message || 'Could not update', 'err');
    }
  }

  async function toggleProcured(productId, next) {
    try {
      await api.post('/admin/procurement/mark', {
        productId,
        date: activeDate && activeDate !== 'all' ? activeDate : undefined,
        procured: next,
      });
      reload();
    } catch (e) {
      toast(e.message || 'Could not update', 'err');
    }
  }

  /**
   * The buy list as a message a person can read on a phone.
   *
   * A spreadsheet is the wrong shape for WhatsApp, which is where the buyer actually reads it —
   * pasted into a chat a CSV wraps into a wall of commas, and the Telugu build is worse because the
   * words are longer. Two details make this legible where the earlier version was not:
   *
   *  • It is wrapped in a ``` block. WhatsApp collapses runs of spaces in ordinary text, so column
   *    padding did nothing at all; inside a monospace block it survives, and the quantities line up.
   *  • The heading names the RUN — delivery day, community, slot — not the day it was copied. A list
   *    forwarded to the market must not be mistakable for another day's or another community's.
   */
  function listAsText() {
    if (!data) return '';
    const dayLabel =
      activeDate && activeDate !== 'all'
        ? new Date(`${activeDate}T00:00:00`).toLocaleDateString('en-IN', {
            weekday: 'short',
            day: 'numeric',
            month: 'short',
          })
        : 'All open days';
    const where =
      communityId !== 'all' ? communities.find((c) => c.id === communityId)?.name : null;
    const slot = win !== 'all' ? windowLabels.get(win) || titleCase(win) : null;

    const head = ['FOODUCIA · Buy list', dayLabel, where, slot].filter(Boolean).join(' · ');

    // Widest quantity in the whole list, so every column lines up rather than each category
    // finding its own width.
    const qtyOf = (it) =>
      `${String(Number(it.procureQty)).replace(/\.0+$/, '')} ${it.unit.toLowerCase()}`;
    const width = Math.max(
      ...data.byCategory.flatMap((g) => g.items.map((it) => qtyOf(it).length)),
      4,
    );

    const lines = ['```', head, ''];
    for (const g of data.byCategory) {
      lines.push(g.name.toUpperCase());
      for (const it of g.items) {
        const tick = it.procured ? '✓' : '·';
        lines.push(`${tick} ${qtyOf(it).padStart(width)}  ${it.name}`);
      }
      lines.push('');
    }
    lines.push(`${data.skuCount} items · est. ${inr(data.totalProcureCostPaise)}`);
    lines.push('```');
    return lines.join('\n');
  }

  async function copyList() {
    const text = listAsText();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      toast('Buy list copied — paste it into WhatsApp');
    } catch {
      toast('Could not copy. Check the browser permissions.', 'err');
    }
  }

  async function downloadCsv(lang = 'en') {
    const p = new URLSearchParams(params);
    if (lang !== 'en') p.set('lang', lang);
    setLangMenu(false);
    // Name the file after the run it is FOR, not the day it was pressed — a list forwarded to the
    // market must not be mistakable for another day's or another community's.
    const day =
      activeDate && activeDate !== 'all' ? activeDate : new Date().toISOString().slice(0, 10);
    const scope = communityId !== 'all' ? `-${communityId.replace(/[^a-z0-9]/gi, '')}` : '';
    try {
      await api.download(
        `/admin/procurement/export.xlsx${p.toString() ? `?${p.toString()}` : ''}`,
        `f2f-purchase-list-${lang}-${day}${scope}.xlsx`,
      );
      toast(
        `Purchase list exported · ${LANG_OPTS.find((l) => l.code === lang).label.split(' ')[0]}`,
      );
    } catch (e) {
      toast(e.message || 'Could not export', 'err');
    }
  }

  const overrideActive = data?.filters?.bufferOverride != null;

  return (
    <>
      <header className="topbar">
        <div>
          <h1 className="page-title">Procurement</h1>
          <p className="page-sub">
            What to buy for the open orders · quantity + buffer, rounded to purchase units
          </p>
        </div>
        <div className="topbar__actions">
          {/* The spreadsheet is for the desk; this is for the person in the market reading it on a
              phone. Same list, one item per line, quantity first. */}
          <button className="btn" onClick={copyList} disabled={!data || !data.skuCount}>
            <IconCopy size={17} /> Copy buy list
          </button>
          <div className="dropdown">
            <button data-read className="btn btn--accent" onClick={() => setLangMenu((v) => !v)}>
              <IconDownload size={17} /> Purchase list (.xlsx) ▾
            </button>
            {langMenu && (
              <>
                <div className="dropdown__scrim" onClick={() => setLangMenu(false)} />
                <div className="dropdown__menu">
                  <div className="dropdown__label">Download in</div>
                  {LANG_OPTS.map((l) => (
                    <button
                      key={l.code}
                      className="dropdown__item"
                      onClick={() => downloadCsv(l.code)}
                    >
                      {l.label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      </header>
      {tabs}

      <div className="grid-2" style={{ gridTemplateColumns: '1fr 1fr', alignItems: 'start' }}>
        {/* cost-buffer approval settings */}
        <div className="glass card reveal">
          <div className="card__head">
            <h2 className="card__title" style={{ fontSize: 15 }}>
              Cost-buffer approval
            </h2>
          </div>
          <div className="field">
            <label className="field__label">
              Auto-approve within ±{bufPct === '' ? 0 : bufPct}% of the estimate
            </label>
            <div className="hstack" style={{ gap: 8 }}>
              <input
                disabled={viewOnlyNow()}
                className="field__input"
                type="number"
                min="0"
                max="100"
                inputMode="numeric"
                value={bufPct}
                onChange={(e) => setBufPct(num(e.target.value, { max: 100, integer: true }))}
                onKeyDown={(e) => e.key === 'Enter' && saveCostBuffer()}
                style={{ width: 110 }}
              />
              <span className="muted" style={{ fontSize: 13 }}>
                %
              </span>
              <button
                data-write
                className="btn btn--primary"
                onClick={saveCostBuffer}
                disabled={savingSettings || costBufferSame}
                title={costBufferSame ? 'Nothing was changed' : undefined}
              >
                Save
              </button>
            </div>
          </div>
          <div className="field">
            <label className="field__label">Approval mode</label>
            <div>
              <button
                type="button"
                className={`chip${autoApprove ? ' is-active' : ''}`}
                onClick={toggleAutoApprove}
                disabled={viewOnlyNow() || savingSettings}
                title="Toggle auto-approve"
              >
                {autoApprove ? 'Auto-approve on' : 'Every buy needs approval'}
              </button>
            </div>
          </div>
          <p className="field__hint">
            If the price paid is within this band of the estimate, the buy is approved
            automatically. Outside it, it waits here for your approval.
          </p>
        </div>

        {/* buys awaiting approval */}
        <div className="glass card reveal">
          <div className="card__head">
            <h2 className="card__title" style={{ fontSize: 15 }}>
              Awaiting approval{apprCount ? ` · ${apprCount}` : ''}
            </h2>
          </div>
          {apprError ? (
            <ErrorNote error={apprError} onRetry={reloadApprovals} />
          ) : apprLoading ? (
            <TableSkeleton rows={3} />
          ) : approvals.length === 0 ? (
            <div className="empty">Nothing waiting — everything&rsquo;s within budget.</div>
          ) : (
            <div className="vstack" style={{ gap: 0 }}>
              {approvals.map((a, i) => {
                const tint = varTint(a.variancePct);
                const busy = deciding[lineKey(a)];
                return (
                  <div
                    key={lineKey(a)}
                    className="hstack"
                    style={{
                      justifyContent: 'space-between',
                      padding: '12px 0',
                      borderTop: i === 0 ? 'none' : '1px solid var(--hairline)',
                      gap: 10,
                    }}
                  >
                    <div>
                      <div className="hstack" style={{ gap: 8 }}>
                        <span style={{ fontWeight: 600 }}>{a.name}</span>
                        <span className="badge" style={{ background: tint.bg, color: tint.fg }}>
                          {varPct(a.variancePct)}
                        </span>
                      </div>
                      <div className="muted" style={{ fontSize: 12, marginTop: 3 }}>
                        <span className="rupee">{inr(a.estCostPaise)}</span> →{' '}
                        <span className="rupee">{inr(a.actualCostPaise)}</span>
                        {a.unit ? ` · ${unitWord(a.unit)}` : ''}
                      </div>
                    </div>
                    <div className="hstack" style={{ gap: 6 }}>
                      <button
                        data-write
                        className="btn btn--primary"
                        onClick={() => decide(a, 'APPROVE')}
                        disabled={!!busy}
                      >
                        {busy === 'APPROVE' ? '…' : 'Approve'}
                      </button>
                      <button
                        data-write
                        className="btn btn--ghost"
                        onClick={() => decide(a, 'REJECT')}
                        style={{ color: 'var(--tomato)' }}
                        disabled={!!busy}
                      >
                        {busy === 'REJECT' ? '…' : 'Reject'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {!loading && !error && data && (
        <section
          className="stat-grid stagger"
          style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}
        >
          <div className="glass stat">
            <div className="stat__value">
              <CountRupee paise={data.totalProcureCostPaise} />
            </div>
            <div className="stat__label">Estimated to procure</div>
          </div>
          <div className="glass stat">
            <div className="stat__value">{data.skuCount}</div>
            <div className="stat__label">Distinct products</div>
          </div>
          <div className="glass stat">
            <div className="stat__value">
              {data.procuredCount}
              <span style={{ fontSize: 18, color: 'var(--ink-3)' }}> / {data.skuCount}</span>
            </div>
            <div className="stat__label">Bought so far</div>
            <div
              style={{
                height: 6,
                borderRadius: 6,
                background: 'rgba(14,27,20,0.06)',
                overflow: 'hidden',
                marginTop: 10,
              }}
            >
              <div
                style={{
                  height: '100%',
                  width: `${data.skuCount ? (data.procuredCount / data.skuCount) * 100 : 0}%`,
                  background: 'linear-gradient(90deg, var(--leaf), var(--sprout-deep))',
                  borderRadius: 6,
                  transition: 'width 0.6s var(--ease-out)',
                }}
              />
            </div>
          </div>
          <div className="glass stat">
            <div className="stat__value">{data.orderCount}</div>
            <div className="stat__label">Open orders covered</div>
          </div>
        </section>
      )}

      <div className="toolbar" style={{ gap: 7 }}>
        <span className="muted" style={{ fontSize: 12.5, marginRight: 4 }}>
          Delivery day
        </span>
        <button
          className={`chip${activeDate === 'all' ? ' is-active' : ''}`}
          onClick={() => setDate('all')}
        >
          All open
        </button>
        {dates.map((d) => (
          <button
            key={d}
            className={`chip${activeDate === d ? ' is-active' : ''}`}
            onClick={() => setDate(d)}
          >
            {shortDate(d)}
          </button>
        ))}
        <span className="spacer" />
        {/* Buying for one apartment complex is a different run from buying for all seven, and the
            slot matters too — the morning bag is picked before the evening one. Both narrow the
            list AND the spreadsheet, so what the buyer carries to the market is what they see.
            The slot list is the UNION of every community's windows, because the buyer shops across
            communities that may not run the same ones. */}
        <span className="muted" style={{ fontSize: 12.5 }}>
          Community
        </span>
        <select
          className="buf-input"
          style={{ width: 'auto', minWidth: 150 }}
          value={communityId}
          onChange={(e) => setCommunityId(e.target.value)}
        >
          <option value="all">All communities</option>
          {communities.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <span className="muted" style={{ fontSize: 12.5 }}>
          Slot
        </span>
        <select
          className="buf-input"
          style={{ width: 'auto', minWidth: 110 }}
          value={win}
          onChange={(e) => setWin(e.target.value)}
        >
          <option value="all">All slots</option>
          {[...windowLabels].map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
        <span className="spacer" />
        <span className="muted" style={{ fontSize: 12.5 }}>
          Run buffer
        </span>
        <input
          className="buf-input"
          type="number"
          min="0"
          max="100"
          inputMode="numeric"
          placeholder="auto"
          value={overrideText}
          onChange={(e) => setOverrideText(num(e.target.value, { max: 100, integer: true }))}
          onKeyDown={(e) => e.key === 'Enter' && setOverride(overrideText)}
          onBlur={() => setOverride(overrideText)}
        />
        <span className="muted" style={{ fontSize: 12 }}>
          %
        </span>
        {overrideActive && (
          <button
            className="chip is-active"
            onClick={() => {
              setOverrideText('');
              setOverride('');
            }}
            title="Clear override"
          >
            override on ✕
          </button>
        )}
      </div>

      {!loading && !error && data && data.byCategory.length > 0 && (
        <p className="muted" style={{ fontSize: 12.5, margin: '-4px 2px 0', maxWidth: 720 }}>
          Tick each item as you buy it. <b>To procure</b> = ordered + buffer, rounded up to a whole
          purchase unit (kg in half-kilos) — buffer covers spoilage, trim and short weight.
        </p>
      )}

      {error ? (
        <ErrorNote error={error} onRetry={reload} />
      ) : loading ? (
        <div className="glass">
          <TableSkeleton />
        </div>
      ) : data.byCategory.length === 0 ? (
        <div className="glass card empty">No open orders to procure for.</div>
      ) : (
        <div className="grid-2" style={{ gridTemplateColumns: '1fr 300px', alignItems: 'start' }}>
          <div className="vstack" style={{ gap: 18 }}>
            {data.byCategory.map((g) => (
              <div key={g.categoryId} className="glass reveal" style={{ overflow: 'hidden' }}>
                <div
                  className="hstack"
                  style={{ justifyContent: 'space-between', padding: '14px 18px 10px' }}
                >
                  <h2 className="card__title" style={{ fontSize: 15 }}>
                    {g.name}
                  </h2>
                  <span className="muted" style={{ fontSize: 12.5 }}>
                    {g.items.length} items · <span className="rupee">{inr(g.subtotalPaise)}</span>
                  </span>
                </div>
                <div className="table-wrap">
                  <table className="data">
                    <thead>
                      <tr>
                        <th style={{ width: 40 }}></th>
                        <th>Product</th>
                        <th style={{ textAlign: 'right' }}>Ordered</th>
                        <th style={{ textAlign: 'center', width: 90 }}>Buffer</th>
                        <th style={{ textAlign: 'right' }}>To procure</th>
                        <th style={{ textAlign: 'right' }}>Est. cost</th>
                      </tr>
                    </thead>
                    <tbody>
                      {g.items.map((it) => {
                        const editing = editBuf[it.productId] !== undefined;
                        return (
                          <tr
                            key={it.productId}
                            style={it.procured ? { opacity: 0.55 } : undefined}
                          >
                            <td>
                              <button
                                disabled={viewOnlyNow()}
                                className={`tick${it.procured ? ' tick--on' : ''}`}
                                onClick={() => toggleProcured(it.productId, !it.procured)}
                                title={it.procured ? 'Bought — click to undo' : 'Mark as bought'}
                                aria-label="Mark procured"
                              >
                                {it.procured && <IconCheck size={13} />}
                              </button>
                            </td>
                            <td>
                              <div className="prodcell">
                                <Thumb name={it.name} tint={g.tint} />
                                <div>
                                  <div
                                    className="prodcell__name"
                                    style={
                                      it.procured ? { textDecoration: 'line-through' } : undefined
                                    }
                                  >
                                    {it.name}
                                  </div>
                                  <div className="prodcell__alias">
                                    {it.farm} · {it.orders} order{it.orders > 1 ? 's' : ''}
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className="num" style={{ textAlign: 'right' }}>
                              {qty(it.requiredQty, it.unit)}
                            </td>
                            <td style={{ textAlign: 'center' }}>
                              <span className="hstack" style={{ gap: 3, justifyContent: 'center' }}>
                                <input
                                  className="buf-input"
                                  type="number"
                                  min="0"
                                  max="100"
                                  inputMode="numeric"
                                  value={editing ? editBuf[it.productId] : it.bufferPct}
                                  onChange={(e) =>
                                    setEditBuf((s) => ({
                                      ...s,
                                      [it.productId]: num(e.target.value, {
                                        max: 100,
                                        integer: true,
                                      }),
                                    }))
                                  }
                                  onBlur={(e) =>
                                    saveBuffer(it.productId, e.target.value, it.bufferPct)
                                  }
                                  onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                                  disabled={viewOnlyNow() || overrideActive}
                                  title={
                                    overrideActive
                                      ? 'Run override active — clear it to edit per item'
                                      : ''
                                  }
                                />
                                <span className="muted" style={{ fontSize: 12 }}>
                                  %
                                </span>
                              </span>
                              <div className="muted" style={{ fontSize: 10.5, marginTop: 2 }}>
                                +{qty(it.bufferQty, it.unit)}
                              </div>
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              <span style={{ fontWeight: 700, fontFamily: 'var(--font-display)' }}>
                                {qty(it.procureQty, it.unit)}
                              </span>
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              <span className="rupee">{inr(it.procureCostPaise)}</span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>

          <div className="glass card reveal" style={{ position: 'sticky', top: 12 }}>
            <div className="card__head">
              <h2 className="card__title" style={{ fontSize: 15 }}>
                Spend by source
              </h2>
            </div>
            <div className="vstack" style={{ gap: 0 }}>
              {data.bySource.map((s, i) => {
                const max = Number(data.bySource[0].procureCostPaise) || 1;
                return (
                  <div
                    key={s.farm}
                    style={{
                      padding: '10px 0',
                      borderBottom:
                        i < data.bySource.length - 1 ? '1px solid var(--hairline)' : 'none',
                    }}
                  >
                    <div
                      className="hstack"
                      style={{ justifyContent: 'space-between', marginBottom: 6 }}
                    >
                      <span style={{ fontSize: 13, fontWeight: 500 }}>{s.farm}</span>
                      <span className="rupee" style={{ fontSize: 13.5 }}>
                        {inr(s.procureCostPaise)}
                      </span>
                    </div>
                    <div
                      style={{
                        height: 6,
                        borderRadius: 6,
                        background: 'rgba(14,27,20,0.06)',
                        overflow: 'hidden',
                      }}
                    >
                      <div
                        style={{
                          height: '100%',
                          width: `${(Number(s.procureCostPaise) / max) * 100}%`,
                          background: 'linear-gradient(90deg, var(--leaf), var(--sprout-deep))',
                          borderRadius: 6,
                        }}
                      />
                    </div>
                    <div className="muted" style={{ fontSize: 10.5, marginTop: 4 }}>
                      {s.items} item{s.items > 1 ? 's' : ''}
                    </div>
                  </div>
                );
              })}
            </div>
            <div
              className="hstack"
              style={{
                justifyContent: 'space-between',
                marginTop: 14,
                paddingTop: 12,
                borderTop: '2px solid var(--hairline)',
              }}
            >
              <span style={{ fontWeight: 600, fontFamily: 'var(--font-display)' }}>Total</span>
              <span className="rupee" style={{ fontSize: 18 }}>
                {inr(data.totalProcureCostPaise)}
              </span>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
