// Layer 1 of reading scanned documents: run hourly by GitHub Actions (.github/workflows/ocr.yml), where
// computing time is free; the deployed server (Vercel) has too little for OCR. Reads with OCR (tesseract,
// lib/ocr.mjs) every tender whose scanned documents haven't been read with OCR yet, on both sides, using the
// same readers as the server (OCR is on here because this isn't Vercel), and saves the results like they do:
// - PS-PhilGEPS: psDocs.analyzePending → ps_tender_analysis,
// - PhilGEPS: philgepsSync.readTenderDocuments → philgeps_opportunities.details.
// The OCR text is cached in Storage (_ocr/...), so a run cut short continues where it stopped.
// Needs SUPABASE_URL and SUPABASE_KEY (GitHub repository secrets). Run from frontend/: node scripts/ocr-job.mjs
// On the private server (documents on its disk, STORAGE_BACKEND=disk; lib/ocrTrigger.mjs starts it there) it first
// fetches the waiting scanned files that are not on the disk yet from PS-PhilGEPS (lib/sourceFetch.mjs), so they are
// read without downloading them out of Supabase Storage. By hand: scripts/fetch-waiting.mjs.
import { analyzePending, loadMatcher, readClosedScreened } from '../src/lib/psDocs.mjs';
import { readTenderDocuments, screenedFirst, tendersToRead } from '../src/lib/philgepsSync.mjs';
import { admin, saveOcrStatus } from '../src/lib/ocrQueue.mjs';
import { fetchWaitingFromSource } from '../src/lib/sourceFetch.mjs';

const RUN_MS = Number(process.env.OCR_RUN_MINUTES || 45) * 60 * 1000; // the workflow allows 60 minutes; OCR_RUN_MINUTES for a short test
const started = Date.now();
const supabase = admin();
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function main() {
  // The dashboard shows "Reading scanned documents" while this is set (cleared below when the run ends)
  await supabase.from('ocr_status').update({ github_running_since: new Date().toISOString() }).eq('id', 'latest');
  // Documents on this server's disk: the waiting ones not here yet are fetched from PS-PhilGEPS first (a quarter of
  // the time at most; the next run continues)
  let notices;
  if (supabase.storage?.local) {
    notices = (await supabase.from('ps_philgeps_snapshot').select('notices').eq('id', 'latest').maybeSingle()).data?.notices || {};
    const got = await fetchWaitingFromSource(supabase, notices, { maxMs: RUN_MS / 4, log });
    log('From PS-PhilGEPS:', JSON.stringify(got));
  }
  // PS-PhilGEPS: at most half the time, so PhilGEPS gets its turn too
  const ps = await analyzePending({ maxMs: RUN_MS / 2, notices, onProgress: (done, total) => log(`PS-PhilGEPS tender ${done} of ${total}`) });
  log('PS-PhilGEPS:', JSON.stringify(ps));
  // Closed Screened tenders with no complete line yet (gone from the Sync's notices, so analyzePending skips them)
  const closed = await readClosedScreened({ maxMs: RUN_MS / 8, notices, onProgress: (done, total) => log(`Closed Screened tender ${done} of ${total}`) });
  log('Closed Screened:', JSON.stringify(closed));

  // PhilGEPS: downloaded documents not read yet, or scanned and not read with OCR yet
  const matchProducts = await loadMatcher(supabase);
  // Only the tenders to read are loaded whole (tendersToRead), Screened ones first
  const unread = await screenedFirst(supabase, await tendersToRead(supabase, matchProducts.key));
  let read = 0;
  let failed = 0;
  for (const o of unread) {
    if (Date.now() - started > RUN_MS) break;
    try {
      const update = await readTenderDocuments(supabase, matchProducts, o, o.details);
      const { error: saveError } = await supabase.from('philgeps_opportunities').update(update).eq('ref_no', o.ref_no);
      if (saveError) throw new Error(saveError.message);
      read++;
    } catch (e) {
      // e.g. OCR time ran out for a long scan: the cache keeps the pages read, the next run continues
      failed++;
      log('PhilGEPS', o.ref_no, e.message);
    }
  }
  log(`PhilGEPS: read ${read}, not finished ${failed}, waiting ${unread.length - read - failed}`);
  return `PS-PhilGEPS read ${ps.read ?? 0} (closed Screened ${closed.read}), PhilGEPS read ${read}`;
}

main()
  .then(async (result) => {
    const waiting = await saveOcrStatus(supabase, { github_last_run_at: new Date().toISOString(), github_last_result: result, github_running_since: null });
    log(`Done: ${result}. Scanned documents still waiting: ${waiting.length}`);
  })
  .catch(async (e) => {
    console.error(e);
    await saveOcrStatus(supabase, { github_last_run_at: new Date().toISOString(), github_last_result: `Failed: ${e.message}`.slice(0, 300), github_running_since: null }).catch(() => {});
    process.exit(1);
  });
