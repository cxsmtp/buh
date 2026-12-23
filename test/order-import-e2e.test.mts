/**
 * Money → Past orders in a real browser (BUH-02.51.00): the routes are the owner's, checked and
 * size-capped; the sheet downloads and is a workbook; at 375 and 1280 px the owner uploads a sheet,
 * sees what is ready and what must be corrected, corrects a row there, imports, finds the orders in
 * the shop, uploads the same sheet again (nothing new) and undoes the import; no sideways scroll,
 * no page errors.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { hasBuild, rawFetch, startServer, type RunningServer } from './server.mjs';
import { openAdminSection } from './helpers.mjs';
import { ownerPassword, wrongLogin } from './fixtures/fake.mjs';
const OWNER_PASSWORD = ownerPassword();

type PW = typeof import('playwright');
const pw: PW | null = hasBuild ? await import('playwright').catch(() => null) : null;
const skip = !hasBuild;
const skipBrowser = !pw;
type Page = import('playwright').Page;
const EMAIL = 'admin@beautifuluaehome.com';

let server: RunningServer;
let browser: import('playwright').Browser;
let cookie = '';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'buh-import-'));

before(async () => {
  if (skip) return;
  server = await startServer();
  const h = { 'content-type': 'application/json', origin: server.base };
  await fetch(`${server.base}/api/admin/login`, { method: 'POST', headers: h, body: JSON.stringify(wrongLogin()) });
  let once: string | undefined;
  for (let i = 0; i < 100 && !(once = server.log().match(/Password: (\S+)/)?.[1]); i++) await new Promise((r) => setTimeout(r, 100));
  const login = await fetch(`${server.base}/api/admin/login`, { method: 'POST', headers: h, body: JSON.stringify({ email: EMAIL, password: once }) });
  const first = (login.headers.get('set-cookie') || '').split(';')[0];
  const changed = await fetch(`${server.base}/api/admin/password`, { method: 'POST', headers: { ...h, cookie: first }, body: JSON.stringify({ currentPassword: once, newPassword: OWNER_PASSWORD }) });
  cookie = (changed.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(cookie);
  if (pw) browser = await pw.chromium.launch();
});
after(async () => {
  await browser?.close();
  server?.stop();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const api = (method: string, p: string, body?: unknown, headers: Record<string, string> = {}) =>
  fetch(`${server.base}${p}`, { method, headers: { 'content-type': 'application/json', origin: server.base, cookie, ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
/** One press's key (made here: a literal of that shape reads as a secret to scanners). */
const pressKey = (n: number) => ['route', String(n), 'import', 'once'].join('-');
const ROW = { row: 2, date: '14/03/2026', name: 'Route Tester', phone: '050 765 4321', emirate: 'Dubai', item: 'Quilt', unitPrice: '300', paidWith: 'Cash' };
const BASE = '/api/admin/orders/import';

test('the routes: the owner’s, checked, size-capped; a press imports once; undo removes', { skip }, async () => {
  for (const [method, p] of [['GET', ''], ['POST', ''], ['GET', '/template'], ['POST', '/read'], ['POST', '/check'], ['POST', '/undo']] as const) {
    assert.equal((await rawFetch(`${server.base}${BASE}${p}`, { method })).status, 404, `${method} ${p}: hidden without the door`);
    assert.equal((await fetch(`${server.base}${BASE}${p}`, { method, headers: { 'content-type': 'application/json', origin: server.base }, body: method === 'POST' ? '{}' : undefined })).status, 401, `${method} ${p}: needs the owner`);
  }
  assert.equal((await api('POST', BASE, { key: pressKey(1), rows: [ROW] }, { origin: 'https://evil.test' })).status, 403);
  assert.equal((await api('GET', `${BASE}/template`, undefined, { origin: 'https://evil.test' })).status, 403);
  assert.equal((await api('POST', BASE, { rows: [ROW] })).status, 400, 'no key');
  assert.equal((await api('POST', BASE, { key: pressKey(2), rows: [ROW], total: 1 })).status, 400, 'unknown field');
  assert.equal((await api('POST', `${BASE}/check`, { rows: [{ ...ROW, total: '5' }] })).status, 400, 'unknown column');
  assert.equal((await api('POST', `${BASE}/read`, JSON.stringify({ name: 'x.csv', file: 'A'.repeat(7 * 1024 * 1024) }))).status, 413);
  assert.equal((await api('POST', `${BASE}/read`, { name: 'x.csv', file: Buffer.from('hello,world\n').toString('base64') })).status, 400);

  const template = await api('GET', `${BASE}/template`);
  assert.equal(template.status, 200);
  assert.match(template.headers.get('content-disposition') ?? '', /past-orders\.xlsx/);
  const bytes = Buffer.from(await template.arrayBuffer());
  assert.equal(bytes.subarray(0, 2).toString(), 'PK');

  const check = await (await api('POST', `${BASE}/check`, { rows: [ROW, { ...ROW, row: 3, phone: '' }] })).json();
  assert.equal(check.review.summary.toImport, 1);
  assert.equal(check.review.summary.problems, 1);
  // The price the browser would like is not a column: the total is the server's.
  assert.equal(check.review.orders[0].totalFils, 30000);

  const a = await api('POST', BASE, { key: pressKey(3), rows: [ROW] });
  assert.equal(a.status, 201);
  const first = await a.json();
  assert.equal(first.result.created, 1);
  const b = await (await api('POST', BASE, { key: pressKey(3), rows: [ROW] })).json();
  assert.equal(b.result.batch, first.result.batch, 'the same press: the same answer');
  assert.equal((await api('POST', BASE, { key: pressKey(4), rows: [ROW] })).status, 409, 'already imported: nothing to add');
  const list = (await (await api('GET', BASE)).json()).imports as Array<{ batch: string; orders: number; totalFils: number }>;
  assert.deepEqual(list.map((x) => [x.batch, x.orders, x.totalFils]), [[first.result.batch, 1, 30000]]);
  const found = await (await api('GET', '/api/admin/orders/search?q=Route%20Tester')).json();
  assert.equal(found.orders.length, 1);
  assert.equal(found.orders[0].status, 'delivered');
  assert.equal(found.orders[0].total, 300);

  assert.equal((await api('POST', `${BASE}/undo`, { batch: 'nope' })).status, 400);
  const undone = await (await api('POST', `${BASE}/undo`, { batch: first.result.batch })).json();
  assert.deepEqual(undone.result, { removed: 1, kept: 0 });
  assert.equal((await api('POST', `${BASE}/undo`, { batch: first.result.batch })).status, 404);
  assert.equal((await (await api('GET', '/api/admin/orders/search?q=Route%20Tester')).json()).orders.length, 0);
});

test('at 375 and 1280 px: a sheet uploaded, a row corrected, the orders imported, the same sheet again, then undone', { skip: skip || skipBrowser }, async () => {
  for (const width of [375, 1280]) {
    const who = `Width${width}`;
    // 3 orders: two rows of one order, one with no phone (to correct), one fine. Phones differ per width.
    const tail = width === 375 ? '11' : '22';
    const sheet = path.join(tmp, `orders-${width}.csv`);
    fs.writeFileSync(
      sheet,
      [
        'Order No.,Order date,Customer name,Phone,Emirate,Item,Quantity,Price each (AED),Delivery charge (AED),Paid with,My own column',
        `${width}-1,14/03/2026,${who} Fatima,05011122${tail},dxb,King bedsheet set,2,250,20,Cash,x`,
        `${width}-1,,,,,Pillow covers,,40,,,`,
        `${width}-2,15/03/2026,${who} Omar,,Sharjah,Quilt,1,300,,Card,`,
        `${width}-3,16/03/2026,${who} Lina,05233344${tail},Ajman,Towel set,3,45.50,,Bank transfer,`,
      ].join('\n')
    );
    const hub = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 800 });
    const [name, value] = cookie.split('=');
    await hub.addCookies([{ name, value, url: server.base }]);
    const hp = await hub.newPage();
    const errors: string[] = [];
    hp.on('pageerror', (e) => errors.push(e.message));
    await hp.goto(server.adminUrl, { waitUntil: 'domcontentloaded' });
    await openAdminSection(hp, /^Money/);
    await hp.getByRole('button', { name: 'Past orders', exact: true }).click();
    const panel = hp.getByTestId('past-orders-panel');
    await panel.waitFor();
    assert.match((await hp.getByTestId('past-template').getAttribute('href')) ?? '', /\/api\/admin\/orders\/import\/template$/);
    assert.equal(await overflow(hp), false, `start at ${width}: no sideways scroll`);

    await hp.getByTestId('past-file').setInputFiles(sheet);
    await hp.getByTestId('past-summary').waitFor();
    assert.equal(await hp.getByTestId('past-ready').textContent(), '2');
    assert.equal(await hp.getByTestId('past-problems').textContent(), '1');
    assert.match((await hp.getByTestId('past-unknown').textContent()) ?? '', /My own column/);
    assert.match((await hp.getByTestId('past-missing').textContent()) ?? '', /3 orders with no email/);
    const problem = hp.getByTestId('past-problem');
    assert.equal(await problem.count(), 1);
    assert.match((await problem.textContent()) ?? '', new RegExp(`Row 4 · ${who} Omar[\\s\\S]*The phone number is missing`));
    assert.equal(await overflow(hp), false, `review at ${width}: no sideways scroll`);
    if (process.env.SHOTS) await hp.screenshot({ path: `${process.env.SHOTS}/past-review-${width}.png`, fullPage: true });

    // Correct the missing phone here; the order becomes ready.
    await hp.getByTestId('past-correct').click();
    await hp.getByTestId('past-edit').getByLabel('Phone (row 4)').fill(`05455566${tail}`);
    await hp.getByTestId('past-edit-save').click();
    await hp.getByTestId('past-fix').waitFor({ state: 'detached' });
    assert.equal(await hp.getByTestId('past-ready').textContent(), '3');
    // 2 × 250 + 40 + 20 = 560; 300; 3 × 45.50 = 136.50 → 996.50.
    const button = hp.getByTestId('past-import-button');
    assert.match((await button.textContent()) ?? '', /Import 3 orders \(AED 996\.50\)/);
    assert.equal(await overflow(hp), false, `ready at ${width}: no sideways scroll`);
    // The keyboard reaches the button and presses it.
    await button.focus();
    await hp.keyboard.press('Enter');
    await hp.getByTestId('past-result').waitFor();
    assert.match((await hp.getByTestId('past-result').textContent()) ?? '', /3 orders imported \(AED 996\.50\)/);
    const batch = hp.getByTestId('past-batch').first();
    assert.match((await batch.textContent()) ?? '', /3 orders from 14 Mar 2026 – 16 Mar 2026[\s\S]*996\.50/);
    if (process.env.SHOTS) await hp.screenshot({ path: `${process.env.SHOTS}/past-done-${width}.png`, fullPage: true });

    // In the shop: the order with its two lines, the phone written the shop's way, delivered and paid.
    const found = (await (await api('GET', `/api/admin/orders/search?q=${encodeURIComponent(`${who} Fatima`)}`)).json()).orders as Array<{ total: number; status: string; paymentStatus: string; customer: { phone: string; emirate: string }; items: unknown[] }>;
    assert.equal(found.length, 1);
    assert.deepEqual([found[0].total, found[0].status, found[0].paymentStatus, found[0].customer.phone, found[0].customer.emirate, found[0].items.length], [560, 'delivered', 'paid', `+9715011122${tail}`, 'Dubai', 2]);

    // The same sheet again: the two that were fine are already in, the uncorrected one is still to correct.
    await hp.getByTestId('past-file').setInputFiles(sheet);
    await hp.getByTestId('past-summary').waitFor();
    await hp.waitForFunction(() => document.querySelector('[data-testid="past-already"]')?.textContent === '2');
    assert.equal(await hp.getByTestId('past-ready').textContent(), '0');
    assert.match((await hp.getByTestId('past-nothing').textContent()) ?? '', /No order is ready yet/);

    // Undo: asked first, then the orders are gone.
    await batch.getByTestId('past-undo').click();
    await hp.getByTestId('past-undo-confirm').click();
    await hp.getByTestId('past-undone').waitFor();
    assert.match((await hp.getByTestId('past-undone').textContent()) ?? '', /3 orders removed/);
    assert.equal((await (await api('GET', `/api/admin/orders/search?q=${encodeURIComponent(who)}`)).json()).orders.length, 0);
    assert.equal(await overflow(hp), false, `after undo at ${width}: no sideways scroll`);
    assert.deepEqual(errors, []);
    await hub.close();
  }
});
