// Puts back the tenders that were taken out of Screened Tenders for being bought as one lot (lib/screenedLots.mjs,
// 2026-11-26 to 2026-12-01), both portals. User, 2026-12-01: "Please bring back it all back and not hide here in
// general" — the website lists most medicine tenders as Single Lot, itemised ones too, and the team bids on them
// (PS 142036: 25 priced rows of ours, about ₱1.44 M).
// Every removal was written to the History (activity_log, event 'screened', details.removed: which tender and why);
// those are read back here and screened again, as "Add to Screened" would save them now. Run on the server by the
// keep-alive, once per start; a tender already screened is left as it is, and one put back and then removed by hand
// is not put back again (the restore is written to the History too, and only removals after it would count).
// Server only (the export shapes come from lib/opportunityWorkbook.js).
import { philgepsTender, psRefOf, psTender } from './opportunityWorkbook';

let done = false;

/** Returns the tenders put back: [{ source, ref, title }]. Never throws. */
export async function restoreScreenedLots(db) {
  if (done || !db) return [];
  done = true;
  try {
    const { data: log, error } = await db.from('activity_log').select('created_at, details').eq('event', 'screened').order('created_at', { ascending: true });
    if (error) throw new Error(error.message);
    // The removals since the last restore (a restore entry clears what came before it)
    const removed = new Map();
    for (const entry of log || []) {
      if (entry.details?.restored) removed.clear();
      for (const lot of entry.details?.removed || []) removed.set(`${lot.source}|${lot.ref}`, lot);
    }
    if (!removed.size) return [];
    const { data: screened } = await db.from('screened_tenders').select('source, ref');
    const have = new Set((screened || []).map((s) => `${s.source}|${s.ref}`));
    const todo = [...removed.values()].filter((lot) => !have.has(`${lot.source}|${lot.ref}`));

    const rows = [];
    const ps = todo.filter((lot) => lot.source === 'ps');
    if (ps.length) {
      const { data: snapshot } = await db.from('ps_philgeps_snapshot').select('lists, notices').eq('id', 'latest').maybeSingle();
      const list = snapshot?.lists?.bidMatch;
      const byRef = new Map((list?.rows || []).map((row) => [psRefOf(row), row]));
      const { data: readings } = await db.from('ps_tender_analysis').select('ref, status, result').in('ref', ps.map((lot) => String(lot.ref)));
      const readingOf = new Map((readings || []).map((r) => [String(r.ref), r]));
      for (const lot of ps) {
        const ref = String(lot.ref);
        const row = byRef.get(ref);
        const notice = snapshot?.notices?.[ref];
        const reading = readingOf.get(ref);
        const products = [...new Set([...(notice?.matched || []), ...(reading?.result?.items || []).flatMap((i) => i.our_products || [])])];
        // (a tender no longer in the list keeps its place with what is known: its number and title)
        const tender = row ? psTender(row, list.headers, notice, reading) : { ref, solicitationNo: 'Merchant', hospital: '', molecules: [] };
        const title = row?.cells?.[list.headers.indexOf('Notice Title')] || lot.title || '';
        rows.push({ source: 'ps', ref, title, tender: { ...tender, products }, added_by: 'put back (one-lot rule undone)' });
      }
    }
    const old = todo.filter((lot) => lot.source !== 'ps');
    if (old.length) {
      const { data: bids } = await db.from('philgeps_opportunities').select('*').in('ref_no', old.map((lot) => String(lot.ref)));
      const bidOf = new Map((bids || []).map((bid) => [String(bid.ref_no), bid]));
      for (const lot of old) {
        const bid = bidOf.get(String(lot.ref));
        if (!bid) continue;
        rows.push({ source: lot.source, ref: String(lot.ref), title: bid.title || lot.title || '', tender: { ...philgepsTender(bid), products: bid.matched_molecules || [] }, added_by: 'put back (one-lot rule undone)' });
      }
    }

    const restored = [];
    for (const row of rows) {
      const { error: failed } = await db.from('screened_tenders').insert(row);
      if (!failed) restored.push({ source: row.source, ref: row.ref, title: row.title });
    }
    // Written also when nothing was left to put back, so the removals before it are settled
    await db.from('activity_log').insert({
      event: 'screened',
      status: 'success',
      trigger: 'schedule',
      summary: restored.length
        ? `${restored.length} tender${restored.length === 1 ? '' : 's'} put back in Screened Tenders (the one-lot rule was undone): ${restored.map((r) => r.ref).join(', ')}`
        : 'Screened Tenders: nothing left to put back (the one-lot rule was undone)',
      details: { restored, started_by: null },
    });
    return restored;
  } catch (e) {
    // tried again at the next start
    done = false;
    console.error(`[screened] putting the one-lot tenders back failed: ${e.message}`);
    return [];
  }
}
