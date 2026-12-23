import zlib from 'node:zlib';
import { HttpError } from './http';

/**
 * Spreadsheets, read and written here with nothing but Node (no spreadsheet library to keep
 * patched): an Excel workbook (.xlsx: a ZIP of XML) or a CSV file read into rows of cell text, and
 * a small workbook written for the sheet the owner fills in (headings, column widths, drop-downs,
 * a frozen first row, a second page of instructions).
 *
 * Reading is bounded: the file is the owner's, but it is still parsed as if it were not. At most
 * MAX_ENTRIES files in the ZIP, each inflated to at most MAX_INFLATED bytes (a "zip bomb" stops
 * there), at most `maxRows` rows and MAX_COLS columns. Formulas are never evaluated: a formula
 * cell gives the value Excel saved with it. Nothing in the file is fetched or executed.
 */

const MAX_ENTRIES = 2000;
const MAX_INFLATED = 20 * 1024 * 1024;
const MAX_COLS = 60;

const bad = (why: string) => new HttpError(400, `This file could not be read (${why}). Save it as an Excel workbook (.xlsx) or as CSV and try again.`);

/** The named files of a ZIP (only those asked for are inflated), each within MAX_INFLATED. */
function unzip(buf: Buffer, want: (name: string) => boolean): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0 || eocd + 22 > buf.length) throw bad('not a workbook');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (count > MAX_ENTRIES) throw bad('too many parts');
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw bad('damaged');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extra = buf.readUInt16LE(p + 30);
    const comment = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extra + comment;
    if (!want(name)) continue;
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw bad('damaged');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    if (start + csize > buf.length) throw bad('damaged');
    const raw = buf.subarray(start, start + csize);
    let data: Buffer;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) {
      try {
        data = zlib.inflateRawSync(raw, { maxOutputLength: MAX_INFLATED });
      } catch {
        throw bad('too large or damaged');
      }
    } else throw bad('an unusual compression');
    total += data.length;
    if (total > MAX_INFLATED) throw bad('too large');
    out.set(name, data);
  }
  return out;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function unxml(s: string): string {
  return s
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
}

/** The text of a string item (<si> or <is>): its <t> runs joined, without the phonetic guide. */
function richText(xml: string): string {
  let out = '';
  const body = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  for (const m of body.matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)) out += unxml(m[1] ?? '');
  return out;
}

const attr = (tag: string, name: string): string | undefined => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag)?.[1];

function colIndex(ref: string): number {
  let n = 0;
  for (const ch of ref) {
    const c = ch.charCodeAt(0);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
}

export interface SheetCells {
  cells: string[][];
  /** The workbook counts dates from 1904 (old Mac files). */
  date1904: boolean;
  sheet: string;
}

/**
 * The cells of one worksheet of an .xlsx file, as text: the sheet named `prefer` when there is
 * one, else the first. A number is given as Excel stored it (a date cell is its day number).
 */
export function readXlsx(buf: Buffer, { maxRows, prefer = 'Orders' }: { maxRows: number; prefer?: string }): SheetCells {
  const parts = unzip(buf, (n) => n === 'xl/workbook.xml' || n === 'xl/_rels/workbook.xml.rels' || n === 'xl/sharedStrings.xml' || /^xl\/worksheets\/[^/]+\.xml$/.test(n));
  const workbook = parts.get('xl/workbook.xml')?.toString('utf8');
  if (!workbook) throw bad('not an Excel workbook');
  const date1904 = /<workbookPr\b[^>]*\bdate1904="(1|true)"/.test(workbook);
  const sheets = [...workbook.matchAll(/<sheet\b([^>]*?)\/?>/g)].map((m) => ({ name: unxml(attr(m[1], 'name') ?? ''), rid: attr(m[1], 'r:id') ?? '' }));
  if (!sheets.length) throw bad('no sheet in it');
  const rels = parts.get('xl/_rels/workbook.xml.rels')?.toString('utf8') ?? '';
  const targets = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b([^>]*?)\/?>/g)) {
    const id = attr(m[1], 'Id');
    const target = attr(m[1], 'Target');
    if (id && target) targets.set(id, target.replace(/^\/?(xl\/)?/, 'xl/'));
  }
  const chosen = sheets.find((s) => s.name.trim().toLowerCase() === prefer.toLowerCase()) ?? sheets[0];
  const path = targets.get(chosen.rid) ?? 'xl/worksheets/sheet1.xml';
  const xml = parts.get(path)?.toString('utf8');
  if (!xml) throw bad('its first sheet is missing');

  const shared: string[] = [];
  const sst = parts.get('xl/sharedStrings.xml')?.toString('utf8');
  if (sst) for (const m of sst.matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)) shared.push(richText(m[1] ?? ''));

  const cells: string[][] = [];
  let rowAt = 0;
  for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const r = Number(attr(rm[1], 'r'));
    rowAt = Number.isInteger(r) && r > 0 ? r : rowAt + 1;
    if (rowAt > maxRows) throw new HttpError(400, `This sheet has more than ${maxRows.toLocaleString('en-US')} rows. Split it into smaller files (a few months each) and import them one after the other.`);
    const row: string[] = [];
    let colAt = -1;
    for (const cm of (rm[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(cm[1], 'r');
      colAt = ref ? colIndex(ref) : colAt + 1;
      if (colAt < 0 || colAt >= MAX_COLS) continue;
      const type = attr(cm[1], 't');
      const body = cm[2] ?? '';
      const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let text = '';
      if (type === 's') text = shared[Number(v)] ?? '';
      else if (type === 'inlineStr') text = richText(body);
      else if (type === 'b') text = v === '1' ? 'yes' : 'no';
      else if (type === 'e') text = '';
      else if (v !== undefined) text = unxml(v);
      row[colAt] = text;
    }
    while (cells.length < rowAt - 1) cells.push([]);
    cells.push(Array.from(row, (c) => c ?? ''));
  }
  return { cells, date1904, sheet: chosen.name };
}

/** A CSV (or tab- or semicolon-separated) file as rows of cell text: quotes, doubled quotes and line breaks inside quotes are read. */
export function readCsv(buf: Buffer, { maxRows }: { maxRows: number }): string[][] {
  let text: string;
  if (buf[0] === 0xff && buf[1] === 0xfe) text = buf.subarray(2).toString('utf16le');
  else text = buf.toString('utf8').replace(/^\ufeff/, '');
  if (text.includes('\u0000')) throw bad('not text');
  const head = text.slice(0, text.search(/\r?\n/) < 0 ? text.length : text.search(/\r?\n/));
  const sep = [',', ';', '\t'].map((s) => [s, head.split(s).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      rows.push(row.slice(0, MAX_COLS));
      row = [];
      if (rows.length > maxRows) throw new HttpError(400, `This file has more than ${maxRows.toLocaleString('en-US')} rows. Split it into smaller files and import them one after the other.`);
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row.slice(0, MAX_COLS));
  }
  return rows;
}

// ── Writing ─────────────────────────────────────────────────────────────────

const xml = (s: string) =>
  s
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function colName(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** A ZIP in memory (small files): deflated, UTF-8 names, one fixed date so the same content gives the same bytes. */
function zipBuffer(files: Array<[string, string]>): Buffer {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of files) {
    const data = Buffer.from(content, 'utf8');
    const packed = zlib.deflateRawSync(data);
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0800, 6);
    head.writeUInt16LE(8, 8);
    head.writeUInt16LE(0, 10);
    head.writeUInt16LE(0x5c21, 12); // 1 Jan 2026
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(nameBuf.length, 26);
    chunks.push(head, nameBuf, packed);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(8, 10);
    c.writeUInt16LE(0, 12);
    c.writeUInt16LE(0x5c21, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(packed.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(nameBuf.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, nameBuf);
    offset += 30 + nameBuf.length + packed.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, dir, end]);
}

/** Cell styles of the written workbook (indexes into styles.xml's cellXfs). */
export const STYLE = { plain: 0, heading: 1, needed: 2, text: 3, wrap: 4, title: 5 } as const;
type Style = (typeof STYLE)[keyof typeof STYLE];

export interface WrittenSheet {
  name: string;
  /** Each cell: its text, or [text, style]. */
  rows: Array<Array<string | [string, Style]>>;
  /** Per column: width in characters, and the style new cells typed there get (text keeps 050… and 14/03/2026 as typed). */
  columns?: Array<{ width: number; style?: Style }>;
  /** Keep the first row in view while scrolling. */
  freezeFirstRow?: boolean;
  /** Drop-downs: the column (0-based) and its choices; other values can still be typed. */
  choices?: Array<{ column: number; values: readonly string[]; fromRow: number; toRow: number }>;
}

const STYLES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="14"/><name val="Calibri"/></font></fonts>' +
  '<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
  '<fill><patternFill patternType="solid"><fgColor rgb="FF5B6770"/><bgColor indexed="64"/></patternFill></fill>' +
  '<fill><patternFill patternType="solid"><fgColor rgb="FF1E2C3D"/><bgColor indexed="64"/></patternFill></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="6">' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="49" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyNumberFormat="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>' +
  '<xf numFmtId="49" fontId="1" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1" applyNumberFormat="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>' +
  '<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>' +
  '<xf numFmtId="49" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/>' +
  '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

function sheetXml(s: WrittenSheet): string {
  let out = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">';
  out += '<sheetViews><sheetView workbookViewId="0">';
  if (s.freezeFirstRow) out += '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>';
  out += '</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>';
  if (s.columns?.length) {
    out += '<cols>';
    s.columns.forEach((c, i) => {
      out += `<col min="${i + 1}" max="${i + 1}" width="${c.width}" customWidth="1"${c.style ? ` style="${c.style}"` : ''}/>`;
    });
    out += '</cols>';
  }
  out += '<sheetData>';
  s.rows.forEach((row, r) => {
    out += `<row r="${r + 1}">`;
    row.forEach((cell, c) => {
      const [text, style] = typeof cell === 'string' ? [cell, s.columns?.[c]?.style ?? STYLE.plain] : cell;
      if (text === '' && !style) return;
      out += `<c r="${colName(c)}${r + 1}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(text)}</t></is></c>`;
    });
    out += '</row>';
  });
  out += '</sheetData>';
  if (s.choices?.length) {
    out += `<dataValidations count="${s.choices.length}">`;
    for (const d of s.choices) {
      const col = colName(d.column);
      out += `<dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="0" sqref="${col}${d.fromRow}:${col}${d.toRow}"><formula1>"${xml(d.values.join(','))}"</formula1></dataValidation>`;
    }
    out += '</dataValidations>';
  }
  return `${out}</worksheet>`;
}

/** An Excel workbook (.xlsx) of these sheets: opens in Excel, Google Sheets, Numbers and LibreOffice. */
export function writeXlsx(sheets: WrittenSheet[]): Buffer {
  const files: Array<[string, string]> = [
    [
      '[Content_Types].xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
        '</Types>',
    ],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    [
      'xl/workbook.xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
        sheets.map((s, i) => `<sheet name="${xml(s.name.slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
        '</sheets></workbook>',
    ],
    [
      'xl/_rels/workbook.xml.rels',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
        `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    ],
    ['xl/styles.xml', STYLES_XML],
    ...sheets.map((s, i): [string, string] => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)]),
  ];
  return zipBuffer(files);
}
