/**
 * The shop follows a live Jeebly parcel by itself (BUH-02.52.00), in the real build: the order
 * card says so and folds the "mark" buttons away; when Jeebly says out for delivery and then
 * delivered, the order moves with no marking (on "Refresh tracking", and on the shop's own check
 * with nobody looking), the customer's Track Order agrees, and the audit log has each move. At
 * 375 and 1280 px: no sideways scroll, no page errors, the keyboard opens "More".
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { hasBuild, rawFetch, startServer, type RunningServer } from './server.mjs';
import { openAdminSection } from './helpers.mjs';
import { fake, ownerPassword, wrongLogin } from './fixtures/fake.mjs';
const OWNER_PASSWORD = ownerPassword();

type PW = typeof import('playwright');
const pw: PW | null = hasBuild ? await import('playwright').catch(() => null) : null;
const skip = !hasBuild;
const skipBrowser = !hasBuild || !pw;

let server: RunningServer;
let browser: import('playwright').Browser;
let cookie = '';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'buh-follow-'));
const SAYS = path.join(tmp, 'says.json');
const says: Record<string, string> = {};
const jeeblySays = (awb: string, status: string) => {
  says[awb] = status;
  fs.writeFileSync(SAYS, JSON.stringify(says));
};

before(async () => {
  if (skip) return;
  server = await startServer({ JEEBLY_MOCK: '1', JEEBLY_MOCK_SAYS: SAYS }, { preload: ['test/fixtures/jeebly-mock.mjs'] });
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
  fs.rmSync(tmp, { recursive: true, force: true });
});

const api = (method: string, p: string, body?: unknown) =>
  fetch(`${server.base}${p}`, { method, headers: { 'content-type': 'application/json', origin: server.base, cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
const audits = (id: string) =>
  fs
    .readdirSync(server.dataDir)
    .filter((f) => /^audit-.*\.jsonl$/.test(f))
    .flatMap((f) => fs.readFileSync(path.join(server.dataDir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { action: string; details: { orderId?: string; status?: { to: string } } }))
    .filter((e) => e.details.orderId === id && e.action === 'order.carrier_status')
    .map((e) => e.details.status!.to);

const PICKUP = { pickupPhone: '+971 50 123 4567', pickupUnit: 'Shop 4', pickupBuilding: 'Barsha Heights Tower', pickupArea: 'Al Barsha 1', pickupLandmark: 'Next to the metro', pickupAddress: 'Street 12' };
const KEYS = { sandboxApiKey: fake('SB-', 'KEY-1234567'), sandboxClientKey: 'SB-CLIENT-1234567', apiKey: fake('LIVE-', 'KEY-1234567'), clientKey: 'LIVE-CLIENT-1234567', liveBaseUrl: 'https://live.jeebly.com' };
let live = false;
async function goLive() {
  if (live) return;
  assert.equal((await api('PUT', '/api/admin/settings/courier', { settings: { jeebly: { ...PICKUP, ...KEYS } } })).status, 200);
  const check = (await (await api('POST', '/api/courier/sandbox-check', {})).json()).check;
  assert.equal(check.passed, true, JSON.stringify(check.steps));
  assert.equal((await api('POST', '/api/courier/live', { on: true })).status, 200);
  live = true;
}

let phoneN = 0;
/** A COD order through the real checkout, confirmed, booked live with Jeebly. */
async function booked(name: string): Promise<{ id: string; phone: string; awb: string }> {
  await goLive();
  const phone = `+97150880${String(++phoneN).padStart(4, '0')}`;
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
  assert.equal((await api('PATCH', `/api/admin/orders/${id}`, { status: 'confirmed', shipUnconfirmed: true })).status, 200);
  const book = await api('POST', '/api/courier/dispatch', { orderId: id, provider: 'jeebly', shipUnconfirmed: true, weightKg: 2 });
  const b = await book.json();
  assert.equal(book.status, 200, JSON.stringify(b));
  assert.equal(b.isSimulated, false);
  return { id, phone, awb: b.awbNumber as string };
}
const lookup = async (orderId: string, phone: string) =>
  (await (await rawFetch(`${server.base}/api/orders/lookup`, { method: 'POST', headers: { 'content-type': 'application/json', origin: server.base }, body: JSON.stringify({ orderId, phone }) })).json()).order as { status: string };
const statusOf = async (id: string) => ((await (await api('GET', `/api/admin/orders/search?q=${encodeURIComponent(id)}`)).json()).orders as Array<{ id: string; status: string }>).find((o) => o.id === id)?.status;

test('with nobody looking: the shop’s own check moves a parcel Jeebly picked up, and marks a delivered one delivered', { skip }, async () => {
  const a = await booked('Follow Alone');
  const b = await booked('Follow Other');
  assert.equal(await statusOf(a.id), 'confirmed');
  jeeblySays(a.awb, 'Delivered');
  jeeblySays(b.awb, 'In Transit');
  // "Check Jeebly now" in Money → Courier runs the same pass the shop runs every 15 minutes.
  const sync = await api('POST', '/api/admin/money/courier-charges', {});
  assert.equal(sync.status, 200, await sync.clone().text());
  assert.equal(await statusOf(a.id), 'delivered');
  assert.equal(await statusOf(b.id), 'dispatched');
  assert.equal((await lookup(a.id, a.phone)).status, 'delivered', 'Track Order agrees');
  assert.deepEqual(audits(a.id), ['delivered']);
  assert.deepEqual(audits(b.id), ['dispatched']);
  // Asked again: nothing new.
  await api('POST', '/api/admin/money/courier-charges', {});
  assert.deepEqual(audits(a.id), ['delivered']);
});

test('at 375 and 1280 px: the order card says the parcel is followed, folds the mark buttons away, and moves with Jeebly', { skip: skipBrowser }, async () => {
  for (const width of [375, 1280]) {
    const o = await booked(`Follow Width${width}`);
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 800 });
    const [name, value] = cookie.split('=');
    await ctx.addCookies([{ name, value, url: server.base }]);
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(server.adminUrl, { waitUntil: 'domcontentloaded' });
    await openAdminSection(page, /^Orders/);
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    const card = page.getByTestId('order-card').filter({ hasText: o.id });
    await card.waitFor();
    const note = card.getByTestId('order-followed');
    await note.waitFor();
    assert.match((await note.textContent()) ?? '', /Followed automatically\. Jeebly: booked, no news yet\. The shop marks this order dispatched and delivered by itself\./);
    // No "Mark dispatched" to press: it is folded away, and the keyboard can still reach it.
    const byHand = card.getByTestId('order-more');
    assert.equal(await byHand.getByRole('button', { name: 'Mark dispatched' }).isVisible(), false);
    await byHand.locator('summary').focus();
    await page.keyboard.press('Enter');
    await byHand.getByRole('button', { name: 'Mark dispatched' }).waitFor();
    await byHand.getByRole('button', { name: 'Handed over in person' }).waitFor();
    assert.equal(await card.getByText('Receipt / invoice').count(), 0, 'one invoice, in its own line');
    await page.keyboard.press('Enter');
    assert.equal(await overflow(), false, `followed card at ${width}: no sideways scroll`);
    if (process.env.SHOTS) await card.screenshot({ path: `${process.env.SHOTS}/followed-${width}.png` });

    jeeblySays(o.awb, 'Out for Delivery');
    await card.getByRole('button', { name: 'Refresh tracking' }).click();
    await card.getByTestId('carrier-tracking').getByText('Jeebly: Out for Delivery').waitFor();
    await note.getByText(/Jeebly: Out for Delivery \(checked /).waitFor();
    assert.equal(await statusOf(o.id), 'out_for_delivery');
    assert.equal(await overflow(), false, `out for delivery at ${width}: no sideways scroll`);

    jeeblySays(o.awb, 'Delivered');
    await card.getByRole('button', { name: 'Refresh tracking' }).click();
    // Delivered: nothing left to follow or mark.
    await note.waitFor({ state: 'detached' });
    assert.equal(await statusOf(o.id), 'delivered');
    assert.equal((await lookup(o.id, o.phone)).status, 'delivered');
    assert.deepEqual(audits(o.id), ['out_for_delivery', 'delivered']);
    assert.equal(await overflow(), false, `delivered at ${width}: no sideways scroll`);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});
