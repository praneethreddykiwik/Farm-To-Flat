/**
 * The Fooducia promoter QR, in the two looks the owner picked on 8 Dec 2026 from a sheet of twelve:
 *
 *   light  "Lime frame"  night dots on a white card, lime inside the corner eyes, a dotted lime
 *                        line round the edge
 *   dark   "Sparkle"     white dots of mixed sizes on a night card, about one in five of them lime,
 *                        lime centres in the corner eyes
 *
 * Three colours only: white, the night of the app's Add button and the lime of its plus mark. The
 * leaf mark sits in the middle with nothing round it: the dots that would touch it are left out.
 *
 * What keeps it scannable, in the order it matters:
 *   - error correction Q. The code survives about 25% damage and the mark hides about 6% of it.
 *     Q rather than H because H needs a bigger grid for the same link (45 modules against 37, with
 *     six small squares instead of one), which looks crowded and reads worse when small.
 *   - the three corner eyes keep their exact 7×7 proportions; only their corners are rounded
 *   - the small alignment squares stay solid rings. Drawn as loose dots they stopped a decoder
 *     reading the code at print size
 *   - a camera sees lime as "light". On the white card lime is therefore only ever put where the
 *     code is meant to be light (inside the eyes, the edge line), never on a dot
 *   - no dot is smaller than 0.40 of a module: smaller ones lost links at thumbnail size
 *   - a clear margin of 5 modules inside the card
 *
 * The dark card is a "reversed" code (light on dark). iPhones read it; some Android cameras and
 * older scanner apps do not try reversed codes at all. The light card is the safe one to print.
 *
 * Pure: text in, SVG text out. No DOM, so the same function draws the screen, the print copy and
 * the test that reads it back.
 */
import QRCode from 'qrcode';

export const QR_COLORS = { white: '#FFFFFF', lime: '#CDF56A', night: '#0B1510' };
export const QR_THEMES = ['light', 'dark'];

const { white: WHITE, lime: LIME, night: NIGHT } = QR_COLORS;
const n2 = (v) => Number(v.toFixed(2));
const M = 10; // one module, in SVG units
const QUIET = 5; // clear modules between the code and the card's edge
const LOGO_W = 376; // the mark's picture (assets/fooducia-mark.png)
const LOGO_H = 512;
const LOGO_SHARE = 0.3; // the mark's height, as a share of the code's
const LOGO_PAD = 0.9; // how far round a module we look for the mark before keeping its dot

/**
 * The outline of the mark: which cells of its picture are painted, on a 47×64 grid. Made once from
 * assets/fooducia-mark.png (a cell is painted when it is more than 16% opaque). If that picture is
 * ever redrawn, make this again, or dots will show through the new shape.
 */
const MARK = [
  '..............................................#',
  '.............................................##',
  '...........................................####',
  '.........................................#####.',
  '......................................########.',
  '...................................###########.',
  '..............................################.',
  '.....................########################..',
  '.................############################..',
  '..............###############################..',
  '............#################################..',
  '..........##################################...',
  '.........###################################...',
  '........###################################....',
  '.......####################################....',
  '......####################################.....',
  '.....#####################################.....',
  '....#####################################......',
  '....####################################.......',
  '...####################################........',
  '...###################################.........',
  '..###################################..........',
  '..##################################...........',
  '.#################################.............',
  '.##############################................',
  '.###########################.........#.........',
  '.#####################.............###.........',
  '.###############................######.........',
  '#############...............##########.........',
  '###########....######################..........',
  '##########..#########################..........',
  '########..###########################..........',
  '#######.############################...........',
  '######.#############################...........',
  '#####.#############################............',
  '####.##############################............',
  '###..#############################.............',
  '###.#############################..............',
  '##.#############################...............',
  '#..############################................',
  '#..###########################.................',
  '..##########################...................',
  '..#######################......................',
  '..##################...........................',
  '..##########...................................',
  '.#########......####...........................',
  '.#######.....#######...........................',
  '.#####.....#########...........................',
  '.####....###########...........................',
  '.###....############...........................',
  '.##....#############...........................',
  '.#....#############............................',
  '.#...##############............................',
  '....##############.............................',
  '....##############.............................',
  '...##############..............................',
  '...#############...............................',
  '..#############................................',
  '..############.................................',
  '..###########..................................',
  '..##########...................................',
  '..########.....................................',
  '..######.......................................',
  '..##...........................................',
];
const MARK_W = MARK[0].length;
const MARK_H = MARK.length;

const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch],
  );

/** A rounded square, as a path, so two of them can be cut from each other (even-odd). */
function roundRect(x, y, w, r) {
  return (
    `M${n2(x + r)} ${n2(y)}h${n2(w - 2 * r)}a${r} ${r} 0 0 1 ${r} ${r}v${n2(w - 2 * r)}` +
    `a${r} ${r} 0 0 1 -${r} ${r}h-${n2(w - 2 * r)}a${r} ${r} 0 0 1 -${r} -${r}v-${n2(w - 2 * r)}` +
    `a${r} ${r} 0 0 1 ${r} -${r}z`
  );
}

/**
 * Centres of the alignment squares for a QR version (the standard's own table, as a rule): the
 * small "eye in a ring" marks a reader uses to straighten a tilted photo. None in version 1.
 */
export function alignmentCentres(version) {
  if (version < 2) return [];
  const size = 17 + 4 * version;
  const count = Math.floor(version / 7) + 2;
  const step = size === 145 ? 26 : Math.ceil((size - 13) / (2 * count - 2)) * 2;
  const pos = [size - 7];
  for (let i = 1; i < count - 1; i += 1) pos[i] = pos[i - 1] - step;
  pos.push(6);
  pos.reverse();
  const out = [];
  for (let i = 0; i < pos.length; i += 1)
    for (let j = 0; j < pos.length; j += 1) {
      // the three corners already hold the big eyes
      if (
        (i === 0 && j === 0) ||
        (i === 0 && j === pos.length - 1) ||
        (i === pos.length - 1 && j === 0)
      )
        continue;
      out.push([pos[i], pos[j]]);
    }
  return out;
}

/** A steady pseudo-random number in 0..1 for a module, so a code is drawn the same way every time. */
export const dotHash = (r, c) => ((((r * 73856093) ^ (c * 19349663)) >>> 0) % 1000) / 1000;

/** The dotted lime line just inside the light card's edge. */
function edgeLine(side) {
  const a = 1.7 * M;
  const rc = n2(side * 0.085 - a);
  return (
    `<rect x="${a}" y="${a}" width="${side - 2 * a}" height="${side - 2 * a}" rx="${rc}" ` +
    `fill="none" stroke="${LIME}" stroke-width="${n2(0.62 * M)}" stroke-linecap="round" ` +
    `stroke-dasharray="0 ${n2(1.32 * M)}"/>`
  );
}

/** Each look: card colour, what a dot is, the corner eyes, the small squares, and any decoration. */
const LOOKS = {
  light: {
    bg: WHITE,
    dot: () => ({ fill: NIGHT, r: 0.46 }),
    eye: { ring: NIGHT, gap: LIME, dot: NIGHT },
    align: NIGHT,
    deco: edgeLine,
  },
  dark: {
    bg: NIGHT,
    dot: (h) => ({ fill: h > 0.8 ? LIME : WHITE, r: 0.4 + 0.12 * ((h * 7) % 1) }),
    eye: { ring: WHITE, gap: NIGHT, dot: LIME },
    align: WHITE,
    deco: null,
  },
};

/**
 * @param {string} text  what the QR opens
 * @param {{ theme?: string, logo?: string }} [opts]
 *   theme  'light' or 'dark'; anything else draws the light one
 *   logo   address (or data: URI) of the mark for the middle; none leaves the code whole
 * @returns {{ svg: string, theme: string, size: number, version: number, side: number, hidden: number }}
 *   side is the picture's width and height; hidden is the share of modules under the mark
 */
export function brandQr(text, opts = {}) {
  const theme = opts.theme === 'dark' ? 'dark' : 'light';
  const look = LOOKS[theme];
  const qr = QRCode.create(String(text), { errorCorrectionLevel: 'Q' });
  const size = qr.modules.size;
  const dark = (r, c) => !!qr.modules.get(r, c);
  const side = (size + 2 * QUIET) * M;
  const o = QUIET * M; // where module 0,0 starts
  const mid = size / 2;

  // The mark, in module units, centred on the code.
  const lh = size * LOGO_SHARE;
  const lw = (lh * LOGO_W) / LOGO_H;
  const lx0 = mid - lw / 2;
  const ly0 = mid - lh / 2;
  const onMark = (x, y) => {
    const u = (x - lx0) / lw;
    const v = (y - ly0) / lh;
    if (u < 0 || u >= 1 || v < 0 || v >= 1) return false;
    return MARK[Math.floor(v * MARK_H)][Math.floor(u * MARK_W)] === '#';
  };
  // A module is "under" the mark when any of 25 points on and just around it lands on the mark.
  const under = (r, c) => {
    if (!opts.logo) return false;
    for (let i = -2; i <= 2; i += 1)
      for (let j = -2; j <= 2; j += 1)
        if (onMark(c + 0.5 + (j * LOGO_PAD) / 2, r + 0.5 + (i * LOGO_PAD) / 2)) return true;
    return false;
  };

  const inEye = (r, c) => (r < 7 && c < 7) || (r < 7 && c >= size - 7) || (r >= size - 7 && c < 7);
  // An alignment square whose centre is under the mark is left out whole; the rest are drawn solid.
  const aligns = alignmentCentres(qr.version).filter(([r, c]) => !under(r, c));
  const inAlign = (r, c) =>
    aligns.some(([ar, ac]) => Math.abs(r - ar) <= 2 && Math.abs(c - ac) <= 2);

  // Dots are grouped by colour, each group a plain fill: the card is on the page twice (screen and
  // print copy), and anything found by id (a gradient, a pattern) would be shared by the two.
  let hidden = 0;
  const groups = new Map();
  for (let r = 0; r < size; r += 1)
    for (let c = 0; c < size; c += 1) {
      const covered = under(r, c);
      if (covered) hidden += 1;
      if (!dark(r, c) || inEye(r, c) || inAlign(r, c) || covered) continue;
      const d = look.dot(dotHash(r, c));
      const dot = `<circle cx="${o + c * M + M / 2}" cy="${o + r * M + M / 2}" r="${n2(d.r * M)}"/>`;
      groups.set(d.fill, (groups.get(d.fill) || '') + dot);
    }
  const dots = [...groups].map(([fill, body]) => `<g fill="${fill}">${body}</g>`).join('');

  const eye = (r, c) => {
    const x = o + c * M;
    const y = o + r * M;
    return (
      `<path fill="${look.eye.ring}" d="${roundRect(x, y, 7 * M, 2.3 * M)}"/>` +
      `<path fill="${look.eye.gap}" d="${roundRect(x + M, y + M, 5 * M, 1.55 * M)}"/>` +
      `<circle fill="${look.eye.dot}" cx="${x + 3.5 * M}" cy="${y + 3.5 * M}" r="${1.5 * M}"/>`
    );
  };
  const eyes = eye(0, 0) + eye(0, size - 7) + eye(size - 7, 0);
  const marks = aligns
    .map(([r, c]) => {
      const x = o + (c - 2) * M;
      const y = o + (r - 2) * M;
      return (
        `<path fill="${look.align}" fill-rule="evenodd" d="${roundRect(x, y, 5 * M, 1.5 * M)}${roundRect(x + M, y + M, 3 * M, 0.9 * M)}"/>` +
        `<circle fill="${look.align}" cx="${x + 2.5 * M}" cy="${y + 2.5 * M}" r="${0.5 * M}"/>`
      );
    })
    .join('');

  const logo = opts.logo
    ? `<image href="${esc(opts.logo)}" x="${n2(o + lx0 * M)}" y="${n2(o + ly0 * M)}" width="${n2(lw * M)}" height="${n2(lh * M)}"/>`
    : '';

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}" width="${side}" height="${side}">` +
    `<rect width="${side}" height="${side}" rx="${n2(side * 0.085)}" fill="${look.bg}"/>` +
    (look.deco ? look.deco(side) : '') +
    dots +
    eyes +
    marks +
    logo +
    `</svg>`;
  return { svg, theme, size, version: qr.version, side, hidden: hidden / (size * size) };
}
