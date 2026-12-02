import { hasCronSecret } from '@/lib/auth';
import { serverDb } from '@/lib/db/index.mjs';
import { suspiciousTenders } from '@/lib/suspicious.mjs';

export const dynamic = 'force-dynamic';

// Suspicious tenders (lib/suspicious.mjs): GET with "Authorization: Bearer <CRON_SECRET>". Read-only: open tenders of
// ours, both portals, Screened first, with no files, no clear reading or incomplete lines.
export async function GET(request) {
  if (!hasCronSecret(request)) return Response.json({ ok: false }, { status: 401 });
  try {
    return Response.json({ ok: true, ...(await suspiciousTenders(serverDb())) });
  } catch (e) {
    return Response.json({ ok: false, error: e.message }, { status: 500 });
  }
}
