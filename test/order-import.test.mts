/**
 * Past orders from a sheet (BUH-02.51.00, Money → Past orders): the sheet to fill in opens and reads
 * back; an Excel or CSV file becomes rows; every row is checked (what is missing, what cannot be
 * read, what was tidied) and rows become orders; the ready ones are saved once, counted in the
 * sales on their own day, touch no stock and send nothing; the same sheet uploaded again adds
 * nothing; an import can be undone; and the orders are in the backup.
 */
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { test } from 'node:test';
import { tempDataDir } from './helpers.mjs';

tempDataDir();
delete process.env.BACKUP_PASSPHRASE;
const lib = await import('@/lib/orderImport');
const sheet = await import('@/lib/server/sheet');
const imp = await import('@/lib/server/orderImport');
const orders = await import('@/lib/server/orders');
const { getDb } = await import('@/lib/server/db');
const { buildReport } = await import('@/lib/server/reports');
const { saleFils } = await import('@/lib/orderMoney');
const { listProducts } = await import('@/lib/server/products');
const { readZip } = await import('@/lib/server/zip');

const OWNER = 'owner@shop.test';
const TODAY = '2026-12-23';
const status = (f: () => unknown) => {
  try {
    f();
    return 200;
  } catch (e) {
    return (e as { status?: number }).status ?? -1;
  }
};
const row = (n: number, over: Partial<Record<(typeof lib.IMPORT_FIELDS)[number], string>> = {}) => ({ row: n, date: '14/03/2026', name: 'Fatima Al Mansoori', phone: '050 123 4567', emirate: 'Dubai', item: 'Jaipur bedsheet set', unitPrice: '250', paidWith: 'Cash', ...over });
/** One save's key (made here: a literal of that shape reads as a secret to scanners). */
const saveKey = (n: number) => ['import', String(n), 'press', 'once'].join('-');

test('single values: phones, dates, amounts, quantities and the words of the sheet', () => {
  assert.equal(lib.importPhone('050 123 4567'), '+971501234567');
  assert.equal(lib.importPhone('501234567'), '+971501234567', 'Excel dropped the 0');
  assert.equal(lib.importPhone('971501234567'), '+971501234567');
  assert.equal(lib.importPhone('9.71501234567E11'), '+971501234567', 'Excel kept it as a number');
  assert.equal(lib.importPhone('00971 50 123 4567'), '+971501234567');
  assert.equal(lib.importPhone('+966 55 123 4567'), '+966551234567');
  assert.equal(lib.importPhone('04 123 4567'), '+97141234567', 'a landline');
  assert.equal(lib.importPhone('050 123'), null);
  assert.equal(lib.importPhone('n/a'), null);

  assert.deepEqual(lib.importDate('14/03/2026'), { date: '2026-03-14' });
  assert.deepEqual(lib.importDate('3/4/26'), { date: '2026-04-03' }, 'day first');
  assert.deepEqual(lib.importDate('03/14/2026'), { date: '2026-03-14', swapped: true });
  assert.deepEqual(lib.importDate('2026-03-14'), { date: '2026-03-14' });
  assert.deepEqual(lib.importDate('14-Mar-26'), { date: '2026-03-14' });
  assert.deepEqual(lib.importDate('14 March 2026'), { date: '2026-03-14' });
  assert.deepEqual(lib.importDate('March 14, 2026'), { date: '2026-03-14' });
  assert.deepEqual(lib.importDate('46095'), { date: '2026-03-14' }, 'Excel’s day number');
  assert.deepEqual(lib.importDate('44633', true), { date: '2026-03-14' }, 'a workbook that counts from 1904');
  assert.equal(lib.importDate('31/02/2026'), null);
  assert.equal(lib.importDate('last week'), null);

  assert.equal(lib.importFils('250'), 25000);
  assert.equal(lib.importFils('AED 1,250.50'), 125050);
  assert.equal(lib.importFils('250/-'), 25000);
  assert.equal(lib.importFils('249.99000000000001'), 24999, 'Excel’s rounding left in the file');
  assert.equal(lib.importFils(''), 0);
  assert.equal(lib.importFils('-5'), null);
  assert.equal(lib.importFils('12.345'), null);
  assert.equal(lib.importFils('free'), null);

  assert.equal(lib.importQuantity('2'), 2);
  assert.equal(lib.importQuantity('2 pcs'), 2);
  assert.equal(lib.importQuantity('2.0'), 2);
  assert.equal(lib.importQuantity('0'), null);
  assert.equal(lib.importQuantity('1.5'), null);

  assert.equal(lib.importEmirate('dxb'), 'Dubai');
  assert.equal(lib.importEmirate('ABU DHABI'), 'Abu Dhabi');
  assert.equal(lib.importEmirate('RAK'), 'Ras Al Khaimah');
  assert.equal(lib.importEmirate('Riyadh'), null);
  assert.equal(lib.importPaid('COD'), 'cash');
  assert.equal(lib.importPaid('Bank Transfer'), 'bank_transfer');
  assert.equal(lib.importPaid('not paid yet'), 'unpaid');
  assert.equal(lib.importPaid('paid'), null, 'paid how?');
  assert.equal(lib.importStatus('Returned'), 'cancelled');
  assert.equal(lib.importName('FATIMA AL MANSOORI'), 'Fatima Al Mansoori');
  assert.equal(lib.importName('fatima al-mansoori'), 'Fatima Al-Mansoori');
  assert.equal(lib.importName('Fatima McAllister'), 'Fatima McAllister', 'typed with care: kept');
  assert.equal(lib.importName('فاطمة'), 'فاطمة');
});

test('headings: the sheet’s own, common other names, a title row above, unknown ones reported', () => {
  assert.equal(lib.fieldOfHeading('Mobile No.'), 'phone');
  assert.equal(lib.fieldOfHeading('Price each (AED)'), 'unitPrice');
  assert.equal(lib.fieldOfHeading('QTY'), 'quantity');
  assert.equal(lib.fieldOfHeading('Favourite colour of cat'), null);
  for (const c of lib.IMPORT_COLUMNS) assert.equal(lib.fieldOfHeading(c.title), c.field, c.title);
  const r = lib.rowsFromCells([['My sales 2026'], [], ['Date', 'Customer', 'Mobile', 'Product', 'Qty', 'Rate', 'Payment', 'City', 'Profit'], ['14/03/2026', 'Sara', '0501234567', 'Towel', '2', '40', 'Cash', 'Dubai', '12'], ['', '', '', '', '', '', '', '', ''], ['15/03/2026', 'Omar', '0521234567', 'Quilt', '', '300', 'Card', 'Ajman', '']]);
  assert.equal(r.problem, undefined);
  assert.deepEqual(r.unknown, ['Profit']);
  assert.deepEqual(r.rows.map((x) => x.row), [4, 6], 'the sheet’s own row numbers; the empty row is skipped');
  assert.equal(r.rows[0].unitPrice, '40');
  assert.ok(lib.rowsFromCells([['a', 'b'], ['1', '2']]).problem, 'no headings: said');
});

test('the check: rows become orders; what is missing or unreadable is listed; nothing is guessed', () => {
  const c = lib.checkImport(
    [
      row(2, { ref: '1001', delivery: '20', email: 'fatima@example.com', area: 'Al Barsha' }),
      row(3, { ref: '1001', name: '', phone: '', date: '', emirate: '', paidWith: '', item: 'Pillow covers', quantity: '2', unitPrice: '40' }),
      row(4, { name: 'OMAR HADDAD', phone: '', paidWith: 'paid' }),
      row(5, { date: '31/12/2030' }),
      row(6, { emirate: 'Riyadh', unitPrice: 'free', quantity: 'two' }),
      row(7, { name: 'sara khan', phone: '0521112223', date: '15/03/2026', status: 'Cancelled', paidWith: '' }),
      row(8, { name: 'Sara K.', phone: '0521112223', date: '16/03/2026', paidWith: 'not paid', status: 'to deliver', discount: '50' }),
    ],
    { today: TODAY }
  );
  assert.equal(c.summary.rows, 7);
  assert.equal(c.summary.orders, 6);
  const [a, b, d, e, f, g] = c.orders;
  // Two rows, one order: the second row took the customer from the first.
  assert.deepEqual(a.rows, [2, 3]);
  assert.equal(a.ready, true);
  assert.equal(a.phone, '+971501234567');
  assert.equal(a.subtotalFils, 25000 + 2 * 4000);
  assert.equal(a.totalFils, 35000);
  assert.equal(a.paidWith, 'cash');
  assert.equal(a.status, 'delivered');
  // Missing phone, and "paid" does not say how.
  assert.equal(b.ready, false);
  assert.equal(b.name, 'Omar Haddad');
  assert.deepEqual(b.issues.map((i) => i.field).sort(), ['paidWith', 'phone']);
  assert.match(b.issues.find((i) => i.field === 'phone')!.message, /missing/);
  assert.match(d.issues[0].message, /after today/);
  assert.deepEqual(e.issues.map((i) => i.field).sort(), ['emirate', 'quantity', 'unitPrice']);
  // Cancelled: how it was to be paid is not asked for.
  assert.equal(f.ready, true);
  assert.equal(f.status, 'cancelled');
  assert.equal(f.name, 'Sara Khan');
  // The same phone under another name: a warning, still imported.
  assert.equal(g.ready, true);
  assert.equal(g.totalFils, 20000);
  assert.ok(g.issues.some((i) => i.level === 'warning' && i.field === 'name'));
  assert.equal(c.summary.ready, 3);
  assert.equal(c.summary.problems, 3);
  assert.equal(c.summary.readyFils, 35000 + 20000, 'the cancelled one is not money');
  assert.equal(c.summary.from, '2026-03-14');
  assert.equal(c.summary.to, '2026-03-16');
  assert.equal(c.summary.missing.email, 5);
  assert.ok(c.summary.tidied.phones >= 3 && c.summary.tidied.names === 2);

  // Without order numbers: the same day and phone is one order; rows that disagree are a problem.
  const n = lib.checkImport([row(2), row(3, { item: 'Towel', unitPrice: '30' }), row(4, { date: '15/03/2026' })], { today: TODAY });
  assert.deepEqual(n.orders.map((o) => o.rows), [[2, 3], [4]]);
  const clash = lib.checkImport([row(2, { ref: '7' }), row(3, { ref: '7', phone: '0559998877' }), row(4, { ref: '8', paidWith: 'Card' }), row(5, { ref: '8', paidWith: 'Cash' })], { today: TODAY });
  assert.equal(clash.orders[0].ready, false);
  assert.match(clash.orders[0].issues[0].message, /differs from row 2/);
  assert.match(clash.orders[1].issues[0].message, /One order has one paid with/);
  // A discount larger than the order; an order of AED 0 is a warning (a gift).
  assert.equal(lib.checkImport([row(2, { discount: '900' })], { today: TODAY }).orders[0].ready, false);
  const gift = lib.checkImport([row(2, { unitPrice: '0' })], { today: TODAY }).orders[0];
  assert.equal(gift.ready, true);
  assert.equal(gift.issues[0].level, 'warning');
  // The fingerprint ignores the name and address (a corrected spelling is not a new order), not the lines.
  const fp = (over: object) => lib.importFingerprint(lib.checkImport([row(2, over)], { today: TODAY }).orders[0]);
  assert.equal(fp({ name: 'Fatma', address: 'Villa 9' }), fp({}));
  assert.notEqual(fp({ unitPrice: '251' }), fp({}));
});

test('the sheet to fill in: an Excel workbook that reads back, with drop-downs and text columns', () => {
  const file = imp.pastOrdersTemplate();
  const parts = readZip(file);
  for (const p of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml']) assert.ok(parts.has(p), p);
  const s1 = parts.get('xl/worksheets/sheet1.xml')!.toString('utf8');
  assert.match(s1, /state="frozen"/);
  assert.match(s1, /<dataValidation type="list"[^>]*sqref="F2:F5001"><formula1>"Dubai,Abu Dhabi,Sharjah,Ajman,Ras Al Khaimah,Fujairah,Umm Al Quwain"<\/formula1>/);
  assert.match(s1, /<col min="4" max="4" width="17" customWidth="1" style="3"\/>/, 'the phone column is text: 050… keeps its 0');
  assert.doesNotMatch(s1, /<f>|<f /, 'no formulas');
  const back = sheet.readXlsx(file, { maxRows: 100 });
  assert.equal(back.sheet, 'Orders');
  assert.deepEqual(back.cells[0], lib.IMPORT_COLUMNS.map((c) => c.title));
  // The example row left in is not an order.
  assert.equal(status(() => imp.readImportFile('past-orders.xlsx', file.toString('base64'))), 400);
  const how = sheet.readXlsx(file, { maxRows: 100, prefer: 'How to fill' });
  assert.ok(how.cells.some((r) => r[0] === 'Phone' && r[1] === 'Needed'));
  assert.ok(how.cells.some((r) => r[0] === 'Email' && r[1] === 'Optional'));
});

/** A workbook as Excel writes one: shared strings, numbers, a date as a day number, a second sheet first. */
function excelFile(rows: Array<Array<string | number>>, { date1904 = false } = {}): Buffer {
  const strings: string[] = [];
  const s = (t: string) => {
    let i = strings.indexOf(t);
    if (i < 0) i = strings.push(t) - 1;
    return i;
  };
  const col = (i: number) => String.fromCharCode(65 + i);
  const data = rows.map((r, y) => `<row r="${y + 1}">${r.map((v, x) => (v === '' ? '' : typeof v === 'number' ? `<c r="${col(x)}${y + 1}" s="2"><v>${v}</v></c>` : `<c r="${col(x)}${y + 1}" t="s"><v>${s(v)}</v></c>`)).join('')}</row>`).join('');
  const files: Array<[string, string]> = [
    ['xl/workbook.xml', `<workbook xmlns:r="x"><workbookPr${date1904 ? ' date1904="1"' : ''}/><sheets><sheet name="Notes" sheetId="1" r:id="rId1"/><sheet name="Orders" sheetId="2" r:id="rId2"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>'],
    ['xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>not this one</t></is></c></row></sheetData></worksheet>'],
    ['xl/worksheets/sheet2.xml', `<worksheet><sheetData>${data}</sheetData></worksheet>`],
    ['xl/sharedStrings.xml', `<sst>${strings.map((t) => `<si><r><t>${t.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</t></r><rPh><t>x</t></rPh></si>`).join('')}</sst>`],
  ];
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of files) {
    const raw = Buffer.from(text);
    const packed = zlib.deflateRawSync(raw);
    const nb = Buffer.from(name);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(8, 8);
    h.writeUInt32LE(zlib.crc32(raw), 14);
    h.writeUInt32LE(packed.length, 18);
    h.writeUInt32LE(raw.length, 22);
    h.writeUInt16LE(nb.length, 26);
    chunks.push(h, nb, packed);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(zlib.crc32(raw), 16);
    c.writeUInt32LE(packed.length, 20);
    c.writeUInt32LE(raw.length, 24);
    c.writeUInt16LE(nb.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, nb);
    offset += 30 + nb.length + packed.length;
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

const HEAD = ['Order No.', 'Order date', 'Customer name', 'Phone', 'Emirate', 'Item', 'Quantity', 'Price each (AED)', 'Delivery charge (AED)', 'Paid with', 'Status', 'Notes'];

test('reading a file: Excel (numbers, a real date, the Orders page), CSV, and files that are refused', () => {
  const xlsx = excelFile([HEAD, [1001, 46095, 'Fatima & Co <Home>', 501234567, 'Dubai', 'Jaipur set', 2, 249.99000000000001, 20, 'Cash', '', 'gift wrap'], [1001, '', '', '', '', 'Pillow', '', 40, '', '', '', '']]);
  const r = imp.readImportFile('orders.xlsx', xlsx.toString('base64'));
  assert.equal(r.sheet, 'Orders', 'the page named Orders, not the first one');
  assert.equal(r.rows.length, 2);
  assert.equal(r.rows[0].date, '2026-03-14', 'a real Excel date is shown as its date');
  assert.equal(r.rows[0].name, 'Fatima & Co <Home>');
  const review = imp.reviewImport(r.rows, Date.parse('2026-12-23T10:00:00Z'));
  assert.equal(review.summary.toImport, 1);
  assert.equal(review.orders[0].phone, '+971501234567');
  assert.equal(review.orders[0].totalFils, 2 * 24999 + 4000 + 2000);
  assert.equal(imp.readImportFile('mac.xlsx', excelFile([HEAD, [1, 44633, 'A B', '0501234567', 'Dubai', 'X', 1, 5, '', 'Cash', '', '']], { date1904: true }).toString('base64')).rows[0].date, '2026-03-14');

  const csv = '\ufeffOrder date;Customer name;Phone;Emirate;Item;Price each (AED);Paid with;Notes\r\n14/03/2026;"Khan; Sara";0521112223;Sharjah;"Quilt ""Noor""\nking";300;Card;\r\n';
  const c = imp.readImportFile('orders.csv', Buffer.from(csv).toString('base64'));
  assert.equal(c.rows.length, 1);
  assert.equal(c.rows[0].name, 'Khan; Sara');
  assert.equal(c.rows[0].item, 'Quilt "Noor" king', 'a line break inside a cell is one line');

  assert.equal(status(() => imp.readImportFile('x.xlsx', '')), 400);
  assert.equal(status(() => imp.readImportFile('x.xlsx', 'not base64!')), 400);
  assert.equal(status(() => imp.readImportFile('old.xls', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3, 4]).toString('base64'))), 400);
  assert.equal(status(() => imp.readImportFile('x.xlsx', Buffer.from('PK\u0003\u0004 not really a zip').toString('base64'))), 400);
  assert.equal(status(() => imp.readImportFile('big.csv', 'A'.repeat(6 * 1024 * 1024))), 413);
  assert.equal(status(() => imp.readImportFile('notes.csv', Buffer.from('hello,world\n1,2\n').toString('base64'))), 400, 'no headings');
  // A "zip bomb": a part that inflates past the limit is refused, not held in memory.
  const bomb = excelFile([HEAD, ...['x', 'y', 'z'].map((ch) => ['', '', ch.repeat(15 * 1024 * 1024)])]);
  assert.ok(bomb.length < 500_000);
  assert.equal(status(() => imp.readImportFile('bomb.xlsx', bomb.toString('base64'))), 400);
  // Too many rows.
  assert.equal(status(() => sheet.readCsv(Buffer.from('a,b\n'.repeat(60)), { maxRows: 50 })), 400);
});

test('the rows the browser sends back are checked like anything else it sends', () => {
  assert.equal(status(() => imp.parseImportRows([])), 400);
  assert.equal(status(() => imp.parseImportRows('rows')), 400);
  assert.equal(status(() => imp.parseImportRows([{ row: 2, total: '5' }])), 400, 'an unknown column');
  assert.equal(status(() => imp.parseImportRows([{ row: 2, name: 5 }])), 400);
  assert.equal(status(() => imp.parseImportRows([{ row: 2, name: 'x'.repeat(301) }])), 400);
  assert.equal(status(() => imp.parseImportRows([{ row: 2 }, { row: 2 }])), 400, 'a row twice');
  assert.equal(status(() => imp.parseImportRows([{ name: 'x' }])), 400);
  assert.deepEqual(imp.parseImportRows([{ row: 2, name: 'Sara', email: '' }]), [{ row: 2, name: 'Sara' }]);
});

test('importing: saved once, on their own day, counted in the sales, no stock touched, undone cleanly', () => {
  const stockBefore = JSON.stringify(listProducts().map((p) => [p.id, p.stockCount]));
  const rows = [
    row(2, { ref: 'A-1', delivery: '20', channel: 'Instagram', notes: 'gift wrap', size: 'King', colour: 'Blue', quantity: '2' }),
    row(3, { ref: 'A-1', item: 'Pillow covers', unitPrice: '40', name: '', phone: '', date: '', emirate: '', paidWith: '' }),
    row(4, { ref: 'A-2', name: 'Omar Haddad', phone: '0521112223', date: '02/01/2026', emirate: 'Sharjah', paidWith: 'Not paid yet', status: 'To deliver' }),
    row(5, { ref: 'A-3', name: 'Lina Aziz', phone: '0553334445', date: '05/02/2026', status: 'Cancelled', paidWith: '' }),
    row(6, { ref: 'A-4', name: 'No Phone', phone: '' }),
  ];
  const review = imp.reviewImport(rows);
  assert.equal(review.summary.toImport, 3);
  assert.equal(review.summary.problems, 1);
  assert.equal(review.summary.toImportFils, 56000 + 25000);

  assert.equal(status(() => imp.commitImport(rows, OWNER, 'short')), 400);
  const r = imp.commitImport(rows, OWNER, saveKey(1));
  assert.equal(r.created, 3);
  assert.equal(r.left, 1);
  assert.equal(r.totalFils, 81000);
  assert.deepEqual(imp.commitImport(rows, OWNER, saveKey(1)), r, 'the same press: the same answer');

  const all = orders.allOrders().filter((o) => o.imported);
  assert.equal(all.length, 3);
  const a = all.find((o) => o.imported!.ref === 'A-1')!;
  assert.equal(a.createdAt, '2026-03-14T08:00:00.000Z', 'noon in the UAE on the day of the sale');
  assert.equal(a.total, 560);
  assert.equal(a.status, 'delivered');
  assert.equal(a.paymentMethod, 'cod');
  assert.equal(a.paymentStatus, 'paid');
  assert.equal(a.customer.phone, '+971501234567');
  assert.deepEqual(a.items.map((i) => [i.title, i.profileName, i.color, i.quantity, i.totalPrice, i.productType]), [['Jaipur bedsheet set', 'King', 'Blue', 2, 500, 'bulk'], ['Pillow covers', '', undefined, 1, 40, 'bulk']]);
  assert.equal(a.source?.source, 'instagram');
  assert.match(a.adminNotes ?? '', /Your order no\. A-1 · gift wrap/);
  assert.equal(saleFils(a), 56000);
  const b = all.find((o) => o.imported!.ref === 'A-2')!;
  assert.equal(b.status, 'confirmed');
  assert.equal(b.paymentStatus, 'pending');
  const c = all.find((o) => o.imported!.ref === 'A-3')!;
  assert.equal(c.status, 'cancelled');
  assert.equal(saleFils(c), 0);
  // Nothing was sold from stock, nobody was messaged, no invoice number was used.
  assert.equal(JSON.stringify(listProducts().map((p) => [p.id, p.stockCount])), stockBefore);
  assert.equal((getDb().prepare('SELECT COUNT(*) AS n FROM invoices').get() as { n: number }).n, 0);
  assert.equal(orders.listBulkOrders().length, 0, 'not in Money → Invoices');
  // In the sales of its own month, and in Customers.
  const march = buildReport('2026-03-01', '2026-03-31');
  assert.equal(march.sales.orders, 1);
  assert.equal(march.sales.grossFils, 56000);
  assert.ok(orders.listCustomers().some((x) => x.phone === '+971501234567' && x.totalOrders === 1 && x.totalSpent === 560));
  // The audit log has the import.
  const audit = getDb().prepare("SELECT COUNT(*) AS n FROM order_events WHERE event = 'imported'").get() as { n: number };
  assert.equal(audit.n, 3);

  // The same sheet again (a new press): nothing new, said as such; the corrected row then comes in alone.
  assert.equal(imp.reviewImport(rows).summary.already, 3);
  assert.equal(status(() => imp.commitImport(rows, OWNER, saveKey(2))), 409);
  const fixed = rows.map((x) => (x.row === 6 ? { ...x, phone: '0567778889' } : x));
  const again = imp.commitImport(fixed, OWNER, saveKey(3));
  assert.equal(again.created, 1);
  assert.equal(again.already, 3);
  assert.equal(orders.allOrders().filter((o) => o.imported).length, 4);

  // A sale the shop already has for the same phone, day and total: pointed out, not refused.
  const twin = imp.reviewImport([row(9, { ref: 'B-1', quantity: '2', delivery: '20', item: 'Other words', unitPrice: '270' })]);
  assert.equal(twin.orders[0].totalFils, 56000);
  assert.equal(twin.orders[0].issues.length, 0, 'another past order is not the shop’s own order');

  // Undo: the untouched orders go; one changed since stays.
  const batches = imp.listImportBatches();
  assert.equal(batches.length, 2);
  const first = batches.find((x) => x.batch === r.batch)!;
  assert.equal(first.orders, 3);
  assert.equal(first.totalFils, 81000);
  assert.equal(first.from, '2026-01-02');
  assert.equal(first.to, '2026-03-14');
  assert.equal(first.touched, 0);
  getDb().prepare('INSERT INTO order_events (order_id, at, actor, event) VALUES (?, ?, ?, ?)').run(b.id, new Date().toISOString(), OWNER, 'status_changed');
  assert.equal(imp.listImportBatches().find((x) => x.batch === r.batch)!.touched, 1);
  assert.deepEqual(imp.undoImportBatch(r.batch, OWNER), { removed: 2, kept: 1 });
  assert.deepEqual(imp.undoImportBatch(r.batch, OWNER), { removed: 0, kept: 1 }, 'asked again: nothing more');
  assert.equal(orders.getOrder(a.id), undefined);
  assert.ok(orders.getOrder(b.id));
  assert.equal(status(() => imp.undoImportBatch('imp-20260101-0000000000', OWNER)), 404);
  assert.equal(status(() => imp.undoImportBatch('x', OWNER)), 400);
  assert.equal(buildReport('2026-03-01', '2026-03-31').sales.grossFils, 25000, 'only the second import’s order is left in March');
  // After an undo the corrected sheet goes in again.
  assert.equal(imp.reviewImport(rows).summary.toImport, 2);
});
