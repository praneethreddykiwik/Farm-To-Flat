/**
 * The community leaderboard's pure parts (WP-17): where each tower stands in the picture, and the
 * sentences the screen says. Kept out of the components so they can be tested without a phone.
 */
import { t } from './i18n';

/**
 * Isometric placement for `n` buildings. Grid positions (i, j) become screen points: one step
 * along i goes right-and-down, along j left-and-down (2:1 isometric). Drawn back to front.
 *
 * `row: true` puts them in one line (the community comparison). Up to 20 fit; one building sits
 * alone in the middle, which still reads as a tower.
 *
 * @param {number} n
 * @param {{ row?: boolean, w?: number, h?: number }} [opts]
 * @returns {{ items: { index: number, cx: number, gy: number, a: number, b: number, h: number }[], viewBox: string, width: number, height: number }}
 */
export function towerLayout(n, { row = false, w = 26, h = 70 } = {}) {
  const count = Math.max(0, Math.min(20, Math.floor(n || 0)));
  if (!count) return { items: [], viewBox: '0 0 100 60', width: 100, height: 60 };
  const cols = row ? count : Math.min(count, Math.max(1, Math.ceil(Math.sqrt(count * 1.4))));
  const step = w * 1.55; // gap between plots
  const a = w; // left face width
  const b = w * 0.8; // right face width
  const items = [];
  for (let k = 0; k < count; k += 1) {
    const i = k % cols;
    const j = Math.floor(k / cols);
    // A little height variation so a block of identical towers still looks like a skyline.
    const hh = h * (0.82 + 0.18 * (((k * 37) % 11) / 10));
    items.push({
      index: k,
      cx: (i - j) * step,
      gy: (i + j) * step * 0.5,
      a,
      b,
      h: hh,
    });
  }
  items.sort((p, q) => p.gy - q.gy || p.cx - q.cx);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const it of items) {
    minX = Math.min(minX, it.cx - it.a);
    maxX = Math.max(maxX, it.cx + it.b);
    minY = Math.min(minY, it.gy - it.h - (it.a + it.b) / 2);
    maxY = Math.max(maxY, it.gy);
  }
  const pad = 14;
  const labelRoom = 18;
  const x0 = minX - pad;
  const y0 = minY - pad - 10; // room for the leader's crown
  const width = maxX - minX + pad * 2;
  const height = maxY - minY + pad * 2 + labelRoom + 10;
  return {
    items,
    viewBox: `${x0.toFixed(1)} ${y0.toFixed(1)} ${width.toFixed(1)} ${height.toFixed(1)}`,
    width,
    height,
  };
}

/** "Tower A" → "A", "Block 12" → "12", "Lotus" → "Lotu…": short enough to sit under a tower. */
export function shortLabel(label, max = 4) {
  const s = String(label || '')
    .replace(/\b(tower|block|wing|phase|building|bldg|tw)\b\.?/gi, '')
    .trim();
  const out = s || String(label || '').trim();
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}

/** 0–1, never NaN. */
export const clamp01 = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
};

/** The index of the fullest tower (the leader gets a small crown), or -1 when all are empty. */
export function leaderIndex(fills) {
  let best = -1;
  let max = 0;
  (fills || []).forEach((f, i) => {
    const v = clamp01(f);
    if (v > max) {
      max = v;
      best = i;
    }
  });
  return best;
}

/** A row's name as others see it: the chosen name, or "A neighbour in Tower C". */
export function rowName(row, lang) {
  if (row?.isMe && !row.name) return t('lbYou', lang);
  if (row?.name) return row.name;
  return row?.block ? t('lbNeighbourIn', lang, { block: row.block }) : t('lbANeighbour', lang);
}

/** "9 orders" / "1 invited". */
export function scoreText(board, score, lang) {
  const n = Number(score) || 0;
  if (board === 'invites')
    return n === 1 ? t('lbInvitesOne', lang) : t('lbInvitesCount', lang, { n });
  return n === 1 ? t('lbOrdersOne', lang) : t('lbOrdersCount', lang, { n });
}

/** The one step that moves the household up (29c). Null when the server sent none. */
export function nextStepText(next, lang) {
  if (!next) return null;
  if (next.top) return t('lbTop', lang);
  const rank = Number(next.toRank) || 1;
  const n = Math.max(1, Number(next.more) || 1);
  if (next.action === 'INVITE')
    return n === 1
      ? t('lbNextInviteOne', lang, { rank })
      : t('lbNextInviteMany', lang, { n, rank });
  return n === 1 ? t('lbNextOrderOne', lang, { rank }) : t('lbNextOrderMany', lang, { n, rank });
}

/** "This month ends in 22 days". */
export function monthEndText(info, lang) {
  const n = Number(info?.daysLeft);
  if (!Number.isFinite(n) || n < 0) return null;
  if (n === 0) return t('lbMonthEndsToday', lang);
  if (n === 1) return t('lbMonthEndsOne', lang);
  return t('lbMonthEnds', lang, { n });
}

/** Whole percent of a 0–1 share. */
export const pct = (fill) => Math.round(clamp01(fill) * 100);
