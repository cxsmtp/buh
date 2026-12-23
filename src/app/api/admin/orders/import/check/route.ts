import { parseImportRows, reviewImport } from '@/lib/server/orderImport';
import { enforceLimit, requireAdmin } from '@/lib/server/guard';
import { allowFields, handleRouteError, json, readJsonBody } from '@/lib/server/http';

/** Check rows again after the owner corrected some in the hub: { rows } → the review. Nothing is saved. */
export async function POST(req: Request) {
  try {
    const session = await requireAdmin(req);
    enforceLimit(`order-import-check:${session.email}`, 300, 10 * 60_000, 'Too many checks at once. Wait a few minutes.');
    const body = await readJsonBody(req, 6 * 1024 * 1024);
    allowFields(body, ['rows']);
    return json({ review: reviewImport(parseImportRows(body.rows)) });
  } catch (err) {
    return handleRouteError(err, 'admin/orders/import/check');
  }
}
