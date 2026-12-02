// "Read these PS-PhilGEPS tenders now" (app/api/ps-docs/read, CRON_SECRET): for tenders named one by one, open or
// closed. User, 2026-12-01: "Read those 5 tenders now and complete the data. Do not remove the files attached or the
// data" — closed Screened tenders showed their molecules' names only: two had never been read (November's download
// budget) and three had no files left here (they closed before the move to another database on 2026-11-03, and only
// tenders still on PS-PhilGEPS's open lists get their files downloaded again).
// For each tender:
// 1. its files kept here (ps-documents/<ref>/) are used;
// 2. with none kept, its notice page on PS-PhilGEPS is opened with the saved session and its documents are
//    downloaded again and KEPT (psSync.mjs readNotice, as a Sync does) — never while a Sync runs;
// 3. the files are read (psDocs.mjs readDocuments) and the reading saved, a failed one never over one that read
//    files.
// Nothing is deleted: no file, no reading, no Screened entry. Returns what was read, line by line, so the caller sees it.
import { admin, Session, STALE_RUN_MS, readNotice } from './psSync.mjs';
import { RULES_VERSION, documentPages, documentsKey, loadMatcher, readDocuments } from './psDocs.mjs';

const BUCKET = 'ps-documents';

async function syncRunning(supabase) {
  const { data } = await supabase.from('ps_sync_status').select('status, started_at').eq('id', 'latest').maybeSingle();
  return data?.status === 'running' && Date.now() - new Date(data.started_at).getTime() < STALE_RUN_MS;
}

const keptFiles = async (supabase, ref) => {
  const { data: listed } = await supabase.storage.from(BUCKET).list(ref);
  return (listed || []).filter((f) => f.id && !f.name.startsWith('_')).map((f) => ({ name: f.name, path: `${ref}/${f.name}`, size: f.metadata?.size ?? null }));
};

const line = (i) => ({
  products: i.our_products,
  quantity: i.quantity ?? null,
  unit: i.unit || null,
  unit_price: i.unit_price ?? null,
  total: i.total ?? null,
  ...(i.no_abc && { no_abc: true }),
  ...(i.computed && { computed: i.computed }),
  written: String(i.written || i.line || '').slice(0, 160),
  source: i.source,
});

// The files' text for checking a reading by hand (withText): true = the lines around every mention of our products;
// 'full' = every line; { find } = the lines around the lines matching that pattern. pages: [numbers] and file: part
// of a file's name choose what comes back (a long scan has more pages than one answer should carry).
const TEXT_PAGES = 14;
const TEXT_LINES = 3000;
async function filesText(supabase, documents, names, { withText, pages: wanted, file }) {
  const out = [];
  const first = (name) => new RegExp(name.split(/\s+/)[0].slice(0, 6).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  let find = null;
  if (withText?.find) {
    try {
      find = new RegExp(String(withText.find).slice(0, 200), 'i');
    } catch {
      find = null;
    }
  }
  const hit = (l) => (find ? find.test(l) : names.some((name) => first(name).test(l)));
  const reach = withText?.reach >= 0 && withText.reach <= 60 ? withText.reach : 8;
  for (const doc of documents) {
    if (file && !doc.name.toLowerCase().includes(String(file).toLowerCase())) continue;
    const { pages } = await documentPages(supabase, BUCKET, doc).catch(() => ({ pages: [] }));
    pages.forEach((page, p) => {
      if (wanted?.length && !wanted.includes(p + 1)) return;
      const keep = new Set(withText === 'full' ? page.lines.keys() : []);
      if (withText !== 'full') {
        page.lines.forEach((l, n) => {
          if (hit(l)) for (let k = Math.max(0, n - reach); k <= Math.min(page.lines.length - 1, n + reach); k++) keep.add(k);
        });
      }
      if (keep.size && (wanted?.length || out.length < TEXT_PAGES)) out.push({ file: doc.name, page: p + 1, of: pages.length, lines: [...keep].sort((a, b) => a - b).map((k) => `${k}: ${page.lines[k]}`).slice(0, TEXT_LINES) });
    });
  }
  return out;
}

/** refs: notice numbers. Returns one entry per tender: { ref, files_kept, fetched, status, accuracy, one_lot, lines,
 * set_aside, error ... }. Stops starting new tenders after maxMs (the rest come back as { ref, left: true }).
 * textOnly: the files' text alone, nothing read again and nothing saved. */
export async function readTendersNow(refs, { maxMs = 240000, withText = false, pages = null, file = null, textOnly = false } = {}) {
  const started = Date.now();
  const supabase = admin();
  const matchProducts = await loadMatcher(supabase);
  let session = null;
  let savedPrint = null;
  const out = [];
  for (const ref of refs) {
    if (Date.now() - started > maxMs) {
      out.push({ ref, left: true });
      continue;
    }
    const entry = { ref };
    try {
      let documents = await keptFiles(supabase, ref);
      entry.files_kept = documents.length;
      if (!documents.length) {
        // From PS-PhilGEPS itself: the notice page still lists a closed tender's documents
        if (await syncRunning(supabase)) {
          out.push({ ...entry, skipped: 'a Sync is running: ask again when it is done' });
          continue;
        }
        if (!session) {
          const { data } = await supabase.from('ps_philgeps_session').select('cookies').eq('id', 'current').maybeSingle();
          if (!data?.cookies?.length) throw new Error('PS-PhilGEPS is not connected (no saved session), so its files cannot be downloaded again.');
          session = new Session(data.cookies);
          savedPrint = session.fingerprint();
        }
        const notice = await readNotice(session, supabase, ref, matchProducts);
        if (session.fingerprint() !== savedPrint) {
          await supabase.from('ps_philgeps_session').update({ cookies: session.cookies() }).eq('id', 'current');
          savedPrint = session.fingerprint();
        }
        documents = (notice.documents || []).filter((d) => d.path && !d.removed).map(({ name, path, size }) => ({ name, path, size }));
        Object.assign(entry, { fetched: documents.length, lot_type: notice.lot_type ?? null, notice_lines: notice.matched_items || [], notice_errors: notice.errors || [] });
      }
      entry.files = documents.map((d) => d.name);
      if (!documents.length) {
        out.push({ ...entry, status: 'no files', error: 'No files are kept here and the notice page gave none.' });
        continue;
      }
      if (textOnly) {
        entry.text = await filesText(supabase, documents, [], { withText: withText || 'full', pages, file });
        out.push(entry);
        continue;
      }
      const notice = { documents };
      const outcome = await readDocuments(supabase, BUCKET, documents, matchProducts, { ocrUntil: started + maxMs }).catch((e) => ({ status: 'failed', error: e.message }));
      const { data: before } = await supabase.from('ps_tender_analysis').select('documents_read').eq('ref', ref).maybeSingle();
      const kept = outcome.status === 'failed' && before?.documents_read;
      if (!kept) {
        await supabase.from('ps_tender_analysis').upsert({
          ref,
          status: outcome.status,
          result: outcome.result || null,
          documents_read: outcome.read || null,
          documents_key: outcome.status === 'failed' ? null : documentsKey(notice, matchProducts.key),
          error: outcome.error || null,
          model: RULES_VERSION,
          analyzed_at: new Date().toISOString(),
        });
      }
      Object.assign(entry, {
        status: outcome.status,
        ...(kept && { kept_earlier_reading: true }),
        error: outcome.error || null,
        accuracy: outcome.result?.accuracy?.percent ?? null,
        one_lot: outcome.result?.package ?? null,
        read: (outcome.read || []).map((d) => `${d.kind}${d.ocr_pages ? ` (OCR ${d.ocr_pages} p)` : ''}`),
        lines: (outcome.result?.items || []).map(line),
        set_aside: (outcome.result?.outside_table || []).filter((o) => o.why).map((o) => ({ products: o.our_products, why: o.why, written: String(o.line).slice(0, 120), source: o.source })),
        // Lines naming our products that are no table row (specification text, a list): shown, never counted
        mentions: (outcome.result?.outside_table || []).filter((o) => !o.why).slice(0, 60).map((o) => ({ products: o.our_products, written: String(o.line).slice(0, 120), source: o.source })),
        rules: RULES_VERSION,
      });
      // For checking a reading by hand: the files' text (filesText above)
      if (withText) {
        const names = [...new Set((outcome.result?.outside_table || []).flatMap((o) => o.our_products || []).concat((outcome.result?.items || []).flatMap((i) => i.our_products || [])))];
        entry.text = await filesText(supabase, documents, names, { withText, pages, file });
      }
    } catch (e) {
      entry.error = e.message;
    }
    out.push(entry);
  }
  return out;
}
