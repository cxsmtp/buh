import { readImportFile, reviewImport } from '@/lib/server/orderImport';
import { enforceLimit, requireAdmin } from '@/lib/server/guard';
import { allowFields, handleRouteError, json, readJsonBody } from '@/lib/server/http';

/**
 * Read an uploaded sheet: { name, file } (an .xlsx or .csv file, base64, at most 4 MB) → its rows
 * and what the check says about them. Nothing is saved.
 */
export async function POST(req: Request) {
  try {
    const session = await requireAdmin(req);
    enforceLimit(`order-import-read:${session.email}`, 60, 10 * 60_000, 'Too many uploads at once. Wait a few minutes.');
    const body = await readJsonBody(req, 6 * 1024 * 1024);
    allowFields(body, ['name', 'file']);
    const { rows, unknown, found, sheet } = readImportFile(body.name, body.file);
    return json({ rows, unknown, found, sheet, review: reviewImport(rows) });
  } catch (err) {
    return handleRouteError(err, 'admin/orders/import/read');
  }
}
