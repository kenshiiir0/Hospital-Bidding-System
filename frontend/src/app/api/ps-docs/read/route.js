import { hasCronSecret } from '@/lib/auth';
import { readTendersNow } from '@/lib/readNow.mjs';

// OCR of a scanned file can take a few minutes
export const maxDuration = 300;

// "Read these PS-PhilGEPS tenders now" (lib/readNow.mjs): POST { refs: ["148258", ...] } with "Authorization: Bearer
// <CRON_SECRET>". For tenders named one by one, open or closed: their kept files are read; with none kept they are
// downloaded again from PS-PhilGEPS and kept. Nothing is deleted. Answers with what was read, line by line.
export async function POST(request) {
  if (!hasCronSecret(request)) return Response.json({ ok: false }, { status: 401 });
  let refs;
  let text;
  let pages;
  let file;
  let textOnly;
  try {
    ({ refs, text, pages, file, textOnly } = await request.json());
  } catch {
    refs = null;
  }
  if (!Array.isArray(refs) || !refs.length || refs.length > 20 || !refs.every((ref) => /^\d{1,9}$/.test(String(ref)))) {
    return Response.json({ ok: false, error: 'Send { "refs": ["148258", ...] }: 1 to 20 notice numbers.' }, { status: 400 });
  }
  try {
    // text: true (around our products), 'full' (every line) or { find: 'pattern', reach } (around matching lines);
    // pages: [72, 73] and file: part of a file's name choose the pages; textOnly: the text alone, nothing read again
    const withText = text === 'full' || text === true ? text : text && typeof text.find === 'string' ? { find: text.find, reach: Number(text.reach) } : false;
    const wanted = Array.isArray(pages) ? pages.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 40) : null;
    return Response.json({ ok: true, tenders: await readTendersNow(refs.map(String), { withText, pages: wanted, file: typeof file === 'string' ? file.slice(0, 120) : null, textOnly: textOnly === true }) });
  } catch (e) {
    return Response.json({ ok: false, error: e.message }, { status: 500 });
  }
}
