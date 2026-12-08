/**
 * Reading an admin screen the way a member of staff does, and saying what on it is junk.
 *
 * Every rule here is one KIND of mistake from the 4 Dec 2026 issue tracker. They were all visible
 * on screen and none of them broke anything a test was looking at: the page loaded, the request
 * succeeded, the console was quiet — and the screen said "undefined".
 */
import type { Page } from '@playwright/test';

export type Screen = {
  /** What the browser lays out as visible text (joins "₹" to the number beside it). */
  text: string;
  /** The same text piece by piece, exactly as written — before CSS upper-cases a heading. */
  pieces: string[];
  /** What is sitting in the boxes: typed values and the grey hint text. */
  fields: string[];
  /** Tables without one of the panel's table classes: they render as bare, cramped text. */
  bareTables: string[];
};

export async function readScreen(page: Page): Promise<Screen> {
  return page.evaluate(() => {
    const shown = (el: Element | null) =>
      !!el &&
      (typeof (el as any).checkVisibility !== 'function' ||
        (el as any).checkVisibility({ checkVisibilityCSS: true }));
    const pieces: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(parent.tagName)) continue;
      const value = (node.nodeValue || '').trim();
      if (!value) continue;
      // A choice inside a closed dropdown is still something staff read when they open it.
      const holder = parent.tagName === 'OPTION' ? parent.closest('select') : parent;
      if (shown(holder)) pieces.push(value);
    }
    const fields: string[] = [];
    for (const el of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      'input, textarea',
    )) {
      if (!shown(el)) continue;
      if (/^(password|hidden|checkbox|radio|file|range|color)$/.test(el.type)) continue;
      if (el.value) fields.push(el.value);
      if (el.placeholder) fields.push(el.placeholder);
    }
    const bareTables = [...document.querySelectorAll('table')]
      .filter((t) => shown(t) && !t.classList.contains('data') && !t.classList.contains('pnl'))
      .map(
        (t) =>
          `<table class="${t.className}"> starting “${(t.textContent || '').trim().slice(0, 60)}”`,
      );
    return { text: document.body.innerText, pieces, fields, bareTables };
  });
}

type Rule = { what: string; find: RegExp };

/** Looked for in everything on screen. */
const ANYWHERE: Rule[] = [
  { what: 'the word “undefined”', find: /\bundefined\b/ },
  { what: '“NaN” (a sum that went wrong)', find: /\bNaN\b/ },
  { what: 'the word “null”', find: /\bnull\b/ },
  { what: 'a minus sign after the rupee sign (should read −₹1,850)', find: /₹\s?[-−–]\s?\d/ },
  { what: '“[object Object]”', find: /\[object Object\]/ },
  { what: '“Invalid Date”', find: /Invalid Date/i },
];

/**
 * Stored unit codes must reach the screen as words ("kg", "bunch", "pc"). Looked for only in the
 * text as written, so a column heading that CSS upper-cases is not mistaken for a leaked code.
 */
const unitRule = (codes: string[]): Rule => ({
  what: `a raw unit code (${codes.join(' / ')})`,
  find: new RegExp(`\\b(${codes.join('|')})\\b`),
});

function matches(rule: Rule, source: string, where: string): string[] {
  const out: string[] = [];
  const re = new RegExp(
    rule.find.source,
    rule.find.flags.includes('g') ? rule.find.flags : `${rule.find.flags}g`,
  );
  for (const m of source.matchAll(re)) {
    const at = m.index ?? 0;
    const around = source
      .slice(Math.max(0, at - 45), at + m[0].length + 45)
      .replace(/\s+/g, ' ')
      .trim();
    out.push(`${rule.what} ${where}: “…${around}…”`);
    if (out.length >= 3) break; // three examples of one mistake is enough to find it
  }
  return out;
}

/**
 * Everything wrong with what is on screen, in words. Empty when the screen is clean.
 * @param units the stored unit codes to look for (see unitCodes in routes.ts)
 */
export function junkOn(screen: Screen, units: string[]): string[] {
  const found: string[] = [];
  const written = screen.pieces.join('\n');
  const boxes = screen.fields.join('\n');
  for (const rule of ANYWHERE) {
    const inText = matches(rule, screen.text, 'on screen');
    // Only fall back to the piece-by-piece text when the laid-out text was clean, so one mistake
    // is not reported twice.
    found.push(...(inText.length ? inText : matches(rule, written, 'on screen')));
    found.push(...matches(rule, boxes, 'in a box'));
  }
  for (const rule of units.length ? [unitRule(units)] : []) {
    found.push(...matches(rule, written, 'on screen'));
    found.push(...matches(rule, boxes, 'in a box'));
  }
  for (const t of screen.bareTables) found.push(`an unstyled table: ${t}`);
  return found;
}
