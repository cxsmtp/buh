import { listImportBatches, undoImportBatch } from '@/lib/server/orderImport';
import { requireAdmin } from '@/lib/server/guard';
import { allowFields, handleRouteError, HttpError, json, readJsonBody } from '@/lib/server/http';

/**
 * Undo an import: { batch } → its orders are removed (only those nobody has touched since).
 * The owner's; written to the audit log in the same transaction.
 */
export async function POST(req: Request) {
  try {
    const session = await requireAdmin(req);
    const body = await readJsonBody(req);
    allowFields(body, ['batch']);
    if (typeof body.batch !== 'string') throw new HttpError(400, 'batch is required.');
    const result = undoImportBatch(body.batch, session.email);
    return json({ result, imports: listImportBatches() });
  } catch (err) {
    return handleRouteError(err, 'admin/orders/import/undo');
  }
}
