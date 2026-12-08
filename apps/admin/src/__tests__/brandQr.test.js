/**
 * The promoter QR in its two looks (8 Dec 2026). A pretty code that does not scan is worse than
 * the plain one, so these tests read the drawing back into a grid and compare it with the real
 * code, for short, usual and long links.
 *
 * What is NOT covered here: a camera. When this was written both looks were also rendered to
 * pictures and read with two QR readers (one of them Apple's) for hundreds of random links at
 * several sizes; those readers are not dependencies of the project.
 */
import { describe, expect, it } from 'vitest';
import QRCode from 'qrcode';
import { QR_COLORS, QR_THEMES, alignmentCentres, brandQr, dotHash } from '../lib/brandQr.js';

const LINKS = [
  'https://fooducia.health/go?src=counter&p=AB1',
  'https://fooducia.health/go?src=counter&p=RAVI01&c=aquantis',
  'https://fooducia.health/go?src=counter&p=ABCDEFGH1234&c=my-home-avatar-tower-12-phase-2',
];
const M = 10;
const ORIGIN = 5 * M; // the clear margin: where module 0,0 starts
const ALLOWED = Object.values(QR_COLORS);

/** Every round data dot, as "row,col" -> { fill, r }. Eye centres (r 15) are not data dots. */
function dotsOf(svg) {
  const out = new Map();
  for (const g of svg.matchAll(/<g fill="(#[0-9A-Fa-f]{6})">(.*?)<\/g>/g))
    for (const m of g[2].matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"\/>/g)) {
      const c = (Number(m[1]) - ORIGIN - M / 2) / M;
      const r = (Number(m[2]) - ORIGIN - M / 2) / M;
      expect(Number.isInteger(r) && Number.isInteger(c)).toBe(true);
      out.set(`${r},${c}`, { fill: g[1], r: Number(m[3]) / M });
    }
  return out;
}

describe('the two looks', () => {
  it('are light and dark, and anything else draws the light one', () => {
    expect(QR_THEMES).toEqual(['light', 'dark']);
    const link = LINKS[1];
    expect(brandQr(link).theme).toBe('light');
    expect(brandQr(link, { theme: 'purple' }).svg).toBe(brandQr(link, { theme: 'light' }).svg);
    expect(brandQr(link, { theme: 'dark' }).svg).not.toBe(brandQr(link).svg);
  });

  it('use white, the Add button night and its lime, and no other colour', () => {
    expect(QR_COLORS).toEqual({ white: '#FFFFFF', lime: '#CDF56A', night: '#0B1510' });
    for (const theme of QR_THEMES)
      for (const link of LINKS) {
        const { svg } = brandQr(link, { theme, logo: '/mark.png' });
        const used = new Set(
          [...svg.matchAll(/(?:fill|stroke)="(#[0-9A-Fa-f]{3,8})"/g)].map((m) => m[1]),
        );
        expect(used.size).toBeGreaterThan(1);
        for (const colour of used) expect(ALLOWED).toContain(colour);
        expect(svg).not.toMatch(/gradient|url\(#|\bid="/i); // two copies share a page: nothing by id
      }
  });

  it('light is a white card with a dotted lime edge; dark is a night card without one', () => {
    const light = brandQr(LINKS[1], { theme: 'light' }).svg;
    const dark = brandQr(LINKS[1], { theme: 'dark' }).svg;
    expect(light).toMatch(/<rect width="\d+" height="\d+" rx="[\d.]+" fill="#FFFFFF"\/>/);
    expect(dark).toMatch(/<rect width="\d+" height="\d+" rx="[\d.]+" fill="#0B1510"\/>/);
    expect(light).toContain('stroke="#CDF56A"');
    expect(light).toContain('stroke-dasharray');
    expect(dark).not.toContain('stroke=');
  });

  it('draws the same code the same way every time', () => {
    for (const theme of QR_THEMES)
      expect(brandQr(LINKS[2], { theme, logo: '/m.png' }).svg).toBe(
        brandQr(LINKS[2], { theme, logo: '/m.png' }).svg,
      );
    expect(dotHash(3, 9)).toBe(dotHash(3, 9));
  });
});

describe.each(LINKS.flatMap((link) => QR_THEMES.map((theme) => [theme, link])))(
  'the %s card for %s',
  (theme, link) => {
    const qr = QRCode.create(link, { errorCorrectionLevel: 'Q' });
    const size = qr.modules.size;
    const inEye = (r, c) =>
      (r < 7 && c < 7) || (r < 7 && c >= size - 7) || (r >= size - 7 && c < 7);
    const aligns = alignmentCentres(qr.version);
    const inAlign = (r, c) =>
      aligns.some(([ar, ac]) => Math.abs(r - ar) <= 2 && Math.abs(c - ac) <= 2);

    it('is the real code at error level Q, with a clear margin of 5 modules', () => {
      const out = brandQr(link, { theme });
      expect(out.version).toBe(qr.version);
      expect(out.size).toBe(size);
      expect(out.side).toBe((size + 10) * M);
    });

    it('without a logo, puts a dot on every dark module and nowhere else', () => {
      const out = brandQr(link, { theme });
      const dots = dotsOf(out.svg);
      expect(out.hidden).toBe(0);
      for (let r = 0; r < size; r += 1)
        for (let c = 0; c < size; c += 1) {
          if (inEye(r, c) || inAlign(r, c)) continue; // drawn as solid shapes, checked below
          expect(dots.has(`${r},${c}`)).toBe(!!qr.modules.get(r, c));
        }
    });

    it('with a logo, leaves out only a small patch in the middle and adds no dot', () => {
      const whole = dotsOf(brandQr(link, { theme }).svg);
      const out = brandQr(link, { theme, logo: '/mark.png' });
      const dots = dotsOf(out.svg);
      const mid = size / 2;
      let gone = 0;
      for (const key of dots.keys()) expect(whole.has(key)).toBe(true);
      for (const key of whole.keys()) {
        if (dots.has(key)) continue;
        gone += 1;
        const [r, c] = key.split(',').map(Number);
        // the mark is 0.30 of the code tall and narrower than that: nothing far from the centre goes
        expect(Math.abs(r + 0.5 - mid)).toBeLessThan(size * 0.15 + 1.5);
        expect(Math.abs(c + 0.5 - mid)).toBeLessThan(size * 0.11 + 1.5);
      }
      expect(gone).toBeGreaterThan(0);
      // level Q mends about 25% damage; the mark must stay far inside that
      expect(out.hidden).toBeGreaterThan(0.03);
      expect(out.hidden).toBeLessThan(0.09);
    });

    it('colours and sizes every dot by the rules that keep it readable', () => {
      const dots = dotsOf(brandQr(link, { theme, logo: '/mark.png' }).svg);
      let lime = 0;
      for (const { fill, r } of dots.values()) {
        expect(r).toBeGreaterThanOrEqual(0.4); // smaller dots lost links at thumbnail size
        expect(r).toBeLessThanOrEqual(0.52);
        if (theme === 'light')
          expect(fill).toBe(QR_COLORS.night); // lime reads as "light": never a dot
        else {
          expect([QR_COLORS.white, QR_COLORS.lime]).toContain(fill);
          if (fill === QR_COLORS.lime) lime += 1;
        }
      }
      if (theme === 'dark') {
        expect(lime / dots.size).toBeGreaterThan(0.1);
        expect(lime / dots.size).toBeLessThan(0.3);
      }
    });

    it('draws three corner eyes at their exact size and every alignment square solid', () => {
      const { svg } = brandQr(link, { theme });
      const ring = theme === 'light' ? QR_COLORS.night : QR_COLORS.white;
      const centre = theme === 'light' ? QR_COLORS.night : QR_COLORS.lime;
      // ring 7 modules wide, gap 5, centre 3 (a circle of radius 1.5)
      expect(
        svg.match(new RegExp(`<path fill="${ring}" d="M[\\d.]+ [\\d.]+h${n(70 - 46)}a`, 'g'))
          .length,
      ).toBe(3);
      expect(
        svg.match(new RegExp(`<circle fill="${centre}" cx="[\\d.]+" cy="[\\d.]+" r="15"/>`, 'g'))
          .length,
      ).toBe(3);
      expect((svg.match(/fill-rule="evenodd"/g) || []).length).toBe(aligns.length);
    });

    it('agrees with the real code about where the alignment squares are', () => {
      for (const [r, c] of aligns) {
        expect(qr.modules.get(r, c)).toBeTruthy(); // centre dark
        expect(qr.modules.get(r - 1, c)).toBeFalsy(); // ring of light round it
        expect(qr.modules.get(r - 2, c)).toBeTruthy(); // dark edge
      }
    });
  },
);

/** 70 - 2*23 = 24: the straight run of a 7-module ring with 2.3-module corners. */
function n(v) {
  return String(Number(v.toFixed(2)));
}

describe('what is drawn into the picture', () => {
  it('escapes the logo address, the only outside text it carries', () => {
    const { svg } = brandQr(LINKS[0], { logo: '"><script>alert(1)</script>' });
    expect(svg).not.toContain('<script');
    expect(svg).toContain('&quot;&gt;&lt;script&gt;');
  });

  it('never puts the link itself, or any text, into the picture', () => {
    const { svg } = brandQr('https://fooducia.health/go?src=counter&p=<b>&c=x', { logo: '/m.png' });
    expect(svg).not.toContain('<b>');
    expect(svg).not.toContain('<text');
    expect(svg).not.toContain('fooducia.health');
  });
});
