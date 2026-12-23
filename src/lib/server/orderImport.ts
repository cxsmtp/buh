import crypto from 'node:crypto';
import { uaeDate } from '@/lib/delivery';
import { checkImport, IMPORT_CHANNELS, IMPORT_COLUMNS, IMPORT_FIELDS, IMPORT_LIMITS, importDate, importFingerprint, rowsFromCells, type ImportCheck, type ImportField, type ImportIssue, type ImportOrder, type ImportRow } from '@/lib/orderImport';
import { HttpError } from './http';
import { kvGet, kvSet } from './kv';
import { createImportedOrders, listImportBatches, pastOrdersByKey, shopOrderLike, undoImportBatch, type PastOrderInput } from './orders';
import { readCsv, readXlsx, STYLE, writeXlsx, type WrittenSheet } from './sheet';

/**
 * Money → Past orders: the orders sold before the shop kept them, brought in from the owner's
 * sheet. The sheet to fill in (pastOrdersTemplate), reading an uploaded file into rows
 * (readImportFile), checking rows (reviewImport: what is ready, what must be fixed, what is
 * missing, what is already here) and saving the ready ones (commitImport). The rows always come
 * back from the browser to be checked again here: nothing it sends is trusted, and every amount
 * is worked out on the server in fils (src/lib/orderImport.ts).
 */

const keyOf = (o: Pick<ImportOrder, 'ref' | 'date' | 'phone' | 'lines' | 'deliveryFils' | 'discountFils'>) => `import-${crypto.createHash('sha256').update(importFingerprint(o)).digest('hex').slice(0, 40)}`;

/** The sheet the owner fills in: the Orders page (headings, one example row, drop-downs) and how to fill it. */
export function pastOrdersTemplate(): Buffer {
  const last = IMPORT_LIMITS.rows + 1;
  const orders: WrittenSheet = {
    name: 'Orders',
    freezeFirstRow: true,
    // Every column is text, so a phone keeps its 0 and a date stays as typed (day first).
    columns: IMPORT_COLUMNS.map((c) => ({ width: c.width, style: STYLE.text })),
    rows: [IMPORT_COLUMNS.map((c): [string, typeof STYLE.heading | typeof STYLE.needed] => [c.title, c.required ? STYLE.needed : STYLE.heading]), IMPORT_COLUMNS.map((c) => c.example)],
    choices: IMPORT_COLUMNS.flatMap((c, i) => (c.choices ? [{ column: i, values: c.choices, fromRow: 2, toRow: last }] : [])),
  };
  const how: WrittenSheet = {
    name: 'How to fill',
    columns: [
      { width: 24, style: STYLE.wrap },
      { width: 12, style: STYLE.wrap },
      { width: 78, style: STYLE.wrap },
      { width: 30, style: STYLE.wrap },
    ],
    rows: [
      [['Past orders: how to fill the “Orders” page', STYLE.title]],
      [''],
      [['One row is one item sold. An order with three different items is three rows.', STYLE.plain]],
      [['Rows of the same order: give them the same Order No. (the customer needs writing only on the first of them).', STYLE.plain]],
      [['Without order numbers, rows with the same date and the same phone are taken as one order.', STYLE.plain]],
      [['The dark blue headings are needed for every order. The grey ones are optional: fill what you have, leave the rest blank.', STYLE.plain]],
      [['Row 2 of the “Orders” page is an example: type over it or delete it.', STYLE.plain]],
      [['Do not rename or reorder the headings. Extra columns of your own are ignored.', STYLE.plain]],
      [['Nothing is saved when the file is uploaded: the shop first shows what it read, what is missing and what must be corrected.', STYLE.plain]],
      [''],
      [
        ['Column', STYLE.heading],
        ['Needed?', STYLE.heading],
        ['What to write', STYLE.heading],
        ['Example', STYLE.heading],
      ],
      ...IMPORT_COLUMNS.map((c) => [c.title, c.required ? 'Needed' : 'Optional', c.help + (c.field === 'channel' ? ` Suggestions: ${IMPORT_CHANNELS.join(', ')}.` : ''), c.example]),
    ],
  };
  return writeXlsx([orders, how]);
}

/** An uploaded sheet (.xlsx or .csv, as base64) read into rows. Nothing is saved. */
export function readImportFile(name: unknown, base64: unknown): { rows: ImportRow[]; unknown: string[]; found: ImportField[]; sheet: string } {
  if (typeof base64 !== 'string' || !base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw new HttpError(400, 'Choose the file to upload.');
  if (base64.length > Math.ceil(IMPORT_LIMITS.fileBytes / 3) * 4 + 4) throw new HttpError(413, 'This file is larger than 4 MB. Split it into smaller files (a few months each) and import them one after the other.');
  const buf = Buffer.from(base64, 'base64');
  const file = typeof name === 'string' ? name.slice(0, 120) : '';
  let cells: string[][];
  let date1904 = false;
  let sheet = '';
  const maxRows = IMPORT_LIMITS.rows + 20;
  if (buf[0] === 0x50 && buf[1] === 0x4b) {
    const read = readXlsx(buf, { maxRows });
    cells = read.cells;
    date1904 = read.date1904;
    sheet = read.sheet;
  } else if (buf[0] === 0xd0 && buf[1] === 0xcf) {
    throw new HttpError(400, 'This is an old Excel file (.xls). In Excel choose File → Save As → Excel Workbook (.xlsx), then upload that.');
  } else if (/\.(numbers|ods|pdf|docx?)$/i.test(file)) {
    throw new HttpError(400, 'Upload an Excel workbook (.xlsx) or a CSV file. From Numbers or Google Sheets: File → Export / Download → Excel (.xlsx).');
  } else {
    cells = readCsv(buf, { maxRows });
  }
  const { rows, unknown, found, problem } = rowsFromCells(cells);
  if (problem) throw new HttpError(400, problem);
  if (!rows.length) throw new HttpError(400, 'The sheet has its headings but no orders under them yet.');
  if (rows.length > IMPORT_LIMITS.rows) throw new HttpError(400, `This sheet has ${rows.length.toLocaleString('en-US')} rows: at most ${IMPORT_LIMITS.rows.toLocaleString('en-US')} at a time. Split it and import the parts one after the other.`);
  // A real Excel date is a day number in the file (45731): shown, and checked, as the date it is.
  for (const r of rows) {
    if (r.date && /^\d{4,6}(\.\d+)?$/.test(r.date)) {
      const d = importDate(r.date, date1904);
      if (d) r.date = d.date;
    }
  }
  return { rows, unknown, found, sheet };
}

/** The rows the browser sent back, as rows: known columns only, each a short line of text. */
export function parseImportRows(v: unknown): ImportRow[] {
  if (!Array.isArray(v) || !v.length) throw new HttpError(400, 'There are no rows to check.');
  if (v.length > IMPORT_LIMITS.rows) throw new HttpError(400, `At most ${IMPORT_LIMITS.rows.toLocaleString('en-US')} rows at a time.`);
  const seen = new Set<number>();
  return v.map((x, i) => {
    if (!x || typeof x !== 'object' || Array.isArray(x)) throw new HttpError(400, `Row ${i + 1} is not a row.`);
    const o = x as Record<string, unknown>;
    const row = o.row;
    if (typeof row !== 'number' || !Number.isInteger(row) || row < 1 || row > 1_000_000 || seen.has(row)) throw new HttpError(400, `Row ${i + 1}: its row number is not valid.`);
    seen.add(row);
    const out: ImportRow = { row };
    for (const [k, val] of Object.entries(o)) {
      if (k === 'row') continue;
      if (!(IMPORT_FIELDS as readonly string[]).includes(k)) throw new HttpError(400, `Unknown column: ${k.slice(0, 40)}.`);
      if (val === undefined || val === null || val === '') continue;
      if (typeof val !== 'string' || val.length > IMPORT_LIMITS.cell) throw new HttpError(400, `Row ${row}: ${k} is not a short text.`);
      out[k as ImportField] = val;
    }
    return out;
  });
}

export interface ReviewedOrder extends ImportOrder {
  key: string;
  /** Already imported (the same sheet before): its order number in the shop. */
  importedAs?: string;
}
export interface ImportReview {
  orders: ReviewedOrder[];
  issues: ImportIssue[];
  summary: ImportCheck['summary'] & { already: number; toImport: number; toImportFils: number };
}

/** The rows checked, and compared with what the shop already has. Nothing is saved. */
export function reviewImport(rows: ImportRow[], now = Date.now()): ImportReview {
  const check = checkImport(rows, { today: uaeDate(now) });
  const orders: ReviewedOrder[] = check.orders.map((o) => ({ ...o, key: o.ready ? keyOf(o) : '' }));
  const have = pastOrdersByKey(orders.filter((o) => o.ready).map((o) => o.key));
  const issues = [...check.issues];
  for (const o of orders) {
    if (!o.ready) continue;
    const prior = have.get(o.key);
    if (prior) {
      o.importedAs = prior;
      continue;
    }
    const like = shopOrderLike(o.phone, o.date, o.totalFils);
    if (like) {
      const w: ImportIssue = { row: o.row, field: 'date', level: 'warning', message: `The shop already has order ${like} for this phone, on this day, for the same total. If it is the same sale, leave this row out.` };
      o.issues = [...o.issues, w];
      issues.push(w);
    }
  }
  const fresh = orders.filter((o) => o.ready && !o.importedAs);
  return {
    orders,
    issues,
    summary: {
      ...check.summary,
      already: orders.filter((o) => o.importedAs).length,
      toImport: fresh.length,
      toImportFils: fresh.filter((o) => o.status !== 'cancelled').reduce((s, o) => s + o.totalFils, 0),
    },
  };
}

export interface ImportResult {
  batch: string;
  created: number;
  already: number;
  /** Orders left out because they still have something to fix. */
  left: number;
  totalFils: number;
  first?: string;
  last?: string;
}

/**
 * The ready orders of these rows saved (checked again first); orders with something still to fix
 * are left out and can be imported later from the corrected sheet. `key` is one per press of
 * Import: pressed twice, or sent again after a lost reply, it gives the first answer.
 */
export function commitImport(rows: ImportRow[], actor: string, key: string): ImportResult {
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(key)) throw new HttpError(400, 'key is required (one per import).');
  const done = kvGet<ImportResult>(`order-import:${key}`);
  if (done) return done.data;
  const review = reviewImport(rows);
  const fresh = review.orders.filter((o) => o.ready && !o.importedAs);
  if (!fresh.length) throw new HttpError(409, review.summary.already ? 'Every order in this sheet that is ready has already been imported.' : 'No order in this sheet is ready to import yet: fix the rows listed first.', {}, { code: 'import_nothing' });
  const batch = `imp-${uaeDate(Date.now()).replace(/-/g, '')}-${crypto.randomBytes(5).toString('hex')}`;
  const list: PastOrderInput[] = fresh.map((o) => ({
    key: o.key,
    row: o.row,
    ref: o.ref,
    date: o.date,
    name: o.name,
    phone: o.phone,
    email: o.email,
    emirate: o.emirate,
    area: o.area,
    address: o.address,
    lines: o.lines.map((l) => ({ title: l.title, size: l.size, colour: l.colour, quantity: l.quantity, unitFils: l.unitFils })),
    deliveryFils: o.deliveryFils,
    discountFils: o.discountFils,
    paidWith: o.paidWith || 'unpaid',
    reference: o.reference,
    channel: o.channel,
    status: o.status,
    notes: o.notes,
  }));
  const r = createImportedOrders(list, actor, batch);
  const result: ImportResult = {
    batch,
    created: r.created.length,
    already: review.summary.already + r.already.length,
    left: review.summary.problems,
    totalFils: r.totalFils,
    ...(r.created.length ? { first: r.created[0], last: r.created[r.created.length - 1] } : {}),
  };
  kvSet(`order-import:${key}`, result);
  return result;
}

export { listImportBatches, undoImportBatch };
