/**
 * Rapture7 row 39b — load story cards from the Product Story Sheet in one paste. "Check" asks the
 * server what would happen to every row (nothing is saved); "Load N cards" saves the ready ones.
 * Rows nobody approved are skipped; rows with a problem say what to fix in the sheet.
 */
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Drawer as UiDrawer } from '../components/ui.jsx';
import { api } from '../lib/api.js';
import { toast } from '../lib/useApi.js';

const Drawer = (props) => createPortal(<UiDrawer {...props} />, document.body);

const LABEL = {
  ready: ['Ready', 'var(--leaf, #2f7d32)'],
  saved: ['Loaded', 'var(--leaf, #2f7d32)'],
  unchanged: ['Already loaded', 'var(--ink-3)'],
  problem: ['Fix in the sheet', 'var(--tomato)'],
  skipped: ['Not approved', 'var(--ink-3)'],
};

export function StoryImportDrawer({ onClose }) {
  const [text, setText] = useState('');
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);

  async function run(apply) {
    setBusy(true);
    try {
      const r = await api.post('/admin/products/knowledge/import', { text, apply });
      setResult(r);
      if (apply)
        toast(
          r.counts.saved
            ? `${r.counts.saved} story ${r.counts.saved === 1 ? 'card' : 'cards'} loaded`
            : 'Nothing new to load',
        );
    } catch (e) {
      toast(e.message || 'Could not read the paste', 'error');
    } finally {
      setBusy(false);
    }
  }

  const ready = result && !result.applied ? result.counts.ready : 0;
  return (
    <Drawer
      title="Load story cards"
      subtitle="From the Product Story Sheet"
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn btn--ghost" onClick={onClose}>
            Close
          </button>
          <button
            className="btn btn--ghost"
            disabled={busy || !text.trim()}
            onClick={() => run(false)}
          >
            Check
          </button>
          <button
            data-write
            className="btn btn--primary"
            disabled={busy || !ready}
            onClick={() => run(true)}
          >
            {ready ? `Load ${ready} ${ready === 1 ? 'card' : 'cards'}` : 'Load'}
          </button>
        </>
      }
    >
      <p className="field__hint" style={{ marginTop: 0 }}>
        In the sheet’s “Stories” tab, select the header row and the rows below it, copy, and paste
        here. Only rows with “Approved by” filled in are loaded. Empty cells leave what is already
        saved alone. Nothing is saved until you press Load.
      </p>
      <textarea
        className="field__input"
        rows={8}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setResult(null);
        }}
        placeholder="#	Item (English)	Telugu name …	③ One line	④ Good for you 1 …"
        style={{ width: '100%', fontFamily: 'ui-monospace, monospace', fontSize: 12 }}
      />
      {result && (
        <div style={{ marginTop: 14 }}>
          <p style={{ fontSize: 14 }}>
            {result.applied ? 'Done: ' : 'If you load now: '}
            <b>{result.applied ? result.counts.saved : result.counts.ready}</b>{' '}
            {result.applied ? 'loaded' : 'ready'}, <b>{result.counts.problem}</b> to fix,{' '}
            <b>{result.counts.skipped}</b> not approved
            {result.counts.unchanged ? (
              <>
                , <b>{result.counts.unchanged}</b> already loaded
              </>
            ) : null}
            .
          </p>
          <table className="data data--tight">
            <thead>
              <tr>
                <th>Line</th>
                <th>Item</th>
                <th>Result</th>
                <th>What to fix</th>
              </tr>
            </thead>
            <tbody>
              {result.rows.map((r) => (
                <tr key={r.line}>
                  <td>{r.line}</td>
                  <td>
                    {r.item}
                    {r.productName && r.productName !== r.item ? (
                      <small style={{ color: 'var(--ink-3)' }}> → {r.productName}</small>
                    ) : null}
                  </td>
                  <td style={{ color: LABEL[r.status][1], fontWeight: 600, whiteSpace: 'nowrap' }}>
                    {LABEL[r.status][0]}
                  </td>
                  <td>{r.problems.join(' ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Drawer>
  );
}
