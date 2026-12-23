/**
 * What a carrier's own status words mean for an order. The shop follows a parcel by these words
 * and moves the order itself (dispatched, out for delivery, delivered). Only words that plainly
 * say one of those count: anything else leaves the order as it is, and words that say something
 * went wrong (not delivered, returned, cancelled, lost) are for the owner to look at, never a
 * reason to move or cancel an order.
 */
export type CarrierStep = 'dispatched' | 'out_for_delivery' | 'delivered' | 'problem';

const tidy = (raw: string) => String(raw ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 80);

const PROBLEM = /\b(undelivered|undeliverable|not delivered|non delivery|unable|fail|failed|failure|attempt|attempted|return|returned|returning|rto|cancel|cancelled|canceled|lost|missing|damage|damaged|reject|rejected|refuse|refused|hold|held|exception|incorrect|wrong|unreachable|no answer|no response|not available|not reachable|not picked|reschedule|rescheduled)\b/;
const DELIVERED = /^(shipment |order |parcel |package |successfully )?(delivered|delivery (completed|complete|successful|done))( successfully| to (the )?(customer|consignee|recipient|receiver))?$/;
const OUT = /\b(out for delivery|on (the )?way to (the )?(customer|consignee|recipient)|with (the )?(driver|rider|courier) for delivery)\b/;
const MOVING = /\b(picked up|pickup (done|completed|complete|successful)|picked|collected|in transit|intransit|shipped|dispatched|arrived at|received at|reached|at (the )?(hub|facility|warehouse|sorting)|in ?scan|inscanned|sorted|departed|forwarded|ready for delivery|scheduled for delivery)\b/;

/** The step these words plainly say, or null (booked, pickup scheduled, words the shop does not know). */
export function carrierStep(raw: string): CarrierStep | null {
  const s = tidy(raw);
  if (!s) return null;
  if (PROBLEM.test(s)) return 'problem';
  if (DELIVERED.test(s)) return 'delivered';
  if (OUT.test(s)) return 'out_for_delivery';
  if (MOVING.test(s)) return 'dispatched';
  return null;
}

/** True when the shop follows this order's parcel itself: a real (live) Jeebly booking. */
export function followedByShop(courier: { provider?: string; awbNumber?: string; bookingState?: string; simulated?: boolean; testKind?: string; carrierEnv?: string }): boolean {
  return courier.provider === 'jeebly' && Boolean(courier.awbNumber) && courier.bookingState === 'booked' && !courier.simulated && !courier.testKind && (courier.carrierEnv ?? 'live') === 'live';
}
