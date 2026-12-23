import { commitImport, listImportBatches, parseImportRows } from '@/lib/server/orderImport';
import { enforceLimit, requireAdmin } from '@/lib/server/guard';
import { allowFields, handleRouteError, HttpError, json, readJsonBody } from '@/lib/server/http';

/** Money → Past orders: the imports made so far, newest first (the owner). */
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    return json({ imports: listImportBatches() });
  } catch (err) {
    return handleRouteError(err, 'admin/orders/import');
  }
}

/**
 * Import the ready orders of these rows: { key, rows }. The rows are checked again on the server
 * (src/lib/server/orderImport.ts commitImport); orders with something to fix are left out. The key
 * makes a retry give the first answer, and an order already imported is never made twice.
 */
export async function POST(req: Request) {
  try {
    const session = await requireAdmin(req);
    enforceLimit(`order-import:${session.email}`, 30, 10 * 60_000, 'Too many imports at once. Wait a few minutes.');
    const body = await readJsonBody(req, 6 * 1024 * 1024);
    allowFields(body, ['key', 'rows']);
    if (typeof body.key !== 'string') throw new HttpError(400, 'key is required (one per import).');
    const result = commitImport(parseImportRows(body.rows), session.email, body.key);
    return json({ result, imports: listImportBatches() }, 201);
  } catch (err) {
    return handleRouteError(err, 'admin/orders/import/save');
  }
}
