/**
 * BUH-02.52.00, asked by the owner: "a monthly report and a quick view of all the orders with
 * order number and everything", and "make the invoice once it is done". The month's list and
 * totals (UAE months; a cancelled order adds nothing to sales; past orders in their own month),
 * and the invoice the shop makes by itself when an order is delivered (once; never for an order
 * that is not delivered or was brought in from a sheet).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tempDataDir } from './helpers.mjs';

tempDataDir();
const orders = await import('@/lib/server/orders');
const invoices = await import('@/lib/server/invoices');
const imp = await import('@/lib/server/orderImport');
const { listProducts } = await import('@/lib/server/products');
const { issuePhoneToken } = await import('@/lib/server/phoneToken');
const { getDb } = await import('@/lib/server/db');
const { uaeDate } = await import('@/lib/delivery');

let n = 3000;
function placed(quantity = 1): string {
  const p = listProducts()[0];
  const phone = `+97150${String(++n).padStart(7, '0')}`;
  return orders.placeOrder({
    idempotencyKey: `month-${n}-${Date.now()}-abcdefgh`,
    verificationToken: issuePhoneToken(phone),
    customer: { fullName: `Buyer ${n}`, emirate: 'Dubai', area: 'Marina', streetAddress: 's', buildingVilla: 'b', flatVillaNo: '1' },
    items: [{ productId: p.id, profileId: p.profiles[0].id, quantity }],
    paymentMethod: 'cod',
  }).order.id;
}
const move = (id: string, ...to: string[]) => to.forEach((status) => orders.updateOrderByAdmin(id, { status }, 'owner@shop.test'));
const thisMonth = uaeDate(Date.now()).slice(0, 7);

test('the month: every order with its number, the totals, cancelled not in sales; past orders in their own month; UAE months', () => {
  const delivered = placed(2);
  move(delivered, 'confirmed', 'dispatched', 'delivered');
  const onTheWay = placed();
  move(onTheWay, 'confirmed', 'dispatched');
  const waiting = placed();
  const cancelled = placed();
  move(cancelled, 'cancelled');
  const result = imp.commitImport(
    [{ row: 2, ref: 'A-7', date: '14/03/2026', name: 'fatima ali', phone: '050 111 2233', emirate: 'dxb', item: 'Quilt', quantity: '2', unitPrice: '150', paidWith: 'Cash' }],
    'owner@shop.test',
    ['month', 'test', 'once', '1'].join('-')
  );
  assert.equal(result.created, 1);

  const now = orders.ordersOfMonth();
  assert.equal(now.month, thisMonth, 'the newest month with orders');
  assert.deepEqual(now.months.map((m) => [m.month, m.orders]), [[thisMonth, 4], ['2026-03', 1]]);
  assert.deepEqual(now.rows.map((r) => r.id).sort(), [delivered, onTheWay, waiting, cancelled].sort());
  const total = (id: string) => now.rows.find((r) => r.id === id)!.totalFils;
  assert.deepEqual(now.totals, { orders: 4, delivered: 1, onTheWay: 1, waiting: 1, cancelled: 1, salesFils: total(delivered) + total(onTheWay) + total(waiting), deliveredFils: total(delivered), pieces: 4 });
  const d = now.rows.find((r) => r.id === delivered)!;
  assert.equal(d.status, 'delivered');
  assert.equal(d.deliveredOn, uaeDate(Date.now()));
  assert.match(d.items, /^2 × /);
  assert.equal(d.paidWith, 'Cash on delivery');
  assert.equal(now.rows.find((r) => r.id === cancelled)!.saleFils, 0);

  const march = orders.ordersOfMonth('2026-03');
  assert.equal(march.rows.length, 1);
  assert.deepEqual([march.rows[0].name, march.rows[0].phone, march.rows[0].date, march.rows[0].totalFils, march.rows[0].paidWith, march.rows[0].past, march.rows[0].status, march.rows[0].deliveredOn], ['Fatima Ali', '+971501112233', '2026-03-14', 30000, 'Cash', true, 'delivered', '2026-03-14']);
  assert.equal(march.totals.salesFils, 30000);

  // 31 March 21:00 UTC is 1 April in the UAE: that order is April's.
  getDb().prepare('UPDATE orders SET created_at = ? WHERE id = ?').run('2026-03-31T21:00:00.000Z', waiting);
  assert.equal(orders.ordersOfMonth('2026-03').rows.length, 1);
  assert.deepEqual(orders.ordersOfMonth('2026-04').rows.map((r) => r.id), [waiting]);
  // A month with nothing, and what is not a month.
  assert.deepEqual(orders.ordersOfMonth('2025-01').rows, []);
  for (const bad of ['2026-13', '2026-3', 'March', '1999-01', "2026-03' OR 1=1"]) assert.throws(() => orders.ordersOfMonth(bad), /Choose a month/, bad);
});

test('delivered: the shop makes the invoice itself, once; never before delivery, never for a past order', async () => {
  const id = placed();
  move(id, 'confirmed', 'dispatched');
  assert.equal(await invoices.invoiceOnDelivery(id), 'skipped', 'not delivered yet');
  assert.equal(invoices.invoiceOfOrder(id), null);
  move(id, 'delivered');
  assert.equal(await invoices.invoiceOnDelivery(id), 'made', 'made; not emailed (this customer gave no email)');
  const first = invoices.invoiceOfOrder(id)!;
  assert.match(first.number, /^INV-\d{4}-\d{6}$/);
  assert.equal(await invoices.invoiceOnDelivery(id), 'made');
  assert.equal(invoices.invoiceOfOrder(id)!.number, first.number, 'the same invoice, never a second number');
  const past = orders.ordersOfMonth('2026-03').rows[0].id;
  assert.equal(await invoices.invoiceOnDelivery(past), 'skipped');
  assert.equal(invoices.invoiceOfOrder(past), null, 'a past order uses no invoice number');
  assert.equal(await invoices.invoiceOnDelivery('BUH-NOPE-0000'), 'skipped');
});
