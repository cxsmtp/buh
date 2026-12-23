import { requireAdmin } from '@/lib/server/guard';
import { toCsv } from '@/lib/server/csv';
import { assertSameOrigin, handleRouteError, HttpError, json } from '@/lib/server/http';
import { ordersOfMonth } from '@/lib/server/orders';

const PARAMS = ['month', 'format'];
const STATUS: Record<string, string> = { pending_payment: 'Waiting for payment', pending_confirmation: 'To confirm', confirmed: 'Confirmed', dispatched: 'Dispatched', out_for_delivery: 'Out for delivery', delivered: 'Delivered', cancelled: 'Cancelled' };
const aed = (fils: number) => (fils / 100).toFixed(2);

/**
 * Orders → By month: ?month=YYYY-MM (the newest month with orders when left out) gives the month's
 * orders and totals; &format=csv downloads the same list for Excel. The owner only; reads only.
 */
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    const params = new URL(req.url).searchParams;
    for (const k of params.keys()) if (!PARAMS.includes(k)) throw new HttpError(400, 'That is not known.');
    const month = params.get('month') ?? undefined;
    const format = params.get('format') ?? 'json';
    if (format !== 'json' && format !== 'csv') throw new HttpError(400, 'That format is not known.');
    const view = ordersOfMonth(month);
    if (format === 'json') return json(view);
    // A download a link starts: only from the shop's own pages.
    assertSameOrigin(req);
    const csv = toCsv(
      ['Order', 'Date', 'Customer', 'Phone', 'Emirate', 'Items', 'Total (AED)', 'Counts in sales (AED)', 'Paid with', 'Paid', 'Status', 'Delivered on', 'Courier', 'AWB', 'Past order'],
      view.rows.map((r) => [r.id, r.date, r.name, r.phone, r.emirate, r.items, aed(r.totalFils), aed(r.saleFils), r.paidWith, r.paid ? 'yes' : 'no', STATUS[r.status] ?? r.status, r.deliveredOn, r.carrier, r.awb, r.past ? 'yes' : ''])
    );
    return new Response(csv, {
      status: 200,
      headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="orders-${view.month}.csv"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
    });
  } catch (err) {
    return handleRouteError(err, 'admin/orders/monthly');
  }
}
