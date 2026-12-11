/**
 * Catalog — the operator's product list. Search + category filter, row-click to edit, and a create
 * drawer. Talks to GET/POST/PATCH/DELETE /admin/products. Prices are shown and edited in rupees but
 * always cross the wire as integer paise.
 */
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { confirmAsk, toast, usePager, useResource } from '../lib/useApi.js';
import { api } from '../lib/api.js';
import { viewOnlyNow } from '../lib/nav-access.js';
import {
  Drawer as UiDrawer,
  ErrorNote,
  Needed,
  Pager,
  TableSkeleton,
  Thumb,
} from '../components/ui.jsx';
import { IconBook, IconEdit, IconPlus, IconSearch, IconTrash } from '../components/icons.jsx';
import { ProductStoryDrawer } from './ProductStory.jsx';
import { StoryImportDrawer } from './StoryImport.jsx';
import { SectionGatesDrawer } from './SectionGates.jsx';
import { WeeklyGuidanceDrawer } from './WeeklyGuidance.jsx';
import { UNIT_LABEL, inr, noLead, num, toPaise, toRupees, unitWord } from '../lib/format.js';

/** Drawers are portalled to <body> so no card's stacking layer paints over them. */
const Drawer = (props) => createPortal(<UiDrawer {...props} />, document.body);

const UNITS = ['KG', 'BUNCH', 'PIECE', 'DOZEN', 'PACK'];
/** The server's limits for a product's aliases (routes/admin/products.js): how many, how long. */
const MAX_ALIASES = 12;
const MAX_ALIAS_CHARS = 60;
/** Category colours the API accepts (the chip and placeholder tile in the app). */
const TINTS = ['mint', 'butter', 'sky', 'blush', 'lilac', 'sand', 'leaf', 'peach'];

/** Availability states, with what each means for the customer (shown in the picker). */
const AVAIL = {
  AVAILABLE: { label: 'Available', cls: 'av-available', hint: 'Customers can order it' },
  SOLD_OUT: { label: 'Sold out', cls: 'av-sold', hint: 'Shown, but can’t be added to a basket' },
  HIDDEN: { label: 'Hidden', cls: 'av-hidden', hint: 'Removed from the app catalog' },
};
const availOf = (p) => p.availability || (p.isActive === false ? 'HIDDEN' : 'AVAILABLE');

export function Catalog() {
  const { data, loading, error, reload } = useResource('/admin/products');
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('all');
  const [editing, setEditing] = useState(null); // product | 'new' | null
  const [availFor, setAvailFor] = useState(null); // product id whose availability menu is open
  const [story, setStory] = useState(null); // product whose app page text is being edited
  const [importing, setImporting] = useState(false); // row 39b: story cards from the sheet
  const [managingCats, setManagingCats] = useState(false);
  const [gates, setGates] = useState(false); // rows 36 and 40: dairy and meat checks
  const [weekly, setWeekly] = useState(false); // row 30: weekly amounts per product

  const products = useMemo(() => data?.products || [], [data]);
  const categories = data?.categories || [];

  const filtered = useMemo(() => {
    const nq = q.trim().toLowerCase();
    return products.filter((p) => {
      if (cat !== 'all' && p.categoryId !== cat) return false;
      if (!nq) return true;
      return `${p.name} ${(p.aliases || []).join(' ')}`.toLowerCase().includes(nq);
    });
  }, [products, q, cat]);
  const pager = usePager(filtered, 25, `${q}|${cat}`);

  // The status badge is a deliberate control, but it used to CYCLE on every click (Available → Sold
  // out → Hidden), so a stray click silently hid a product. Now it opens a small picker and the
  // operator chooses the state explicitly.
  async function setAvailability(p, next) {
    setAvailFor(null);
    if (next === availOf(p)) return;
    try {
      await api.patch(`/admin/products/${p.id}`, { availability: next });
      toast(`${p.name} · ${AVAIL[next].label}`);
      reload();
    } catch (e) {
      toast(e.message || 'Could not update', 'err');
    }
  }

  return (
    <>
      <header className="topbar">
        <div>
          <h1 className="page-title">Products</h1>
          <p className="page-sub">
            {products.length} in the catalog · {categories.length} categories
          </p>
        </div>
        <div className="hstack" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button data-write className="btn btn--ghost" onClick={() => setImporting(true)}>
            <IconBook size={17} /> Load story cards
          </button>
          <button data-write className="btn btn--ghost" onClick={() => setManagingCats(true)}>
            <IconEdit size={17} /> Manage categories
          </button>
          <button className="btn btn--ghost" onClick={() => setGates(true)}>
            Dairy and meat
          </button>
          <button className="btn btn--ghost" onClick={() => setWeekly(true)}>
            Weekly amounts
          </button>
          <button className="btn btn--primary" onClick={() => setEditing('new')}>
            <IconPlus size={18} /> New product
          </button>
        </div>
      </header>

      <div className="toolbar">
        <div className="search">
          <IconSearch size={18} style={{ color: 'var(--ink-3)' }} />
          <input
            placeholder="Search name or alias — tamata, karela…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <div className="toolbar" style={{ gap: 7 }}>
          <button
            className={`chip${cat === 'all' ? ' is-active' : ''}`}
            onClick={() => setCat('all')}
          >
            All
          </button>
          {categories.map((c) => (
            <button
              key={c.id}
              className={`chip${cat === c.id ? ' is-active' : ''}`}
              onClick={() => setCat(c.id)}
            >
              {c.name}
            </button>
          ))}
        </div>
      </div>

      <div className="glass" style={{ overflow: 'hidden' }}>
        {error ? (
          <ErrorNote error={error} onRetry={reload} />
        ) : loading ? (
          <TableSkeleton />
        ) : filtered.length === 0 ? (
          <div className="empty">No products match.</div>
        ) : (
          <>
            {/* The pager must sit OUTSIDE .table-wrap: inside a horizontal scroller it is laid out at
              the viewport width, so its rule and background stopped short of the table's right edge,
              and scrolling the table sideways on a phone carried the whole footer off-screen. */}
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Category</th>
                    <th>Unit</th>
                    <th style={{ textAlign: 'right' }}>Price</th>
                    <th style={{ textAlign: 'right' }}>Daily cap</th>
                    <th>Status</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {pager.slice.map((p) => (
                    <tr key={p.id} onClick={() => setEditing(p)} style={{ cursor: 'pointer' }}>
                      <td>
                        <div className="prodcell">
                          <Thumb name={p.name} image={p.image} tint={p.tint} />
                          <div>
                            <div className="prodcell__name">{p.name}</div>
                            {p.aliases?.length > 0 && (
                              <div className="prodcell__alias">
                                {p.aliases.slice(0, 3).join(' · ')}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="muted">{p.categoryName}</td>
                      <td className="muted">
                        {unitWord(p.unit)}
                        {p.variableWeight ? ' · variable weight' : ''}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <span className="rupee">{inr(p.pricePaise)}</span>
                        <span className="muted" style={{ fontSize: 11 }}>
                          {UNIT_LABEL[p.unit]}
                        </span>
                      </td>
                      <td className="num" style={{ textAlign: 'right' }}>
                        {p.dailyCap}
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <div className="dropdown">
                          <button
                            disabled={viewOnlyNow()}
                            className={`badge avail ${AVAIL[availOf(p)].cls}`}
                            onClick={() => setAvailFor(availFor === p.id ? null : p.id)}
                            title="Change availability"
                            aria-haspopup="menu"
                            aria-expanded={availFor === p.id}
                          >
                            <span className="badge__dot" />
                            {AVAIL[availOf(p)].label}
                            <span className="avail__caret" aria-hidden>
                              ▾
                            </span>
                          </button>
                          {availFor === p.id && (
                            <>
                              <div className="dropdown__scrim" onClick={() => setAvailFor(null)} />
                              <div className="dropdown__menu" role="menu" style={{ minWidth: 230 }}>
                                <div className="dropdown__label">Set availability</div>
                                {Object.entries(AVAIL).map(([code, a]) => (
                                  <button
                                    key={code}
                                    role="menuitemradio"
                                    aria-checked={availOf(p) === code}
                                    className="dropdown__item"
                                    onClick={() => setAvailability(p, code)}
                                  >
                                    <span className={`badge ${a.cls}`} style={{ marginRight: 8 }}>
                                      <span className="badge__dot" />
                                      {a.label}
                                    </span>
                                    <span className="muted" style={{ fontSize: 12 }}>
                                      {a.hint}
                                    </span>
                                  </button>
                                ))}
                              </div>
                            </>
                          )}
                        </div>
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <button
                          className="btn btn--ghost btn--icon"
                          onClick={(e) => {
                            e.stopPropagation();
                            setStory(p);
                          }}
                          aria-label={`Story and recipe for ${p.name}`}
                          title="Story & recipe — what the app’s product page says"
                        >
                          <IconBook size={16} />
                        </button>
                        <button
                          data-write
                          className="btn btn--ghost btn--icon"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditing(p);
                          }}
                          aria-label={`Edit ${p.name}`}
                          title="Price, unit, availability"
                        >
                          <IconEdit size={16} />
                        </button>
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

      {editing && (
        <ProductForm
          product={editing === 'new' ? null : editing}
          categories={categories}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
          onEditStory={(p) => {
            setEditing(null);
            setStory(p);
          }}
        />
      )}
      {story && <ProductStoryDrawer product={story} onClose={() => setStory(null)} />}
      {importing && <StoryImportDrawer onClose={() => setImporting(false)} />}
      {weekly && <WeeklyGuidanceDrawer products={products} onClose={() => setWeekly(false)} />}
      {gates && <SectionGatesDrawer onClose={() => setGates(false)} onChanged={reload} />}
      {managingCats && (
        <CategoriesDrawer
          onClose={() => setManagingCats(false)}
          onChanged={reload}
          onDeleted={(id) => cat === id && setCat('all')}
        />
      )}
    </>
  );
}

/**
 * Categories: rename, recolour, reorder, delete (only an empty one — the server refuses otherwise
 * and says how many products to move), and add. After every change the product list reloads so the
 * category names on it and in the filter chips are current.
 * API: GET/POST /admin/categories, PATCH/DELETE /admin/categories/:id (audit-logged).
 */
function CategoriesDrawer({ onClose, onChanged, onDeleted }) {
  const { data, error, reload } = useResource('/admin/categories');
  const cats = data?.categories || [];
  const nextOrder = cats.reduce((m, c) => Math.max(m, Number(c.order) || 0), 0) + 1;
  const [add, setAdd] = useState({ name: '', tint: 'mint', order: '' });
  const [adding, setAdding] = useState(false);

  const changed = () => {
    reload();
    onChanged();
  };

  async function create() {
    const name = add.name.trim();
    if (name.length < 2) return toast('A category name needs at least 2 characters.', 'err');
    setAdding(true);
    try {
      await api.post('/admin/categories', {
        name,
        tint: add.tint,
        order: add.order === '' ? nextOrder : Number(add.order),
      });
      toast(`${name} added`);
      setAdd({ name: '', tint: 'mint', order: '' });
      changed();
    } catch (e) {
      toast(e.message || 'Could not add the category.', 'err');
    } finally {
      setAdding(false);
    }
  }

  return (
    <Drawer
      title="Categories"
      subtitle="The sections of the app's catalog, in the order shown"
      onClose={onClose}
      footer={null}
    >
      {error ? (
        <ErrorNote error={error} onRetry={reload} />
      ) : !data ? (
        <TableSkeleton rows={4} />
      ) : (
        <div className="vstack" style={{ gap: 10 }}>
          {cats.length === 0 && (
            <div className="empty">No categories yet. Add the first below.</div>
          )}
          {cats.map((c) => (
            <CategoryRow
              key={`${c.id}|${c.name}|${c.tint}|${c.order}`}
              category={c}
              onChanged={changed}
              onDeleted={(id) => {
                onDeleted(id);
                changed();
              }}
            />
          ))}
        </div>
      )}

      <div className="glass card" style={{ marginTop: 18 }}>
        <div className="card__head">
          <h4 className="card__title" style={{ fontSize: 15 }}>
            Add a category
          </h4>
        </div>
        <div className="field">
          <label className="field__label">Name</label>
          <input
            className="field__input"
            value={add.name}
            maxLength={40}
            placeholder="Exotic vegetables"
            onChange={(e) => setAdd((s) => ({ ...s, name: noLead(e.target.value) }))}
            onKeyDown={(e) => e.key === 'Enter' && create()}
          />
        </div>
        <div className="field__row">
          <div className="field">
            <label className="field__label">Colour</label>
            <TintSelect value={add.tint} onChange={(tint) => setAdd((s) => ({ ...s, tint }))} />
          </div>
          <div className="field">
            <label className="field__label">Position</label>
            <input
              className="field__input"
              inputMode="numeric"
              value={add.order}
              placeholder={String(nextOrder)}
              onChange={(e) =>
                setAdd((s) => ({ ...s, order: num(e.target.value, { max: 999, integer: true }) }))
              }
            />
          </div>
        </div>
        <button className="btn btn--primary" onClick={create} disabled={adding}>
          <IconPlus size={17} /> {adding ? 'Adding…' : 'Add category'}
        </button>
        <p className="field__hint">
          Lower positions come first in the app. Leave it empty to put the new one last.
        </p>
      </div>
    </Drawer>
  );
}

function TintSelect({ value, onChange }) {
  return (
    <div className="hstack" style={{ gap: 8, alignItems: 'center' }}>
      <span
        className={`thumb thumb--ph tint-${value || 'mint'}`}
        style={{ width: 28, height: 28, minWidth: 28, borderRadius: 8 }}
        aria-hidden
      />
      <select
        className="field__select"
        value={value || 'mint'}
        onChange={(e) => onChange(e.target.value)}
      >
        {TINTS.map((t) => (
          <option key={t} value={t}>
            {t[0].toUpperCase() + t.slice(1)}
          </option>
        ))}
      </select>
    </div>
  );
}

function CategoryRow({ category, onChanged, onDeleted }) {
  const [f, setF] = useState({
    name: category.name,
    tint: category.tint || 'mint',
    order: String(category.order ?? ''),
  });
  const [busy, setBusy] = useState(false);
  // An emptied Position box is not a change: there is nothing to send for it, and Save used to
  // light up and then do nothing.
  const dirty =
    f.name.trim() !== category.name ||
    f.tint !== (category.tint || 'mint') ||
    (f.order !== '' && f.order !== String(category.order ?? ''));

  async function save() {
    const name = f.name.trim();
    if (name.length < 2) return toast('A category name needs at least 2 characters.', 'err');
    const body = {};
    if (name !== category.name) body.name = name;
    if (f.tint !== (category.tint || 'mint')) body.tint = f.tint;
    if (f.order !== String(category.order ?? '') && f.order !== '') body.order = Number(f.order);
    if (!Object.keys(body).length) return;
    setBusy(true);
    try {
      await api.patch(`/admin/categories/${category.id}`, body);
      toast(`${name} saved`);
      onChanged();
    } catch (e) {
      toast(e.message || 'Could not save the category.', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (
      !(await confirmAsk(
        `Delete the category “${category.name}”?\n\nIt disappears from the app's catalog. Only an empty category can be deleted — if products are still in it, move them to another category first.`,
      ))
    )
      return;
    setBusy(true);
    try {
      await api.del(`/admin/categories/${category.id}`);
      toast(`${category.name} deleted`);
      onDeleted(category.id);
    } catch (e) {
      toast(e.message || 'Could not delete the category.', 'err');
      setBusy(false);
    }
  }

  return (
    <div className="glass card" style={{ padding: 12 }}>
      <div className="field" style={{ marginBottom: 8 }}>
        <label className="field__label">Name</label>
        <input
          className="field__input"
          value={f.name}
          maxLength={40}
          onChange={(e) => setF((s) => ({ ...s, name: noLead(e.target.value) }))}
          onKeyDown={(e) => e.key === 'Enter' && dirty && save()}
        />
      </div>
      <div className="field__row">
        <div className="field">
          <label className="field__label">Colour</label>
          <TintSelect value={f.tint} onChange={(tint) => setF((s) => ({ ...s, tint }))} />
        </div>
        <div className="field">
          <label className="field__label">Position</label>
          <input
            className="field__input"
            inputMode="numeric"
            value={f.order}
            onChange={(e) =>
              setF((s) => ({ ...s, order: num(e.target.value, { max: 999, integer: true }) }))
            }
          />
        </div>
      </div>
      <div className="hstack" style={{ gap: 8, justifyContent: 'flex-end' }}>
        <button
          className="btn btn--ghost btn--sm"
          style={{ color: 'var(--tomato)', marginRight: 'auto' }}
          onClick={remove}
          disabled={busy}
        >
          <IconTrash size={15} /> Delete
        </button>
        <button className="btn btn--primary btn--sm" onClick={save} disabled={!dirty || busy}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  );
}

function ProductForm({ product, categories, onClose, onSaved, onEditStory }) {
  const isNew = !product;
  const [f, setF] = useState(() => ({
    name: product?.name || '',
    category: product?.categoryId || categories[0]?.id || '',
    unit: product?.unit || 'KG',
    increment: product?.increment || '0.25',
    priceR: product ? String(toRupees(product.pricePaise)) : '',
    costR: product ? String(toRupees(product.costPaise)) : '',
    dailyCap: product?.dailyCap || 50,
    bufferPct: product?.bufferPct ?? 10,
    farm: product?.farm || '',
    aliases: (product?.aliases || []).join(', '),
    image: product?.image || '',
    availability: product ? availOf(product) : 'AVAILABLE',
    variableWeight: product ? product.variableWeight : false,
  }));
  // The form as it opened. Save stays off until something differs from it, so "Product saved" is
  // never said for a save that changed nothing.
  const [start] = useState(f);
  const dirty = isNew || Object.keys(f).some((k) => String(f[k]) !== String(start[k]));
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  // Hindi + Telugu name suggestions for the English name, from the server's Groq endpoint.
  // They are SUGGESTIONS: nothing is written until the operator clicks one, and clicking adds it to
  // the aliases field — which is what the app reads for localised names (lib/i18n.js productName).
  // The model is good on everyday produce and fallible on the long tail, so the operator stays the
  // one who decides.
  const [sugg, setSugg] = useState(null); // { hi, te } | null
  const [suggesting, setSuggesting] = useState(false);
  const [suggErr, setSuggErr] = useState(null);
  const typed = f.name.trim();
  useEffect(() => {
    // Only for a real English name; re-asking on every keystroke would bill a call per character.
    if (typed.length < 3 || !/[a-zA-Z]/.test(typed)) {
      setSugg(null);
      setSuggErr(null);
      return;
    }
    let alive = true;
    setSuggesting(true);
    setSuggErr(null);
    const id = setTimeout(async () => {
      try {
        const r = await api.post('/admin/products/suggest-names', {
          name: typed,
          category: categories.find((c) => c.id === f.category)?.name,
        });
        // Normalise to arrays — the endpoint now returns several candidates per language, but
        // tolerate an older single-string shape so a stale API during a deploy still works.
        const toArr = (v) => (Array.isArray(v) ? v : v ? [v] : []);
        const norm = r ? { hi: toArr(r.hi), te: toArr(r.te) } : null;
        if (alive) setSugg(norm && (norm.hi.length || norm.te.length) ? norm : null);
      } catch (err) {
        if (alive) {
          setSugg(null);
          setSuggErr(err.message || 'Could not get suggestions');
        }
      } finally {
        if (alive) setSuggesting(false);
      }
    }, 700);
    return () => {
      alive = false;
      clearTimeout(id);
    };
  }, [typed, f.category, categories]);

  const aliasList = f.aliases
    .split(',')
    .map((a) => a.trim())
    .filter(Boolean);
  const addAlias = (value) => {
    if (!value || aliasList.includes(value)) return;
    if (aliasList.length >= MAX_ALIASES)
      return toast(`Aliases: at most ${MAX_ALIASES}. Remove one to add another.`, 'err');
    setF((st) => ({ ...st, aliases: [...aliasList, value].join(', ') }));
  };
  const set = (k) => (e) =>
    setF((s) => ({ ...s, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  const price = toPaise(f.priceR || 0);
  const cost = toPaise(f.costR || 0);
  const marginPct = price > 0 ? Math.round(((price - cost) / price) * 1000) / 10 : 0;

  async function uploadImage(e) {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-picking the same file
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) return toast('Image must be under 5 MB', 'err');
    setUploading(true);
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('Could not read the file'));
        reader.readAsDataURL(file);
      });
      const dataBase64 = String(dataUrl).split(',')[1] || '';
      const { url } = await api.post('/admin/products/upload-image', {
        contentType: file.type,
        dataBase64,
      });
      setF((s) => ({ ...s, image: url }));
      toast('Image uploaded');
    } catch (err) {
      toast(err.message || 'Could not upload image', 'err');
    } finally {
      setUploading(false);
    }
  }

  async function save() {
    if (!f.name.trim() || !(price > 0)) return toast('Name and a price are required.', 'err');
    // The same limits the server applies, said here with the name of the box.
    if (aliasList.length > MAX_ALIASES)
      return toast(`Aliases: at most ${MAX_ALIASES} — there are ${aliasList.length}.`, 'err');
    const longAlias = aliasList.find((a) => a.length > MAX_ALIAS_CHARS);
    if (longAlias)
      return toast(
        `Aliases: “${longAlias.slice(0, 24)}…” is over ${MAX_ALIAS_CHARS} characters.`,
        'err',
      );
    if (!/^\d+(\.\d+)?$/.test(String(f.increment)))
      return toast('Increment must be a number like 0.25 or 1.', 'err');
    const cap = Number(f.dailyCap);
    if (!Number.isInteger(cap) || cap < 1 || cap > 100000)
      return toast('Daily cap must be a whole number from 1 to 1,00,000.', 'err');
    setSaving(true);
    const payload = {
      name: f.name.trim(),
      category: f.category,
      unit: f.unit,
      increment: String(f.increment),
      pricePaise: price,
      costPaise: cost,
      dailyCap: Number(f.dailyCap),
      bufferPct: Number(f.bufferPct),
      farm: f.farm.trim() || undefined,
      aliases: aliasList,
      // The picture is sent only when it was changed in this drawer. The list hands back a proxied
      // address for display; posting that back overwrote the stored one on every save.
      ...(isNew || f.image.trim() !== String(start.image || '').trim()
        ? { image: f.image.trim() || null }
        : {}),
      availability: f.availability,
      variableWeight: !!f.variableWeight,
    };
    try {
      if (isNew) await api.post('/admin/products', payload);
      else await api.patch(`/admin/products/${product.id}`, payload);
      toast(isNew ? 'Product added' : 'Product saved');
      onSaved();
    } catch (e) {
      toast(e.message || 'Could not save', 'err');
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!(await confirmAsk(`Remove ${product.name} from the catalog?`))) return;
    try {
      await api.del(`/admin/products/${product.id}`);
      toast('Product removed');
      onSaved();
    } catch (e) {
      toast(e.message || 'Could not remove', 'err');
    }
  }

  return (
    <Drawer
      title={isNew ? 'New product' : f.name}
      subtitle={isNew ? 'Add to the catalog' : product.categoryName}
      onClose={onClose}
      footer={
        <>
          {!isNew && (
            <button
              className="btn btn--ghost btn--sm"
              onClick={remove}
              style={{ color: 'var(--tomato)', marginRight: 'auto' }}
            >
              <IconTrash size={16} /> Remove
            </button>
          )}
          <button className="btn btn--ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn--primary"
            onClick={save}
            disabled={saving || !dirty}
            title={dirty ? undefined : 'Nothing was changed'}
          >
            {saving ? 'Saving…' : isNew ? 'Add product' : 'Save changes'}
          </button>
        </>
      }
    >
      <div className="field">
        <label className="field__label">
          Name <Needed />
        </label>
        <input
          className="field__input"
          value={f.name}
          onChange={(e) => setF((s) => ({ ...s, name: noLead(e.target.value) }))}
          placeholder="Tomato"
          maxLength={80}
        />
      </div>
      <div className="field__row">
        <div className="field">
          <label className="field__label">
            Category <Needed />
          </label>
          <select className="field__select" value={f.category} onChange={set('category')}>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="field__label">
            Unit <Needed />
          </label>
          <select className="field__select" value={f.unit} onChange={set('unit')}>
            {UNITS.map((u) => (
              <option key={u} value={u}>
                {unitWord(u)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="field__row">
        <div className="field">
          <label className="field__label">
            Price (₹) <Needed />
          </label>
          <input
            className="field__input"
            type="number"
            min="0"
            inputMode="decimal"
            value={f.priceR}
            onChange={(e) => setF((s) => ({ ...s, priceR: num(e.target.value, { max: 100000 }) }))}
            placeholder="36"
          />
        </div>
        <div className="field">
          <label className="field__label">Cost (₹)</label>
          <input
            className="field__input"
            type="number"
            min="0"
            inputMode="decimal"
            value={f.costR}
            onChange={(e) => setF((s) => ({ ...s, costR: num(e.target.value, { max: 100000 }) }))}
            placeholder="26"
          />
        </div>
      </div>
      <div className="field" style={{ marginTop: -6 }}>
        <div
          className="hstack"
          style={{
            justifyContent: 'space-between',
            padding: '8px 12px',
            borderRadius: 10,
            background: marginPct >= 20 ? 'var(--leaf-soft)' : 'var(--amber-soft)',
          }}
        >
          <span
            style={{
              fontSize: 12.5,
              fontWeight: 600,
              color: marginPct >= 20 ? 'var(--leaf-deep)' : '#9a6a00',
            }}
          >
            Margin
          </span>
          <span
            style={{ fontWeight: 700, color: marginPct >= 20 ? 'var(--leaf-deep)' : '#9a6a00' }}
          >
            {marginPct}% · {inr(price - cost)}
          </span>
        </div>
      </div>
      <div className="field__row">
        <div className="field">
          <label className="field__label">
            Increment <Needed />
          </label>
          <input
            className="field__input"
            inputMode="decimal"
            value={f.increment}
            onChange={(e) => setF((s) => ({ ...s, increment: num(e.target.value, { max: 1000 }) }))}
            placeholder="0.25"
          />
          <p className="field__hint">A number like 0.25 or 1.</p>
        </div>
        <div className="field">
          <label className="field__label">
            Daily cap <Needed />
          </label>
          <input
            className="field__input"
            type="number"
            min="1"
            inputMode="numeric"
            value={f.dailyCap}
            onChange={(e) =>
              setF((s) => ({ ...s, dailyCap: num(e.target.value, { max: 100000, integer: true }) }))
            }
          />
          <p className="field__hint">Whole number, 1 to 1,00,000.</p>
        </div>
      </div>
      <div className="field">
        <label className="field__label">Procurement buffer (%)</label>
        <input
          className="field__input"
          type="number"
          min="0"
          max="100"
          inputMode="numeric"
          value={f.bufferPct}
          onChange={(e) =>
            setF((s) => ({ ...s, bufferPct: num(e.target.value, { max: 100, integer: true }) }))
          }
          placeholder="10"
        />
        <p className="field__hint">
          Extra bought over what's ordered — spoilage / trim / short-weight headroom. Perishables
          higher.
        </p>
      </div>
      <div className="field">
        <label className="field__label">Farm / source</label>
        <input
          className="field__input"
          value={f.farm}
          onChange={(e) => setF((s) => ({ ...s, farm: noLead(e.target.value) }))}
          placeholder="Shamshabad belt"
          maxLength={60}
        />
      </div>
      <div className="field">
        <label className="field__label">Aliases (comma-separated)</label>
        <input
          className="field__input"
          value={f.aliases}
          onChange={set('aliases')}
          placeholder="tamata, tamatar, టమాటా"
          maxLength={200}
        />
        <p className="field__hint">
          Powers alias search in the app — add Telugu / Hindi names. Up to {MAX_ALIASES} aliases,{' '}
          {MAX_ALIAS_CHARS} characters each ({aliasList.length} of {MAX_ALIASES} used).
        </p>
        {suggesting && <p className="field__hint">Suggesting Hindi and Telugu names…</p>}
        {suggErr && <p className="field__hint">{suggErr}</p>}
        {sugg && (
          <div className="hstack" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            {['hi', 'te'].flatMap((k) =>
              (sugg[k] || []).map((name) => {
                const added = aliasList.includes(name);
                return (
                  <button
                    key={`${k}-${name}`}
                    type="button"
                    className="chip"
                    onClick={() => addAlias(name)}
                    disabled={added || aliasList.length >= MAX_ALIASES}
                    title={`Add ${k === 'hi' ? 'Hindi' : 'Telugu'} name to aliases`}
                  >
                    {k === 'hi' ? 'हिंदी' : 'తెలుగు'} · {name}
                    {added ? ' ✓' : ' +'}
                  </button>
                );
              }),
            )}
          </div>
        )}
      </div>
      <div className="field">
        <label className="field__label">Image</label>
        <div className="hstack" style={{ gap: 12, alignItems: 'flex-start' }}>
          {f.image && <Thumb name={f.name} image={f.image} tint={product?.tint} />}
          <div style={{ flex: 1 }}>
            <input
              className="field__input"
              value={f.image}
              onChange={set('image')}
              placeholder="https://…"
              maxLength={500}
            />
            <label
              className="btn btn--ghost btn--sm"
              style={{ marginTop: 8, cursor: uploading ? 'default' : 'pointer' }}
            >
              {uploading ? 'Uploading…' : 'Upload image'}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,image/avif"
                onChange={uploadImage}
                disabled={uploading}
                style={{ display: 'none' }}
              />
            </label>
            {f.image ? (
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                style={{ marginTop: 8, marginLeft: 8 }}
                disabled={uploading}
                aria-label="Remove image"
                onClick={() => setF((s) => ({ ...s, image: '' }))}
              >
                ✕ Remove image
              </button>
            ) : null}
          </div>
        </div>
        <p className="field__hint">
          Paste a URL or upload a file (PNG, JPEG, WebP, AVIF · max 5 MB).
        </p>
      </div>
      {/* The words on the app's product page live in their own editor: they are long, they have a
          preview, and they are checked against the food rules — none of which fits in this form. */}
      {!isNew && (
        <div className="field">
          <label className="field__label">Product page in the app</label>
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => onEditStory(product)}
          >
            <IconBook size={16} /> Edit story, storage &amp; recipe
          </button>
          <p className="field__hint">
            Opens the page editor. Unsaved changes in this form are discarded.
          </p>
        </div>
      )}
      <div className="field">
        <label className="field__label">Availability</label>
        <div className="seg">
          {Object.entries(AVAIL).map(([code, a]) => (
            <button
              key={code}
              type="button"
              className={`seg__btn ${a.cls}${f.availability === code ? ' is-active' : ''}`}
              onClick={() => setF((s) => ({ ...s, availability: code }))}
            >
              {a.label}
            </button>
          ))}
        </div>
        <p className="field__hint">
          <b>Available</b> — customers can order it. <b>Sold out</b> — shown in the app but can't be
          added to cart. <b>Hidden</b> — removed from the app catalog.
        </p>
      </div>
      <div className="hstack" style={{ gap: 20, marginTop: 4 }}>
        <label className="hstack" style={{ gap: 8, cursor: 'pointer' }}>
          <input type="checkbox" checked={f.variableWeight} onChange={set('variableWeight')} />{' '}
          <span style={{ fontSize: 13.5 }}>Variable weight</span>
        </label>
      </div>
    </Drawer>
  );
}
