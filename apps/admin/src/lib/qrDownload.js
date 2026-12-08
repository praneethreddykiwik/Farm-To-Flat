/**
 * Save the promoter QR as a picture file (8 Dec 2026).
 *
 * The code on screen is an SVG that points at the leaf mark by address. A file has to carry the
 * mark inside it, so for a download the mark is read once, turned into a data: address, and the
 * code is drawn again with it. That drawing is then painted on a canvas and saved as a PNG.
 * Everything happens in the browser: nothing is sent to a server.
 */

/** Pixels across the saved picture: sharp on a phone and good for a card up to about 10 cm. */
export const QR_PNG_SIDE = 1200;

const marks = new Map();
/** The mark as a data: address (read once per address, then kept). */
export function logoDataUri(url) {
  if (!marks.has(url)) {
    const job = fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`logo ${r.status}`);
        return r.blob();
      })
      .then(
        (blob) =>
          new Promise((resolve, reject) => {
            const fr = new FileReader();
            fr.onload = () => resolve(String(fr.result));
            fr.onerror = () => reject(new Error('logo unreadable'));
            fr.readAsDataURL(blob);
          }),
      );
    job.catch(() => marks.delete(url)); // a failed read is tried again next time
    marks.set(url, job);
  }
  return marks.get(url);
}

/**
 * Paint an SVG (with no outside addresses in it) into a square PNG.
 * @param {string} svg
 * @param {number} [side]
 * @returns {Promise<Blob>}
 */
export function svgToPng(svg, side = QR_PNG_SIDE) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = side;
        canvas.height = side;
        const g = canvas.getContext('2d');
        if (!g) throw new Error('no canvas');
        g.drawImage(img, 0, 0, side, side);
        canvas.toBlob(
          (blob) => (blob ? resolve(blob) : reject(new Error('no picture'))),
          'image/png',
        );
      } catch (e) {
        reject(e);
      }
    };
    img.onerror = () => reject(new Error('could not draw the code'));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
}

/** "fooducia-qr-RAVI01-light.png". Only letters, digits and dashes ever reach a file name. */
export function qrFileName(code, theme) {
  const clean = (s) =>
    String(s || '')
      .replace(/[^A-Za-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40);
  return `fooducia-qr-${clean(code) || 'promoter'}-${clean(theme) || 'light'}.png`;
}

/** Hand a file to the browser's own download. */
export function saveBlob(blob, name) {
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10e3);
}
