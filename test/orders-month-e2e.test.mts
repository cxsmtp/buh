/**
 * Orders → By month in a real browser (BUH-02.52.00): the route is the owner's and checked; a
 * delivered order gets its invoice from the shop itself; at 375 and 1280 px the month shows its
 * totals and every order, the filters work, an order number opens that order's card, and the
 * download is a CSV; no sideways scroll, no page errors, keyboard works.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { hasBuild, rawFetch, startServer, type RunningServer } from './server.mjs';
import { openAdminSection } from './helpers.mjs';
import { ownerPassword, wrongLogin } from './fixtures/fake.mjs';
const OWNER_PASSWORD = ownerPassword();

type PW = typeof import('playwright');
const pw: PW | null = hasBuild ? await import('playwright').catch(() => null) : null;
const skip = !hasBuild;
const skipBrowser = !pw;

let server: RunningServer;
let browser: import('playwright').Browser;
let cookie = '';

before(async () => {
  if (skip) return;
  server = await startServer();
  const h = { 'content-type': 'application/json', origin: server.base };
  await fetch(`${server.base}/api/admin/login`, { method: 'POST', headers: h, body: JSON.stringify(wrongLogin()) });
  let once: string | undefined;
  for (let i = 0; i < 100 && !(once = server.log().match(/Password: (\S+)/)?.[1]); i++) await new Promise((r) => setTimeout(r, 100));
  const login = await fetch(`${server.base}/api/admin/login`, { method: 'POST', headers: h, body: JSON.stringify({ email: 'admin@beautifuluaehome.com', password: once }) });
  const first = (login.headers.get('set-cookie') || '').split(';')[0];
  const changed = await fetch(`${server.base}/api/admin/password`, { method: 'POST', headers: { ...h, cookie: first }, body: JSON.stringify({ currentPassword: once, newPassword: OWNER_PASSWORD }) });
  cookie = (changed.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(cookie);
  if (pw) browser = await pw.chromium.launch();
});
after(async () => {
  await browser?.close();
  server?.stop();
});

const api = (method: string, p: string, body?: unknown, headers: Record<string, string> = {}) =>
  fetch(`${server.base}${p}`, { method, headers: { 'content-type': 'application/json', origin: server.base, cookie, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
const MONTHLY = '/api/admin/orders/monthly';
const thisMonth = new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 7);

let phoneN = 0;
async function order(name: string, ...moves: string[]): Promise<string> {
  const phone = `+97150990${String(++phoneN).padStart(4, '0')}`;
  const products = (await (await rawFetch(`${server.base}/api/products`)).json()).products as Array<{ id: string; profiles: Array<{ id: string }> }>;
  const res = await rawFetch(`${server.base}/api/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: server.base },
    body: JSON.stringify({
      idempotencyKey: crypto.randomUUID(),
      customer: { fullName: name, phone, emirate: 'Dubai', area: 'Dubai Marina', streetAddress: 'Marina Walk', buildingVilla: 'Marina Gate 1', flatVillaNo: '1402', landmark: 'Next to the tram stop' },
      items: [{ productId: products[0].id, profileId: products[0].profiles[0].id, quantity: 1 }],
      paymentMethod: 'cod',
    }),
  });
  assert.equal(res.status, 201, await res.clone().text());
  const id = (await res.json()).order.id as string;
  for (const status of moves) {
    const r = await api('PATCH', `/api/admin/orders/${id}`, { status, shipUnconfirmed: true });
    assert.equal(r.status, 200, await r.clone().text());
  }
  return id;
}
let made: { delivered: string; open: string; cancelled: string } | undefined;
async function someOrders() {
  made ??= { delivered: await order('Month Delivered', 'confirmed', 'dispatched', 'delivered'), open: await order('Month Open', 'confirmed'), cancelled: await order('Month Cancelled', 'cancelled') };
  return made;
}

test('the route: the owner’s, checked; the month and its CSV; a delivered order has its invoice from the shop itself', { skip }, async () => {
  assert.equal((await rawFetch(`${server.base}${MONTHLY}`)).status, 404, 'hidden without the door');
  assert.equal((await fetch(`${server.base}${MONTHLY}`, { headers: { origin: server.base } })).status, 401);
  assert.equal((await api('GET', `${MONTHLY}?month=2026-13`)).status, 400);
  assert.equal((await api('GET', `${MONTHLY}?year=2026`)).status, 400);
  assert.equal((await api('GET', `${MONTHLY}?format=xml`)).status, 400);
  const o = await someOrders();
  const view = await (await api('GET', MONTHLY)).json();
  assert.equal(view.month, thisMonth);
  assert.deepEqual([view.totals.orders, view.totals.delivered, view.totals.onTheWay, view.totals.cancelled], [3, 1, 1, 1]);
  const row = (id: string) => view.rows.find((r: { id: string }) => r.id === id);
  assert.equal(view.totals.salesFils, row(o.delivered).totalFils + row(o.open).totalFils, 'the cancelled order adds nothing');
  assert.equal((await api('GET', `${MONTHLY}?month=${thisMonth}&format=csv`, undefined, { origin: 'https://evil.test' })).status, 403);
  const csv = await api('GET', `${MONTHLY}?month=${thisMonth}&format=csv`);
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-disposition') ?? '', new RegExp(`orders-${thisMonth}\\.csv`));
  const text = await csv.text();
  assert.match(text, /^\ufeff?Order,Date,Customer,/);
  assert.match(text, new RegExp(`${o.delivered},\\d{4}-\\d{2}-\\d{2},Month Delivered,.*,Delivered,`));

  // Delivered: the invoice was made by the shop (nobody pressed "Make invoice").
  let invoice: { number: string } | undefined;
  for (let i = 0; i < 50 && !invoice; i++) {
    invoice = ((await (await api('GET', `/api/admin/orders/search?q=${o.delivered}`)).json()).orders as Array<{ id: string; invoice?: { number: string } }>).find((x) => x.id === o.delivered)?.invoice;
    if (!invoice) await new Promise((r) => setTimeout(r, 100));
  }
  assert.match(invoice?.number ?? '', /^INV-\d{4}-\d{6}$/);
  assert.equal(((await (await api('GET', `/api/admin/orders/search?q=${o.open}`)).json()).orders as Array<{ invoice?: unknown }>)[0].invoice, undefined, 'not delivered: no invoice yet');
});

test('at 375 and 1280 px: By month shows the totals and every order; an order number opens its card', { skip: skip || skipBrowser }, async () => {
  const o = await someOrders();
  for (const width of [375, 1280]) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 800 });
    const [name, value] = cookie.split('=');
    await ctx.addCookies([{ name, value, url: server.base }]);
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(server.adminUrl, { waitUntil: 'domcontentloaded' });
    await openAdminSection(page, /^Orders/);
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    const tab = page.getByTestId('order-filter-month');
    await tab.focus();
    await page.keyboard.press('Enter');
    const view = page.getByTestId('orders-by-month');
    await view.waitFor();
    assert.equal(await tab.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.getByTestId('month-select').inputValue(), thisMonth);
    assert.match(((await page.getByTestId('month-totals').textContent()) ?? '').replace(/\s+/g, ' '), /Sales ?AED [\d,]+\.\d{2} ?2 orders · 2 pieces ?Delivered ?1 ?AED [\d,]+\.\d{2} ?Not delivered yet ?1 ?0 to confirm · 1 on the way ?Cancelled ?1/);
    assert.equal(await page.getByTestId('month-row').count(), 3);
    assert.equal(await page.getByTestId('order-card').first().isVisible(), false, 'the cards make way for the list');
    assert.match((await page.getByTestId('month-download').getAttribute('href')) ?? '', new RegExp(`/api/admin/orders/monthly\\?month=${thisMonth}&format=csv$`));
    assert.equal(await overflow(), false, `month at ${width}: no sideways scroll`);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/month-${width}.png`, fullPage: true });

    await page.getByTestId('month-show-delivered').click();
    assert.equal(await page.getByTestId('month-row').count(), 1);
    assert.match((await page.getByTestId('month-row').textContent()) ?? '', new RegExp(`${o.delivered}[\\s\\S]*Month Delivered[\\s\\S]*Cash on delivery[\\s\\S]*Delivered`));
    await page.getByTestId('month-show-cancelled').click();
    assert.match((await page.getByTestId('month-row').textContent()) ?? '', /Month Cancelled/);
    await page.getByTestId('month-show-all').click();

    // The order number opens that order's card (the search holds its number).
    await page.getByTestId('month-row').filter({ hasText: o.delivered }).getByRole('button', { name: o.delivered }).click();
    await view.waitFor({ state: 'detached' });
    assert.equal(await page.getByTestId('order-search').inputValue(), o.delivered);
    const card = page.getByTestId('order-card').filter({ hasText: o.delivered });
    await card.waitFor();
    // Its invoice is there already, made by the shop; no second "Receipt / invoice" button.
    await card.getByTestId('order-invoice').getByText(/Invoice INV-\d{4}-\d{6}/).waitFor();
    assert.equal(await card.getByText('Receipt / invoice').count(), 0);
    assert.equal(await overflow(), false, `card at ${width}: no sideways scroll`);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});
