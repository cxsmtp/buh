/**
 * Past orders from a sheet (Money → Past orders): the columns of the sheet, and the check every row
 * goes through before anything is saved. No server imports: the hub shows the same column names, and
 * the server runs the check again on what it is sent (src/lib/server/orderImport.ts).
 *
 * One row is one item sold. Rows with the same Order No. are one order; rows without one are one
 * order when their date and phone are the same. Every amount is worked out here in fils.
 * Nothing is guessed: a value that cannot be read is a problem to fix, an optional value left
 * blank is reported as missing, and the only defaults are the two the sheet states (a blank
 * quantity is 1, a blank status is Delivered).
 */

export const IMPORT_FIELDS = ['ref', 'date', 'name', 'phone', 'email', 'emirate', 'area', 'address', 'item', 'size', 'colour', 'quantity', 'unitPrice', 'delivery', 'discount', 'paidWith', 'reference', 'channel', 'status', 'notes'] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];

/** A row as read from the sheet: its row number there, and the text of each cell. */
export type ImportRow = { row: number } & Partial<Record<ImportField, string>>;

export const IMPORT_LIMITS = { rows: 5000, cell: 300, fileBytes: 4 * 1024 * 1024, linesPerOrder: 50, quantity: 100_000, unitAed: 1_000_000, totalAed: 5_000_000 };

export const IMPORT_EMIRATES = ['Dubai', 'Abu Dhabi', 'Sharjah', 'Ajman', 'Ras Al Khaimah', 'Fujairah', 'Umm Al Quwain'] as const;
export type ImportPaid = 'cash' | 'bank_transfer' | 'card' | 'cheque' | 'unpaid';
export const IMPORT_PAID: Array<[ImportPaid, string]> = [
  ['cash', 'Cash'],
  ['bank_transfer', 'Bank transfer'],
  ['card', 'Card'],
  ['cheque', 'Cheque'],
  ['unpaid', 'Not paid yet'],
];
export type ImportStatus = 'delivered' | 'to_deliver' | 'cancelled';
export const IMPORT_STATUS: Array<[ImportStatus, string]> = [
  ['delivered', 'Delivered'],
  ['to_deliver', 'To deliver'],
  ['cancelled', 'Cancelled'],
];
export const IMPORT_CHANNELS = ['WhatsApp', 'Instagram', 'Facebook', 'TikTok', 'Exhibition', 'Shop visit', 'Friend or referral', 'Other'];

export interface ImportColumn {
  field: ImportField;
  /** The heading in the sheet. */
  title: string;
  required: boolean;
  /** What to write there (the sheet's "How to fill" page, and the hub). */
  help: string;
  example: string;
  /** Other headings read as this column (lower case, letters and digits only). */
  aliases: string[];
  width: number;
  /** A drop-down in the sheet. */
  choices?: readonly string[];
}

export const IMPORT_COLUMNS: ImportColumn[] = [
  { field: 'ref', title: 'Order No.', required: false, width: 12, example: '1001', help: 'Your own number for the order, if you have one. Several items in one order: repeat the same number on each row.', aliases: ['orderno', 'ordernumber', 'order', 'orderid', 'orderref', 'ref', 'invoiceno', 'invoicenumber', 'invoice', 'no', 'sno', 'srno'] },
  { field: 'date', title: 'Order date', required: true, width: 13, example: '14/03/2026', help: 'The day of the sale, day first: 14/03/2026.', aliases: ['orderdate', 'date', 'saledate', 'dateofsale', 'dateoforder', 'solddate'] },
  { field: 'name', title: 'Customer name', required: true, width: 24, example: 'Fatima Al Mansoori', help: 'The customer’s name.', aliases: ['customername', 'customer', 'name', 'fullname', 'clientname', 'client', 'buyer'] },
  { field: 'phone', title: 'Phone', required: true, width: 17, example: '050 123 4567', help: 'The customer’s mobile, e.g. 050 123 4567. A number outside the UAE: with its country code, +966…', aliases: ['phone', 'mobile', 'phonenumber', 'mobilenumber', 'phoneno', 'mobileno', 'contact', 'contactnumber', 'contactno', 'whatsapp', 'whatsappnumber', 'tel', 'telephone'] },
  { field: 'email', title: 'Email', required: false, width: 26, example: 'fatima@example.com', help: 'If you have it (used to email an invoice).', aliases: ['email', 'emailaddress', 'mail'] },
  { field: 'emirate', title: 'Emirate', required: true, width: 16, example: 'Dubai', help: 'One of the seven emirates.', aliases: ['emirate', 'city', 'emiratecity', 'state'], choices: IMPORT_EMIRATES },
  { field: 'area', title: 'Area', required: false, width: 18, example: 'Al Barsha', help: 'The area or community.', aliases: ['area', 'community', 'district', 'neighbourhood', 'neighborhood', 'location'] },
  { field: 'address', title: 'Address', required: false, width: 30, example: 'Villa 12, Street 4', help: 'Street, building or villa, flat number.', aliases: ['address', 'deliveryaddress', 'fulladdress', 'streetaddress', 'street'] },
  { field: 'item', title: 'Item', required: true, width: 32, example: 'Jaipur block-print bedsheet set', help: 'What was sold, one item per row.', aliases: ['item', 'product', 'description', 'itemname', 'productname', 'itemdescription', 'productdescription', 'items', 'design'] },
  { field: 'size', title: 'Size', required: false, width: 11, example: 'King', help: 'Single, Queen, King… if it has one.', aliases: ['size', 'bedsize', 'variant'] },
  { field: 'colour', title: 'Colour', required: false, width: 12, example: 'Blue', help: 'If it matters.', aliases: ['colour', 'color'] },
  { field: 'quantity', title: 'Quantity', required: false, width: 10, example: '2', help: 'How many of this item. Left blank, it is 1.', aliases: ['quantity', 'qty', 'pieces', 'pcs', 'units', 'nos'] },
  { field: 'unitPrice', title: 'Price each (AED)', required: true, width: 15, example: '250', help: 'The price of one, in AED, as the customer paid it. A free gift: 0.', aliases: ['priceeachaed', 'priceeach', 'unitprice', 'unitpriceaed', 'price', 'priceaed', 'rate', 'rateaed', 'sellingprice', 'amount', 'amountaed'] },
  { field: 'delivery', title: 'Delivery charge (AED)', required: false, width: 18, example: '20', help: 'What the customer paid for delivery, once per order (on its first row). Blank: none.', aliases: ['deliverychargeaed', 'deliverycharge', 'delivery', 'deliveryfee', 'deliveryaed', 'shipping', 'shippingfee', 'shippingcharge', 'courier', 'couriercharge'] },
  { field: 'discount', title: 'Discount (AED)', required: false, width: 14, example: '0', help: 'A discount on the whole order, once per order. Blank: none.', aliases: ['discountaed', 'discount', 'lessdiscount'] },
  { field: 'paidWith', title: 'Paid with', required: true, width: 15, example: 'Cash', help: 'Cash, Bank transfer, Card, Cheque, or Not paid yet.', aliases: ['paidwith', 'payment', 'paymentmethod', 'paymentmode', 'paymenttype', 'paidby', 'modeofpayment', 'method'], choices: IMPORT_PAID.map(([, l]) => l) },
  { field: 'reference', title: 'Payment reference', required: false, width: 18, example: '', help: 'A transfer or cheque number, if you kept one.', aliases: ['paymentreference', 'reference', 'paymentref', 'transferreference', 'transactionid', 'transactionno', 'chequeno'] },
  { field: 'channel', title: 'Sold through', required: false, width: 16, example: 'WhatsApp', help: 'Where the order came from: WhatsApp, Instagram, an exhibition…', aliases: ['soldthrough', 'channel', 'source', 'soldvia', 'via', 'platform', 'ordersource', 'orderfrom'], choices: IMPORT_CHANNELS },
  { field: 'status', title: 'Status', required: false, width: 13, example: 'Delivered', help: 'Delivered, To deliver, or Cancelled. Left blank, it is Delivered.', aliases: ['status', 'orderstatus', 'deliverystatus', 'delivered'], choices: IMPORT_STATUS.map(([, l]) => l) },
  { field: 'notes', title: 'Notes', required: false, width: 30, example: '', help: 'Anything worth keeping with the order.', aliases: ['notes', 'note', 'remarks', 'remark', 'comments', 'comment'] },
];

const COLUMN_OF = Object.fromEntries(IMPORT_COLUMNS.map((c) => [c.field, c])) as Record<ImportField, ImportColumn>;
export const importTitle = (f: ImportField): string => COLUMN_OF[f].title;

const squash = (s: string) =>
  s
    .toLowerCase()
    .replace(/\(.*?\)/g, '')
    .replace(/[^a-z0-9]/g, '');

/** Which column a heading is ("Mobile No." → phone), or null. */
export function fieldOfHeading(heading: string): ImportField | null {
  const full = heading.toLowerCase().replace(/[^a-z0-9]/g, '');
  const bare = squash(heading);
  if (!bare && !full) return null;
  for (const c of IMPORT_COLUMNS) {
    const own = c.title.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (own === full || squash(c.title) === bare || c.aliases.includes(bare) || c.aliases.includes(full)) return c.field;
  }
  return null;
}

/**
 * The sheet's cells as rows: the first row with at least three known headings is the heading row
 * (a title or a blank line above it is skipped), the rows under it are the orders. Empty rows and
 * the template's own example row are left out. `unknown` lists the headings that were not read.
 */
export function rowsFromCells(cells: string[][]): { rows: ImportRow[]; unknown: string[]; found: ImportField[]; problem?: string } {
  let headAt = -1;
  let map: Array<ImportField | null> = [];
  for (let i = 0; i < Math.min(cells.length, 20); i++) {
    const m = (cells[i] ?? []).map((h) => fieldOfHeading(String(h ?? '')));
    if (m.filter(Boolean).length >= 3) {
      headAt = i;
      map = m;
      break;
    }
  }
  if (headAt < 0) return { rows: [], unknown: [], found: [], problem: 'The headings were not found. Use the sheet from “Download the sheet”: its first row names the columns (Order date, Customer name, Phone, Item…).' };
  const seen = new Set<ImportField>();
  const unknown: string[] = [];
  map = map.map((f, i) => {
    const title = String(cells[headAt][i] ?? '').trim();
    if (!f) {
      if (title) unknown.push(title.slice(0, 40));
      return null;
    }
    if (seen.has(f)) {
      unknown.push(`${title.slice(0, 40)} (a second “${importTitle(f)}” column)`);
      return null;
    }
    seen.add(f);
    return f;
  });
  const rows: ImportRow[] = [];
  for (let i = headAt + 1; i < cells.length; i++) {
    const r: ImportRow = { row: i + 1 };
    let any = false;
    (cells[i] ?? []).forEach((v, j) => {
      const f = map[j];
      const t = clean(String(v ?? ''));
      if (f && t) {
        r[f] = t.slice(0, IMPORT_LIMITS.cell);
        any = true;
      }
    });
    if (any && !isExampleRow(r)) rows.push(r);
  }
  return { rows, unknown, found: [...seen] };
}

/** The example row of the template (left in by mistake): never an order. */
function isExampleRow(r: ImportRow): boolean {
  return r.name === COLUMN_OF.name.example && r.item === COLUMN_OF.item.example && (r.email ?? '') === COLUMN_OF.email.example;
}

/** One line of text: no control characters, spaces collapsed, trimmed. */
function clean(s: string): string {
  return s
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface ImportIssue {
  row: number;
  field: ImportField;
  /** error: the order is not imported until it is fixed. warning: worth a look, imported as it is. */
  level: 'error' | 'warning';
  message: string;
}

export interface ImportLine {
  row: number;
  title: string;
  size: string;
  colour: string;
  quantity: number;
  unitFils: number;
  totalFils: number;
}

export interface ImportOrder {
  /** Its place in the sheet: the first row's number. */
  row: number;
  rows: number[];
  ref: string;
  /** YYYY-MM-DD, the UAE day of the sale ('' while it cannot be read). */
  date: string;
  name: string;
  /** +9715… ('' while it cannot be read). */
  phone: string;
  email: string;
  emirate: string;
  area: string;
  address: string;
  lines: ImportLine[];
  subtotalFils: number;
  deliveryFils: number;
  discountFils: number;
  totalFils: number;
  paidWith: ImportPaid | '';
  reference: string;
  channel: string;
  status: ImportStatus;
  notes: string;
  issues: ImportIssue[];
  /** No error: it can be imported. */
  ready: boolean;
}

export interface ImportCheck {
  orders: ImportOrder[];
  issues: ImportIssue[];
  summary: {
    rows: number;
    orders: number;
    ready: number;
    problems: number;
    readyFils: number;
    customers: number;
    from: string;
    to: string;
    /** Optional details left blank, in orders: shown, never blocking. */
    missing: Partial<Record<'email' | 'area' | 'address' | 'channel' | 'ref', number>>;
    /** What was tidied on the way in (phones written the shop's way, names with capitals, and so on). */
    tidied: { phones: number; names: number; emirates: number; dates: number };
  };
}

// ── Reading one value ───────────────────────────────────────────────────────

/** Excel keeps a long number as 9.71501234567E11: back to its digits. */
function plainNumber(t: string): string {
  if (/^\d+(\.\d+)?e\+?\d+$/i.test(t)) {
    const n = Number(t);
    if (Number.isFinite(n) && n < 1e16) return n.toFixed(0);
  }
  return t;
}

/** "050 123 4567", "501234567" (Excel drops the 0), "971501234567", "+971 50…" → +971501234567, or null. */
export function importPhone(raw: string): string | null {
  let t = plainNumber(clean(raw)).replace(/[٠-٩۰-۹]/g, (c) => String(c.charCodeAt(0) & 0xf));
  t = t.replace(/\.0$/, '').replace(/[^\d+]/g, '');
  if (!t) return null;
  if (t.startsWith('00')) t = `+${t.slice(2)}`;
  else if (/^0[1-9]/.test(t)) t = `+971${t.slice(1)}`;
  else if (/^5\d{8}$/.test(t)) t = `+971${t}`;
  else if (/^971\d{8,9}$/.test(t)) t = `+${t}`;
  else if (!t.startsWith('+')) t = `+${t}`;
  t = t.replace(/^\+9710/, '+971');
  if (!/^\+[1-9]\d{7,14}$/.test(t)) return null;
  // A UAE number has 8 digits after +971 (a landline) or 9 (a mobile, starting with 5).
  if (t.startsWith('+971') && !/^\+971(5\d{8}|[234679]\d{7})$/.test(t)) return null;
  return t;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const iso = (y: number, m: number, d: number): string | null => {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};

/**
 * A date cell: Excel's day number (45731), 2026-03-14, 14/03/2026 (day first; 14.03.26 and
 * 14-03-2026 too), 14 Mar 2026, March 14, 2026. `swapped`: the text only reads as a date month
 * first (03/14/2026), so it was taken that way. `date1904`: the workbook counts from 1904.
 */
export function importDate(raw: string, date1904 = false): { date: string; swapped?: boolean } | null {
  const t = clean(raw).replace(/,/g, ' ').replace(/\s+/g, ' ');
  if (!t) return null;
  if (/^\d{4,6}(\.\d+)?$/.test(t)) {
    const n = Math.floor(Number(t));
    if (n < 20_000 || n > 80_000) return null;
    // Day 1 is 1 Jan 1900, and Excel counts a 29 Feb 1900 that never was: day 25569 is 1 Jan 1970.
    const ms = (n - (date1904 ? 24_107 : 25_569)) * 86_400_000;
    return { date: new Date(ms).toISOString().slice(0, 10) };
  }
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ].*)?$/.exec(t);
  if (m) {
    const d = iso(Number(m[1]), Number(m[2]), Number(m[3]));
    return d ? { date: d } : null;
  }
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})(?: .*)?$/.exec(t);
  if (m) {
    const [a, b, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const dayFirst = iso(y, b, a);
    if (dayFirst) return { date: dayFirst };
    const monthFirst = iso(y, a, b);
    return monthFirst ? { date: monthFirst, swapped: true } : null;
  }
  m = /^(\d{1,2})(?:st|nd|rd|th)?[- ]([a-z]{3,9})[- ](\d{2}|\d{4})$/i.exec(t);
  if (m) {
    const mo = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
    const d = mo < 0 ? null : iso(Number(m[3]), mo + 1, Number(m[1]));
    return d ? { date: d } : null;
  }
  m = /^([a-z]{3,9}) (\d{1,2})(?:st|nd|rd|th)? (\d{4})$/i.exec(t);
  if (m) {
    const mo = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
    const d = mo < 0 ? null : iso(Number(m[3]), mo + 1, Number(m[2]));
    return d ? { date: d } : null;
  }
  return null;
}

/** "250", "1,250.50", "AED 250", "250/-", "Dhs 99.5" → fils, or null. A blank is 0. */
export function importFils(raw: string): number | null {
  let t = clean(raw);
  if (!t) return 0;
  t = t
    .replace(/aed|dhs?\.?|dirhams?|د\.إ/gi, '')
    .replace(/\/-$/, '')
    .replace(/[,\s]/g, '');
  if (/^\d+(\.\d+)?e[+-]?\d+$/i.test(t)) t = String(Number(t));
  // Excel can leave 249.99000000000001 in the file: to the fils.
  const m = /^(\d{1,9})(?:\.(\d+))?$/.exec(t);
  if (!m) return null;
  const frac = m[2] ?? '';
  if (frac.length > 2 && !/^\d{2}(0{4,}\d?|9{4,}\d?)$/.test(frac)) return null;
  return Math.round(Number(`${m[1]}.${frac || '0'}`) * 100);
}

/** "2", "2 pcs", "x2", "2.0" → 2, or null. */
export function importQuantity(raw: string): number | null {
  const t = clean(raw).toLowerCase();
  const m = /^x?\s*(\d{1,6})(?:\.0+)?\s*(?:x|pcs?|pieces?|sets?|nos?|units?)?\.?$/.exec(t);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n <= IMPORT_LIMITS.quantity ? n : null;
}

const EMIRATE_ALIASES: Record<string, (typeof IMPORT_EMIRATES)[number]> = {
  dubai: 'Dubai', dxb: 'Dubai', dubia: 'Dubai',
  abudhabi: 'Abu Dhabi', auh: 'Abu Dhabi', ad: 'Abu Dhabi', alain: 'Abu Dhabi',
  sharjah: 'Sharjah', shj: 'Sharjah', sharja: 'Sharjah',
  ajman: 'Ajman', ajm: 'Ajman',
  rasalkhaimah: 'Ras Al Khaimah', rak: 'Ras Al Khaimah', rasalkhaima: 'Ras Al Khaimah',
  fujairah: 'Fujairah', fuj: 'Fujairah', fujeirah: 'Fujairah', fujaira: 'Fujairah',
  ummalquwain: 'Umm Al Quwain', uaq: 'Umm Al Quwain', ummalquwwain: 'Umm Al Quwain', ummalqaiwain: 'Umm Al Quwain', ummalquwayn: 'Umm Al Quwain',
};
export function importEmirate(raw: string): (typeof IMPORT_EMIRATES)[number] | null {
  return EMIRATE_ALIASES[clean(raw).toLowerCase().replace(/[^a-z]/g, '')] ?? null;
}

const PAID_ALIASES: Record<string, ImportPaid> = {
  cash: 'cash', cod: 'cash', cashondelivery: 'cash', cashpaid: 'cash',
  banktransfer: 'bank_transfer', bank: 'bank_transfer', transfer: 'bank_transfer', iban: 'bank_transfer', wire: 'bank_transfer', onlinetransfer: 'bank_transfer', banktransfers: 'bank_transfer',
  card: 'card', creditcard: 'card', debitcard: 'card', visa: 'card', mastercard: 'card', paymentlink: 'card', stripe: 'card', cardpayment: 'card', onlinecard: 'card',
  cheque: 'cheque', check: 'cheque', chq: 'cheque',
  notpaidyet: 'unpaid', notpaid: 'unpaid', unpaid: 'unpaid', pending: 'unpaid', due: 'unpaid', credit: 'unpaid',
};
export function importPaid(raw: string): ImportPaid | null {
  return PAID_ALIASES[clean(raw).toLowerCase().replace(/[^a-z]/g, '')] ?? null;
}

const STATUS_ALIASES: Record<string, ImportStatus> = {
  delivered: 'delivered', done: 'delivered', completed: 'delivered', complete: 'delivered', received: 'delivered', yes: 'delivered',
  todeliver: 'to_deliver', notdelivered: 'to_deliver', pending: 'to_deliver', processing: 'to_deliver', open: 'to_deliver', no: 'to_deliver', notyet: 'to_deliver',
  cancelled: 'cancelled', canceled: 'cancelled', cancel: 'cancelled', returned: 'cancelled', refunded: 'cancelled',
};
export function importStatus(raw: string): ImportStatus | null {
  return STATUS_ALIASES[clean(raw).toLowerCase().replace(/[^a-z]/g, '')] ?? null;
}

/** A name typed all in capitals or all in small letters gets capitals on each word; any other is kept as typed. */
export function importName(raw: string): string {
  const t = clean(raw);
  if (!/[a-z]/i.test(t) || (t !== t.toUpperCase() && t !== t.toLowerCase())) return t;
  return t.toLowerCase().replace(/(^|[\s\-'’])([a-z])/g, (_, a: string, b: string) => a + b.toUpperCase());
}

const EMAIL = /^(?=[^]{3,254}$)[^\s\p{C}@<>",;()[\]\\]+@[^\s\p{C}@<>",;()[\]\\]+\.[^\s\p{C}@<>",;()[\]\\]+$/u;

// ── Checking the sheet ──────────────────────────────────────────────────────

const aedText = (f: number) => `${Math.floor(f / 100).toLocaleString('en-US')}.${String(f % 100).padStart(2, '0')}`;

/**
 * Every row checked and put together into orders. `today` is the UAE date (a sale cannot be after
 * it). Rows are grouped by Order No. (rows 2 and on of an order may leave the customer blank), or,
 * without one, by date and phone.
 */
export function checkImport(input: ImportRow[], { today, date1904 = false }: { today: string; date1904?: boolean }): ImportCheck {
  const tidied = { phones: 0, names: 0, emirates: 0, dates: 0 };
  const issues: ImportIssue[] = [];
  /** What reading a row on its own found (step 1), by row: it belongs to the order the row ends up in. */
  const ofRow = new Map<number, ImportIssue[]>();
  let grouping = false;
  const add = (row: number, field: ImportField, message: string, level: ImportIssue['level'] = 'error') => {
    const issue: ImportIssue = { row, field, level, message };
    issues.push(issue);
    if (!grouping) ofRow.set(row, [...(ofRow.get(row) ?? []), issue]);
  };

  // 1. One row at a time: read what is there.
  interface Read {
    src: ImportRow;
    ref: string;
    date: string;
    dateBad: boolean;
    phone: string;
    phoneBad: boolean;
  }
  const read: Read[] = input.map((src) => {
    const ref = clean(src.ref ?? '').replace(/\.0$/, '');
    let date = '';
    let dateBad = false;
    if (src.date) {
      const d = importDate(src.date, date1904);
      if (!d) {
        dateBad = true;
        add(src.row, 'date', `“${src.date.slice(0, 30)}” is not a date. Write it day first, like 14/03/2026.`);
      } else if (d.date > today) {
        dateBad = true;
        add(src.row, 'date', `${d.date} is after today.`);
      } else if (d.date < '2015-01-01') {
        dateBad = true;
        add(src.row, 'date', `${d.date} is before 2015: check the year.`);
      } else {
        date = d.date;
        if (d.swapped) add(src.row, 'date', `“${src.date.slice(0, 30)}” was read month first, as ${d.date}. Dates are written day first.`, 'warning');
        if (clean(src.date) !== d.date) tidied.dates++;
      }
    }
    let phone = '';
    let phoneBad = false;
    if (src.phone) {
      const p = importPhone(src.phone);
      if (!p) {
        phoneBad = true;
        add(src.row, 'phone', `“${src.phone.slice(0, 30)}” is not a full phone number. Write it like 050 123 4567, or with its country code.`);
      } else {
        phone = p;
        if (clean(src.phone) !== p) tidied.phones++;
      }
    }
    return { src, ref, date, dateBad, phone, phoneBad };
  });

  // 2. Rows into orders.
  grouping = true;
  const groups = new Map<string, Read[]>();
  read.forEach((r, i) => {
    const key = r.ref ? `ref:${r.ref.toLowerCase()}` : r.date && r.phone ? `day:${r.date}:${r.phone}` : `row:${i}`;
    const g = groups.get(key);
    if (g) g.push(r);
    else groups.set(key, [r]);
  });

  const orders: ImportOrder[] = [];
  for (const g of groups.values()) {
    const first = g[0].src.row;
    const before = issues.length;
    /** The value of an order-wide column: the first row that has one; a later row that disagrees is a problem. */
    const one = (field: ImportField, same: (a: string, b: string) => boolean = (a, b) => a.toLowerCase() === b.toLowerCase(), strict = true): { value: string; row: number } => {
      let value = '';
      let at = first;
      for (const r of g) {
        const v = clean(r.src[field] ?? '');
        if (!v) continue;
        if (!value) {
          value = v;
          at = r.src.row;
        } else if (strict && !same(value, v)) {
          add(r.src.row, field, `${importTitle(field)}: this row says “${v.slice(0, 40)}” but row ${at} of the same order says “${value.slice(0, 40)}”. One order has one ${importTitle(field).toLowerCase()}.`);
        }
      }
      return { value, row: at };
    };

    const ref = g[0].ref;
    // Date and phone were read per row: the order's are the first good ones; rows that differ are a problem.
    const dated = g.find((r) => r.date);
    const date = dated?.date ?? '';
    for (const r of g) if (r.date && r.date !== date) add(r.src.row, 'date', `This row’s date (${r.date}) differs from row ${dated!.src.row} of the same order (${date}). One order has one date: give the rows different order numbers if they are two orders.`);
    if (!date && !g.some((r) => r.dateBad)) add(first, 'date', 'The order date is missing.');
    const phoned = g.find((r) => r.phone);
    const phone = phoned?.phone ?? '';
    for (const r of g) if (r.phone && r.phone !== phone) add(r.src.row, 'phone', `This row’s phone (${r.phone}) differs from row ${phoned!.src.row} of the same order (${phone}). One order has one customer: give the rows different order numbers if they are two orders.`);
    if (!phone && !g.some((r) => r.phoneBad)) add(first, 'phone', 'The phone number is missing.');

    const rawName = one('name', undefined, false).value;
    const name = importName(rawName).slice(0, 120);
    if (!name) add(first, 'name', 'The customer’s name is missing.');
    else if (name !== rawName) tidied.names++;

    const emailAt = one('email', undefined, false);
    let email = emailAt.value;
    if (email && !EMAIL.test(email)) {
      add(emailAt.row, 'email', `“${email.slice(0, 40)}” is not an email address. Correct it, or leave it blank.`);
      email = '';
    }

    const emirateAt = one('emirate', (a, b) => importEmirate(a) === importEmirate(b));
    let emirate = '';
    if (!emirateAt.value) add(first, 'emirate', 'The emirate is missing.');
    else {
      const e = importEmirate(emirateAt.value);
      if (!e) add(emirateAt.row, 'emirate', `“${emirateAt.value.slice(0, 30)}” is not one of the seven emirates (${IMPORT_EMIRATES.join(', ')}).`);
      else {
        emirate = e;
        if (e !== emirateAt.value) tidied.emirates++;
      }
    }
    let area = one('area', undefined, false).value.slice(0, 100);
    // "Al Ain" written as the emirate: it is in Abu Dhabi, and is kept as the area.
    if (!area && emirate === 'Abu Dhabi' && /^al\s*ain$/i.test(emirateAt.value)) area = 'Al Ain';
    const address = one('address', undefined, false).value.slice(0, 300);

    const lines: ImportLine[] = [];
    for (const r of g) {
      const s = r.src;
      const title = clean(s.item ?? '').slice(0, 160);
      if (!title) add(s.row, 'item', 'The item is missing: what was sold?');
      let quantity = 1;
      if (s.quantity) {
        const q = importQuantity(s.quantity);
        if (q === null) add(s.row, 'quantity', `“${s.quantity.slice(0, 20)}” is not a quantity. Write a whole number, like 2.`);
        else quantity = q;
      }
      let unitFils = 0;
      if (!s.unitPrice) add(s.row, 'unitPrice', 'The price is missing (a free gift: write 0).');
      else {
        const u = importFils(s.unitPrice);
        if (u === null) add(s.row, 'unitPrice', `“${s.unitPrice.slice(0, 20)}” is not an amount. Write it in AED, like 250 or 99.50.`);
        else if (u > IMPORT_LIMITS.unitAed * 100) add(s.row, 'unitPrice', `AED ${aedText(u)} each is more than this import takes: check the price.`);
        else unitFils = u;
      }
      lines.push({ row: s.row, title, size: clean(s.size ?? '').slice(0, 40), colour: clean(s.colour ?? '').slice(0, 40), quantity, unitFils, totalFils: unitFils * quantity });
    }
    if (lines.length > IMPORT_LIMITS.linesPerOrder) add(first, 'item', `This order has ${lines.length} rows: at most ${IMPORT_LIMITS.linesPerOrder} items in one order. Give them different order numbers.`);

    const money = (field: 'delivery' | 'discount'): number => {
      const at = one(field, (a, b) => importFils(a) === importFils(b));
      if (!at.value) return 0;
      const f = importFils(at.value);
      if (f === null) {
        add(at.row, field, `“${at.value.slice(0, 20)}” is not an amount. Write it in AED, like 20, or leave it blank.`);
        return 0;
      }
      return f;
    };
    const deliveryFils = money('delivery');
    const discountFils = money('discount');
    const subtotalFils = lines.reduce((s, l) => s + l.totalFils, 0);
    const totalFils = subtotalFils + deliveryFils - discountFils;

    const statusAt = one('status', (a, b) => importStatus(a) === importStatus(b));
    let status: ImportStatus = 'delivered';
    if (statusAt.value) {
      const st = importStatus(statusAt.value);
      if (!st) add(statusAt.row, 'status', `“${statusAt.value.slice(0, 30)}” is not a status. Write Delivered, To deliver or Cancelled, or leave it blank for Delivered.`);
      else status = st;
    }

    const paidAt = one('paidWith', (a, b) => importPaid(a) === importPaid(b));
    let paidWith: ImportPaid | '' = '';
    if (!paidAt.value) {
      // A cancelled order is kept for the record and never counted: how it was to be paid is not needed.
      if (status === 'cancelled') paidWith = 'unpaid';
      else add(first, 'paidWith', 'How it was paid is missing: Cash, Bank transfer, Card, Cheque, or Not paid yet.');
    } else {
      const p = importPaid(paidAt.value);
      if (!p) add(paidAt.row, 'paidWith', `“${paidAt.value.slice(0, 30)}” is not a way of paying here. Write Cash, Bank transfer, Card, Cheque, or Not paid yet.`);
      else paidWith = p;
    }

    const noMoneyProblem = !issues.slice(before).some((i) => ['unitPrice', 'quantity', 'delivery', 'discount'].includes(i.field));
    if (noMoneyProblem && lines.length) {
      if (totalFils < 0) add(first, 'discount', `The discount (AED ${aedText(discountFils)}) is more than the order (AED ${aedText(subtotalFils + deliveryFils)}).`);
      else if (totalFils > IMPORT_LIMITS.totalAed * 100) add(first, 'unitPrice', `The order comes to AED ${aedText(totalFils)}: check the quantities and prices.`);
      else if (totalFils === 0 && status !== 'cancelled') add(first, 'unitPrice', 'The order comes to AED 0. It is imported as a gift: if it was sold, write its price.', 'warning');
    }

    const mine = [...g.flatMap((r) => ofRow.get(r.src.row) ?? []), ...issues.slice(before)];
    orders.push({
      row: first,
      rows: g.map((r) => r.src.row),
      ref: ref.slice(0, 40),
      date,
      name,
      phone,
      email,
      emirate,
      area,
      address,
      lines,
      subtotalFils,
      deliveryFils,
      discountFils,
      totalFils,
      paidWith,
      reference: one('reference', undefined, false).value.slice(0, 80),
      channel: one('channel', undefined, false).value.slice(0, 40),
      status,
      notes: g
        .map((r) => clean(r.src.notes ?? ''))
        .filter((n, i, a) => n && a.indexOf(n) === i)
        .join(' · ')
        .slice(0, 500),
      issues: mine,
      ready: !mine.some((i) => i.level === 'error'),
    });
  }

  // 3. Across the sheet: one phone under two names (the latest name is the one Customers shows).
  const names = new Map<string, { name: string; row: number }>();
  for (const o of orders) {
    if (!o.phone || !o.name) continue;
    const seen = names.get(o.phone);
    if (!seen) names.set(o.phone, { name: o.name, row: o.row });
    else if (seen.name.toLowerCase() !== o.name.toLowerCase()) {
      const w: ImportIssue = { row: o.row, field: 'name', level: 'warning', message: `${o.phone} is “${o.name}” here and “${seen.name}” on row ${seen.row}. Both orders go under that one phone number in Customers.` };
      issues.push(w);
      o.issues.push(w);
      names.set(o.phone, { name: o.name, row: seen.row });
    }
  }

  orders.sort((a, b) => a.row - b.row);
  const ready = orders.filter((o) => o.ready);
  const dates = ready.map((o) => o.date).sort();
  const blank = (pick: (o: ImportOrder) => string) => orders.filter((o) => !pick(o)).length;
  const missing: ImportCheck['summary']['missing'] = {};
  for (const [k, n] of [
    ['email', blank((o) => o.email)],
    ['area', blank((o) => o.area)],
    ['address', blank((o) => o.address)],
    ['channel', blank((o) => o.channel)],
    ['ref', blank((o) => o.ref)],
  ] as const) {
    if (n) missing[k] = n;
  }
  return {
    orders,
    issues,
    summary: {
      rows: input.length,
      orders: orders.length,
      ready: ready.length,
      problems: orders.length - ready.length,
      readyFils: ready.filter((o) => o.status !== 'cancelled').reduce((s, o) => s + o.totalFils, 0),
      customers: new Set(ready.map((o) => o.phone)).size,
      from: dates[0] ?? '',
      to: dates[dates.length - 1] ?? '',
      missing,
      tidied,
    },
  };
}

/**
 * What makes an order the same order when the sheet is uploaded again (so it is never imported
 * twice): its number, day, phone and lines. The name and address are left out, so a corrected
 * spelling is not a new order.
 */
export function importFingerprint(o: Pick<ImportOrder, 'ref' | 'date' | 'phone' | 'lines' | 'deliveryFils' | 'discountFils'>): string {
  return JSON.stringify([o.ref.toLowerCase(), o.date, o.phone, o.lines.map((l) => [l.title.toLowerCase(), l.size.toLowerCase(), l.colour.toLowerCase(), l.quantity, l.unitFils]), o.deliveryFils, o.discountFils]);
}
