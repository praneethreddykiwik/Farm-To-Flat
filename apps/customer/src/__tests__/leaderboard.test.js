/**
 * Community leaderboard, the app's side (WP-17): the town picture's layout for 0–20+ towers, the
 * sentences in all three languages (no "{placeholder}", "undefined" or "NaN" ever reaches the
 * screen), the display-name rule agreeing with the server's, and the mock routes the screen uses.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import {
  clamp01,
  leaderIndex,
  monthEndText,
  nextStepText,
  pct,
  rowName,
  scoreText,
  shortLabel,
  towerLayout,
} from '../lib/leaderboard';
import { checkDisplayName } from '../lib/validators';
import { t } from '../lib/i18n';
import { handle } from '../api/mock/server';
import { mockLeaderboard } from '../api/mock/leaderboard';
import { displayNameProblem } from '../../../api/src/lib/validators.js';

const LANGS = ['en', 'hi', 'te'];
const clean = (s) => {
  expect(typeof s).toBe('string');
  expect(s).not.toMatch(/\{\w+\}|undefined|null|NaN/);
  return s;
};

describe('the town picture', () => {
  it('places every tower inside the picture, for one tower up to twenty', () => {
    for (const n of [1, 2, 3, 8, 13, 20]) {
      const l = towerLayout(n);
      expect(l.items).toHaveLength(n);
      const [x0, y0, w, h] = l.viewBox.split(' ').map(Number);
      for (const it of l.items) {
        expect(it.cx - it.a).toBeGreaterThanOrEqual(x0);
        expect(it.cx + it.b).toBeLessThanOrEqual(x0 + w);
        expect(it.gy - it.h - (it.a + it.b) / 2).toBeGreaterThanOrEqual(y0);
        expect(it.gy).toBeLessThanOrEqual(y0 + h);
      }
      // Drawn back to front, so nearer towers cover the ones behind.
      const ys = l.items.map((i) => i.gy);
      expect([...ys].sort((a, b) => a - b)).toEqual(ys);
    }
  });

  it('caps at twenty and copes with none', () => {
    expect(towerLayout(35).items).toHaveLength(20);
    expect(towerLayout(0).items).toHaveLength(0);
    expect(towerLayout(undefined).items).toHaveLength(0);
  });

  it('a row layout keeps every tower on one line', () => {
    const l = towerLayout(5, { row: true });
    expect(new Set(l.items.map((i) => i.cx - i.gy * 2)).size).toBe(1);
  });

  it('crowns the fullest tower, and nobody when all are empty', () => {
    expect(leaderIndex([0.2, 0.9, 0.5])).toBe(1);
    expect(leaderIndex([0, 0])).toBe(-1);
    expect(leaderIndex([NaN, 'x', 2])).toBe(2);
    expect(clamp01(2)).toBe(1);
    expect(clamp01(undefined)).toBe(0);
    expect(pct(0.456)).toBe(46);
  });

  it('short labels fit under a tower', () => {
    expect(shortLabel('Tower A')).toBe('A');
    expect(shortLabel('Block 12')).toBe('12');
    expect(shortLabel('Aparna Cyberzon')).toBe('Apa…');
    expect(shortLabel('')).toBe('');
  });
});

describe('what the screen says', () => {
  it('names a row by the chosen name, else the tower, else "a neighbour"', () => {
    for (const lang of LANGS) {
      clean(rowName({ name: 'Sunny side' }, lang));
      expect(clean(rowName({ name: null, block: 'Tower C' }, lang))).toContain('Tower C');
      clean(rowName({ name: null, block: null }, lang));
      expect(rowName({ isMe: true, name: null }, lang)).toBe(t('lbYou', lang));
    }
  });

  it('says the next step for every kind of answer, in every language', () => {
    const cases = [
      { action: 'ORDER', more: 1, toRank: 5 },
      { action: 'ORDER', more: 3, toRank: 2 },
      { action: 'INVITE', more: 1, toRank: 4 },
      { action: 'INVITE', more: 2, toRank: 1 },
      { action: 'ORDER', more: 0, toRank: 1, top: true },
      { action: 'ORDER' }, // a malformed answer still reads as a sentence
    ];
    for (const lang of LANGS) {
      for (const c of cases) clean(nextStepText(c, lang));
      expect(nextStepText(null, lang)).toBe(null);
      clean(scoreText('orders', 1, lang));
      clean(scoreText('invites', 7, lang));
      clean(scoreText('orders', undefined, lang));
      for (const n of [0, 1, 22]) clean(monthEndText({ daysLeft: n }, lang));
      expect(monthEndText(null, lang)).toBe(null);
    }
  });

  it('every leaderboard string exists in Hindi and Telugu with the same placeholders', () => {
    const keys = [
      'lbLockedProgress',
      'lbLockedRemaining',
      'lbLockedBody',
      'lbTowerDetail',
      'lbCompareDetail',
      'lbHomeCardLocked',
      'lbHomeCardRank',
      'lbShownAs',
      'lbYourRank',
      'lbNeighbourIn',
    ];
    for (const k of keys) {
      const ph = (s) => (s.match(/\{\w+\}/g) || []).sort();
      const en = t(k, 'en');
      expect(en).not.toBe(k);
      for (const lang of ['hi', 'te']) {
        expect([k, lang, t(k, lang) !== en]).toEqual([k, lang, true]);
        expect([k, lang, ph(t(k, lang))]).toEqual([k, lang, ph(en)]);
      }
    }
  });
});

describe('display names: the app and the server agree', () => {
  const samples = [
    'Asha, Tower C',
    'రమ్య',
    'प्रिया',
    "D'Souza & Co",
    'A',
    'x'.repeat(25),
    'Ring 9876543210',
    'asha@example.com',
    'www.asha.in',
    'chutiya',
    'Fooducia fan',
    'Hi :)',
    '  spaced   out  ',
  ];
  it('refuses and accepts exactly the same names', () => {
    for (const s of samples)
      expect([s, checkDisplayName(s) === null]).toEqual([s, displayNameProblem(s) === null]);
  });
  it('every refusal has words in all three languages', () => {
    for (const s of samples) {
      const key = checkDisplayName(s);
      if (!key) continue;
      for (const lang of LANGS) expect(t(key, lang)).not.toBe(key);
    }
  });
});

describe('mock routes', () => {
  const H = { Authorization: 'Bearer test' };
  beforeAll(async () => {
    await handle('POST', '/auth/otp/request', { mobile: '9848000077' });
    await handle('POST', '/auth/otp/verify', { mobile: '9848000077', otp: '123456' });
    await handle(
      'POST',
      '/addresses',
      { communityId: 'com_cyberzon', block: 'Tower B', flat: '1204', recipientName: 'Vivek' },
      H,
    );
  });

  it('serves an open board with both boards and both periods, and a locked one on request', async () => {
    const r = await handle('GET', '/leaderboard', undefined, H);
    expect(r.status).toBe(200);
    expect(r.body.status.unlocked).toBe(true);
    for (const b of ['orders', 'invites'])
      for (const p of ['month', 'all']) expect(Array.isArray(r.body.boards[b][p].rows)).toBe(true);
    expect(r.body.towers.length).toBeGreaterThan(1);
    mockLeaderboard.locked = true;
    const l = await handle('GET', '/leaderboard', undefined, H);
    expect(l.body.status).toMatchObject({ unlocked: false, households: 18, remaining: 12 });
    expect(l.body.boards).toBe(null);
    mockLeaderboard.locked = false;
  });

  it('joins with a name, refuses a bad one, and hides', async () => {
    const bad = await handle(
      'PUT',
      '/leaderboard/me',
      { shown: true, displayName: '98765 43210' },
      H,
    );
    expect(bad.status).toBe(422);
    const ok = await handle('PUT', '/leaderboard/me', { shown: true, displayName: 'Vivek B' }, H);
    expect(ok.body.profile).toMatchObject({ joined: true, displayName: 'Vivek B' });
    const hide = await handle('PUT', '/leaderboard/me', { shown: false }, H);
    expect(hide.body.profile).toMatchObject({ joined: false, displayName: 'Vivek B' });
  });

  it('compares communities with aggregates only', async () => {
    const r = await handle('GET', '/leaderboard/compare', undefined, H);
    expect(r.body.communities.length).toBeGreaterThan(1);
    expect(r.body.communities.filter((c) => c.isMine)).toHaveLength(1);
  });
});
