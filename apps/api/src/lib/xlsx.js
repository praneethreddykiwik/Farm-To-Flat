/**
 * Real .xlsx workbooks for the operator exports.
 *
 * CSV was the wrong deliverable: Excel mangles a leading zero or a long number in a CSV, Telugu and
 * Hindi only survive with a BOM, and a CSV shared to WhatsApp arrives as a wall of text rather than
 * a file anyone can open. These are genuine spreadsheets — typed cells, a frozen and styled header
 * row, and column widths that fit the content.
 *
 * Money is stored as a NUMBER in rupees with a currency format, never a pre-formatted string, so
 * the person receiving it can sum a column without retyping it.
 */
import ExcelJS from 'exceljs';

const HEADER_FILL = 'FF1B3B2A'; // forest, matching the operator panel
const HEADER_FONT = 'FFF3F5EF';
// The purchase/delivery lists carry Hindi (Devanagari) and Telugu product names. The default
// spreadsheet font (Calibri) has NO glyphs for these scripts, so every viewer substitutes — and on
// several (Office-on-the-web, some Android previews) the substitution mis-shapes the conjuncts into
// the "broken/overlapping" text the testers saw. Nirmala UI is the standard Indic font (ships on
// Windows 8+, and Android/Google viewers fall back to their own Noto Indic when it is absent), so
// naming it makes the Hindi/Telugu render correctly for the operator and the field buyer.
const BODY_FONT = 'Nirmala UI';

/**
 * @param {{ name: string, columns: {header:string, key:string, width?:number, money?:boolean, qty?:boolean, date?:'date'|'datetime'}[], rows: any[], filter?: boolean }[]} sheets
 * @param {{ title?: string, subtitle?: string }} [meta]
 * @returns {Promise<Buffer>}
 */
export async function buildWorkbook(sheets, meta = {}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Fooducia';
  wb.created = new Date();
  if (meta.title) wb.title = meta.title;

  for (const sheet of sheets) {
    const ws = wb.addWorksheet(sheet.name.slice(0, 31));
    ws.columns = sheet.columns.map((c) => ({
      header: c.header,
      key: c.key,
      width: c.width || Math.max(12, c.header.length + 4),
    }));
    const dated = sheet.columns.filter((c) => c.date);
    for (const r of sheet.rows) {
      if (!dated.length) {
        ws.addRow(r);
        continue;
      }
      const row = { ...r };
      for (const c of dated) row[c.key] = asIstCell(r[c.key]);
      ws.addRow(row);
    }

    const head = ws.getRow(1);
    head.font = { name: BODY_FONT, bold: true, color: { argb: HEADER_FONT }, size: 11 };
    head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_FILL } };
    head.alignment = { vertical: 'middle' };
    head.height = 22;
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    // The range has to reach the LAST DATA ROW. It used to be row 1 → row 1, so Excel drew the
    // dropdown buttons — they come from the header row — over a filter with no rows in scope, and
    // picking a value filtered nothing. That is the "filters not working" report.
    //
    // `filter` is opt-in per sheet: a two-column meta sheet gets buttons that do nothing useful,
    // and a sheet with no data rows cannot have a valid range at all.
    if (sheet.filter !== false && sheet.rows.length > 0) {
      ws.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: 1 + sheet.rows.length, column: sheet.columns.length },
      };
    }

    sheet.columns.forEach((c, i) => {
      const col = ws.getColumn(i + 1);
      if (c.money) col.numFmt = '₹#,##0.00';
      if (c.qty) col.numFmt = '0.###';
      if (c.date) col.numFmt = c.date === 'datetime' ? DATETIME_FMT : DATE_FMT;
    });

    // Apply the Indic-capable font to every cell (merging, so the header keeps bold/colour). Without
    // this the data rows fall back to Calibri, which cannot draw Hindi/Telugu.
    ws.eachRow((row) => {
      row.eachCell((cell) => {
        cell.font = { ...(cell.font || {}), name: BODY_FONT };
      });
    });
  }
  return /** @type {Buffer} */ (/** @type {unknown} */ (await wb.xlsx.writeBuffer()));
}

// Dates as real Excel dates, always with the day (tracker 10 Dec 2026, #4: a timestamp sent as text,
// "2026-12-10T10:23:56.14Z", was cut by the column to its year and month, and it was UTC besides —
// 10:23 for an order placed at 3:53 pm). Excel has no time zones, so the cell holds the India wall
// clock time; the format spells the day out so it can never show as month and year only.
const DATE_FMT = 'ddd dd mmm yyyy';
const DATETIME_FMT = 'dd mmm yyyy, h:mm AM/PM';
const IST_MS = 5.5 * 3600 * 1000;

/**
 * An ISO instant or a YYYY-MM-DD day → a Date whose UTC fields are the India wall-clock time, which
 * is what exceljs writes into the cell. Anything else (empty, unparseable) is left as it was.
 * @param {unknown} v
 */
export function asIstCell(v) {
  if (v == null || v === '') return null;
  const str = String(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return new Date(`${str}T00:00:00Z`); // a calendar day
  const ms = Date.parse(str);
  return Number.isFinite(ms) ? new Date(ms + IST_MS) : v;
}

/** Send a workbook as a download. */
export function sendWorkbook(res, buf, filename) {
  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Content-Length', String(buf.length));
  res.send(buf);
}

/** Paise (string or number) → rupees as a real number, for a money-formatted cell. */
export const rupees = (paise) => Math.round(Number(paise || 0)) / 100;
