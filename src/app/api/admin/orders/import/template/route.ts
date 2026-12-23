import { pastOrdersTemplate } from '@/lib/server/orderImport';
import { requireAdmin } from '@/lib/server/guard';
import { assertSameOrigin, handleRouteError } from '@/lib/server/http';

/** The sheet to fill in with past orders (an Excel workbook: the Orders page and how to fill it). The owner's. */
export async function GET(req: Request) {
  try {
    await requireAdmin(req);
    // A download link in the hub (same site); refused from anywhere else.
    assertSameOrigin(req);
    const file = pastOrdersTemplate();
    return new Response(new Uint8Array(file), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Length': String(file.length),
        'Content-Disposition': 'attachment; filename="past-orders.xlsx"',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    return handleRouteError(err, 'admin/orders/import/template');
  }
}
