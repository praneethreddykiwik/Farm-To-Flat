/**
 * Tiny data hooks over the api client. Deliberately small — the README earmarks RTK Query for the
 * platform build; this keeps the panel running today with predictable loading/error state and a
 * manual `reload()` after mutations. Swapping to RTK Query later touches only these hooks.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';

/**
 * Fetch a resource on mount and whenever `path` changes.
 * @param {string|null} path  null asks for nothing
 * @returns {{ data:any, loading:boolean, error:Error|null, reload:()=>void }}
 */
export function useResource(path) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(/** @type {Error|null} */ (null));
  const live = useRef(true);
  // Which request is the newest, and which path the data on screen belongs to. A `reload()` after a
  // small save keeps what is on screen until the fresh copy lands — it used to flip `loading` back
  // on, so every page that shows a skeleton while loading blanked itself after each save. An older,
  // slower answer can no longer overwrite a newer one either (typing in a search box).
  const seq = useRef(0);
  const shown = useRef(/** @type {string|null} */ (null));

  const load = useCallback(() => {
    const mine = ++seq.current;
    // No path: the page does not need this list (a view-only login, say), so ask for nothing.
    if (!path) {
      setLoading(false);
      return;
    }
    if (shown.current !== path) setLoading(true);
    api
      .get(path)
      .then((d) => {
        if (!live.current || mine !== seq.current) return;
        shown.current = path;
        setData(d);
        setError(null);
      })
      .catch((e) => live.current && mine === seq.current && setError(e))
      .finally(() => live.current && mine === seq.current && setLoading(false));
  }, [path]);

  useEffect(() => {
    live.current = true;
    load();
    return () => {
      live.current = false;
    };
  }, [load]);

  return { data, loading, error, reload: load };
}

/**
 * Client-side pagination over an already-loaded list. Long tables (products, pricing, orders) were a
 * single scroll; this slices them into pages and jumps back to page 1 whenever the filter/search
 * (`resetKey`) changes so a new filter never lands on an empty page.
 * @template T
 * @param {T[]} items
 * @param {number} pageSize
 * @param {string} resetKey  anything that, when it changes, should reset to page 1
 */
export function usePager(items, pageSize = 25, resetKey = '') {
  const [page, setPage] = useState(1);
  useEffect(() => {
    setPage(1);
  }, [resetKey]);
  const total = items.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(page, pageCount);
  const from = total === 0 ? 0 : (current - 1) * pageSize + 1;
  const to = Math.min(total, current * pageSize);
  const slice = items.slice((current - 1) * pageSize, current * pageSize);
  return { page: current, setPage, pageCount, slice, from, to, total };
}

/**
 * The one box on the page that asks (components/ui.jsx, ConfirmHost). `input` set = a typed answer.
 * @type {((q: {message: string, input?: object, done: (answer: any) => void}) => void)|null}
 */
let askHost = null;

/**
 * "Are you sure?" in the middle of the page, in the panel's own style, instead of the browser's box
 * at the top of the window (tracker 4 Dec 2026, #17). Same contract as window.confirm — it answers
 * true only when the operator presses Yes — but it is a promise, so EVERY call must be awaited:
 * an un-awaited call is always truthy and would skip the question.
 * @param {string} message
 * @returns {Promise<boolean>}
 */
export function confirmAsk(message) {
  // No host on the page (it always is, inside the panel): fall back to the browser's own box
  // rather than ever going ahead unasked.
  if (!askHost) return Promise.resolve(window.confirm(message));
  return new Promise((resolve) => askHost?.({ message: String(message), done: resolve }));
}
/**
 * The centred box with a place to type (a reason, a note) — instead of the browser's `prompt`,
 * which opens at the top of the window like `confirm` did (tracker 4 Dec 2026, row 17). Resolves
 * to the typed text, or to null on Cancel / Escape, exactly as `window.prompt` does, so a caller's
 * `if (answer === null) return;` keeps meaning "they backed out".
 * @param {string} message
 * @param {{ maxLength?: number, placeholder?: string, okLabel?: string }} [opts] maxLength is the
 *   server's own limit for the field, shown as a counter so nobody learns it from an error.
 * @returns {Promise<string|null>}
 */
export function promptAsk(message, opts = {}) {
  if (!askHost) return Promise.resolve(window.prompt(message, ''));
  return new Promise((resolve) =>
    askHost?.({ message: String(message), input: opts, done: resolve }),
  );
}
/** @returns {() => void} unregister */
export function onConfirmAsk(fn) {
  askHost = fn;
  return () => {
    if (askHost === fn) askHost = null;
  };
}

/** Toast bus — dead simple pub/sub so any screen can `toast(msg)`. */
const listeners = new Set();
export function toast(message, kind = 'ok') {
  listeners.forEach((l) => l({ id: Math.random().toString(36).slice(2), message, kind }));
}
/** @returns {() => void} unsubscribe */
export function onToast(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
