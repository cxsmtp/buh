/**
 * Asked by the owner: "once there is a number generated with the courier, you should auto track
 * that… once it is delivered, it should be auto marked." The shop follows a live Jeebly parcel
 * and moves the order itself: dispatched when Jeebly has it, out for delivery, delivered. Only on
 * Jeebly's own words for that tracking number, only forwards, audited before it counts, the same
 * answer twice changes nothing; words that say something went wrong flag the order for the owner
 * and never move or cancel it; a test booking is never followed.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { tempDataDir } from './helpers.mjs';
import { installJeeblyMock, REPLIES } from './fixtures/jeebly-mock.mjs';

const dir = tempDataDir();
const orders = await import('@/lib/server/orders');
const { carrierStep, followedByShop } = await import('@/lib/carrierStatus');
const { listProducts } = await import('@/lib/server/products');
const { issuePhoneToken } = await import('@/lib/server/phoneToken');
const { updateSettings } = await import('@/lib/server/settings');
const { dispatchOrder } = await import('@/lib/server/dispatch');
const charges = await import('@/lib/server/courierCharges');
const ops = await import('@/lib/server/jeeblyOps');
const { _clearAllRateLimits } = await import('@/lib/server/rateLimit');

type Call = { body: Record<string, unknown> };
type Mock = { calls: Array<{ path: string; body: Record<string, unknown> }>; restore: () => void };
let awbN = 880000;
/** What Jeebly says for each tracking number (set by the tests). */
const says = new Map<string, { last: string; at?: string }>();
const track = (call: Call) => {
  const awb = String(call.body.reference_number);
  const s = says.get(awb) ?? { last: 'Pickup Scheduled' };
  const reply = REPLIES.tracking(awb, s.last) as { status: number; body: { Tracking: { events: Array<Record<string, unknown>> } } };
  if (s.at && s.last !== 'Pickup Scheduled') reply.body.Tracking.events[0].event_date_time = s.at;
  return reply;
};
const jeebly = (): Mock => installJeeblyMock({ create: () => REPLIES.created(`JB${++awbN}`), track });
let mock: Mock = jeebly();
afterEach(() => {
  mock.restore();
  mock = jeebly();
  _clearAllRateLimits();
});

const PICKUP = { pickupPhone: '+971501112222', pickupUnit: 'Shop 4', pickupBuilding: 'Barsha Tower', pickupArea: 'Al Barsha 1', pickupLandmark: 'Near the mall', pickupEmirate: 'Dubai' };
const KEYS = { liveBaseUrl: 'https://live.jeebly.com', apiKey: 'LIVE-KEY-1', clientKey: 'LIVE-CLIENT-1', sandboxApiKey: 'SB-KEY-1', sandboxClientKey: 'SB-CLIENT-1' };
const live = (isLive: boolean) => updateSettings('courier', { jeebly: { ...PICKUP, ...KEYS, isLive } }, { liveOverride: true });
await live(true);

let n = 7000;
function placed(): string {
  const p = listProducts()[0];
  const phone = `+97150${String(++n).padStart(7, '0')}`;
  return orders.placeOrder({
    idempotencyKey: `follow-${n}-${Date.now()}-abcdefgh`,
    verificationToken: issuePhoneToken(phone),
    customer: { fullName: 'Aisha Test', emirate: 'Dubai', area: 'Marina', streetAddress: 's', buildingVilla: 'b', flatVillaNo: '1' },
    items: [{ productId: p.id, profileId: p.profiles[0].id, quantity: 1 }],
    paymentMethod: 'cod',
  }).order.id;
}
async function booked(testBooking = false): Promise<{ id: string; awb: string }> {
  const id = placed();
  const res = await dispatchOrder({ orderId: id, provider: 'jeebly', rebook: false, actor: 'owner@shop.test', weightKg: 1.4, testBooking });
  assert.equal(res.status, 200, String(res.body.message));
  return { id, awb: String(res.body.awbNumber) };
}
const audits = (id: string) =>
  fs
    .readdirSync(dir)
    .filter((f) => /^audit-.*\.jsonl$/.test(f))
    .flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { action: string; details: Record<string, unknown> }))
    .filter((e) => e.details.orderId === id && /^order\.carrier_/.test(e.action));
const ask = (id: string) => ops.jeeblyTrackingFor(orders.getOrder(id)!, { fresh: true });

test('what the carrier’s words mean: only plain ones count; trouble is never “delivered”', () => {
  for (const w of ['Delivered', 'DELIVERED', 'Shipment Delivered', 'Delivered to Customer', 'delivered_to_consignee', 'Delivery Completed', 'Successfully Delivered']) assert.equal(carrierStep(w), 'delivered', w);
  for (const w of ['Out for Delivery', 'OUT_FOR_DELIVERY', 'Out For Delivery - 2nd attempt scheduled'.replace(' - 2nd attempt scheduled', '')]) assert.equal(carrierStep(w), 'out_for_delivery', w);
  for (const w of ['Picked Up', 'Pickup Completed', 'In Transit', 'Arrived at Hub', 'Received at DXB facility', 'Shipped', 'Inscan']) assert.equal(carrierStep(w), 'dispatched', w);
  for (const w of ['Pickup Scheduled', 'Booked', 'Created', 'Pending Pickup', 'Assigned to rider', '', 'Something new']) assert.equal(carrierStep(w), null, w);
  for (const w of ['Not Delivered', 'Undelivered', 'Delivery Failed', 'Delivery Attempted', 'Returned', 'RTO Delivered', 'Return to Origin', 'Cancelled', 'Lost', 'Damaged', 'Customer Refused', 'On Hold', 'Pickup Failed', 'Delivered to wrong address', 'Out for delivery rescheduled']) {
    assert.equal(carrierStep(w), 'problem', w);
  }
  assert.equal(followedByShop({ provider: 'jeebly', awbNumber: 'JB1', bookingState: 'booked' }), true);
  for (const c of [{ provider: 'manual', awbNumber: 'X1', bookingState: 'booked' }, { provider: 'jeebly', awbNumber: 'JB1', bookingState: 'uncertain' }, { provider: 'jeebly', awbNumber: 'JB1', bookingState: 'booked', simulated: true }, { provider: 'jeebly', awbNumber: 'JB1', bookingState: 'booked', testKind: 'sandbox' }, { provider: 'jeebly', awbNumber: 'JB1', bookingState: 'booked', carrierEnv: 'sandbox' }, { provider: 'jeebly', awbNumber: '', bookingState: 'booked' }]) {
    assert.equal(followedByShop(c), false, JSON.stringify(c));
  }
});

test('a booked parcel is followed to the door: dispatched, out for delivery, delivered, each once and audited; never backwards', async () => {
  const { id, awb } = await booked();
  assert.equal(orders.getOrder(id)!.status, 'confirmed');

  // Booked, not picked up yet: nothing moves; the carrier's words are kept for the order card.
  await ask(id);
  assert.equal(orders.getOrder(id)!.status, 'confirmed');
  assert.equal(orders.getOrder(id)!.courier.carrierStatus, 'Pickup Scheduled');
  assert.deepEqual(audits(id), []);

  says.set(awb, { last: 'Picked Up' });
  await ask(id);
  assert.equal(orders.getOrder(id)!.status, 'dispatched');
  await ask(id);
  await ask(id);
  assert.deepEqual(audits(id).map((e) => [e.action, e.details.status, e.details.carrier, e.details.awb, e.details.by]), [['order.carrier_status', { from: 'confirmed', to: 'dispatched' }, 'Picked Up', awb, 'jeebly']], 'the same answer three times: one move');

  says.set(awb, { last: 'Out for Delivery' });
  await ask(id);
  assert.equal(orders.getOrder(id)!.status, 'out_for_delivery');

  // An older word arriving late never takes the order back.
  says.set(awb, { last: 'In Transit' });
  await ask(id);
  assert.equal(orders.getOrder(id)!.status, 'out_for_delivery');

  const when = new Date(Date.now() - 30_000).toISOString(); // after the booking (to the minute)
  says.set(awb, { last: 'Delivered', at: when });
  await ask(id);
  const done = orders.getOrder(id)!;
  assert.equal(done.status, 'delivered');
  assert.equal(done.courier.deliveredAt, when, "the carrier's own time of delivery");
  assert.equal(done.courier.carrierStatus, 'Delivered');
  await ask(id);
  assert.deepEqual(audits(id).map((e) => (e.details.status as { to: string }).to), ['dispatched', 'out_for_delivery', 'delivered']);
  // In the order's own history too, as the carrier's doing.
  const history = orders.orderEvents(id).filter((e: { event: string }) => e.event === 'carrier_status');
  assert.equal(history.length, 3);
  assert.equal(history[0].actor, 'jeebly');
  // Nothing follows a delivered order.
  says.set(awb, { last: 'Returned' });
  await ask(id);
  assert.equal(orders.getOrder(id)!.status, 'delivered');
  assert.equal(orders.getOrder(id)!.attention, undefined);
});

test('the shop’s own checks do it with nobody looking: one pass marks a delivered parcel delivered', async () => {
  const a = await booked();
  const b = await booked();
  says.set(a.awb, { last: 'Delivered', at: '2020-01-01T00:00:00Z' });
  says.set(b.awb, { last: 'In Transit' });
  const before = Date.now();
  await charges.syncJeeblyCharges({ max: 50, force: true });
  const done = orders.getOrder(a.id)!;
  assert.equal(done.status, 'delivered', 'straight from confirmed when Jeebly already delivered it');
  assert.ok(Date.parse(done.courier.deliveredAt!) >= before - 1000, 'a time from before the booking is not believed: now');
  assert.equal(orders.getOrder(b.id)!.status, 'dispatched');
});

test('trouble is for the owner: the order is flagged once, never moved or cancelled', async () => {
  const { id, awb } = await booked();
  says.set(awb, { last: 'Picked Up' });
  await ask(id);
  says.set(awb, { last: 'Returned to Origin' });
  await ask(id);
  await ask(id);
  const o = orders.getOrder(id)!;
  assert.equal(o.status, 'dispatched');
  assert.equal(o.attention?.kind, 'carrier_problem');
  assert.match(o.attention!.text, new RegExp(`Jeebly says “Returned to Origin” for this parcel \\(AWB ${awb}\\)\\. The order was not changed`));
  assert.equal(audits(id).filter((e) => e.action === 'order.carrier_problem').length, 1, 'once for the same words');
  // The owner handles it; a delivery after that still counts.
  orders.updateOrderByAdmin(id, { clearAttention: true }, 'owner@shop.test');
  says.set(awb, { last: 'Delivered' });
  await ask(id);
  assert.equal(orders.getOrder(id)!.status, 'delivered');
});

test('never followed: a test booking, another parcel’s answer, a cancelled order, a number for another courier', async () => {
  // A sandbox test booking: Jeebly's demo says delivered, the order stays.
  await live(false);
  const t = await booked(true);
  says.set(t.awb, { last: 'Delivered' });
  await ask(t.id);
  assert.notEqual(orders.getOrder(t.id)!.status, 'delivered');
  assert.deepEqual(audits(t.id), []);
  await live(true);

  // An answer about another tracking number changes nothing.
  const { id, awb } = await booked();
  assert.deepEqual(orders.followCarrier(id, { awb: 'JB000000', lastStatus: 'Delivered' }), {});
  assert.equal(orders.getOrder(id)!.status, 'confirmed');
  assert.deepEqual(orders.followCarrier('BUH-NOPE-0000', { awb, lastStatus: 'Delivered' }), {});

  // A cancelled order stays cancelled whatever the carrier says later.
  orders.updateOrderByAdmin(id, { status: 'cancelled' }, 'owner@shop.test');
  assert.deepEqual(orders.followCarrier(id, { awb, lastStatus: 'Delivered' }), {});
  assert.equal(orders.getOrder(id)!.status, 'cancelled');

  // A number typed in for another courier: the shop cannot ask that courier, so nothing is followed.
  const hand = placed();
  orders.updateOrderByAdmin(hand, { status: 'confirmed' }, 'owner@shop.test');
  orders.enterTracking(hand, 'owner@shop.test', { carrier: 'other', carrierName: 'Aramex', awb: 'ARX12345' });
  assert.deepEqual(orders.followCarrier(hand, { awb: 'ARX12345', lastStatus: 'Delivered' }), {});
  assert.equal(orders.getOrder(hand)!.status, 'confirmed');
});
