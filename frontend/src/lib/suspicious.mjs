// "Suspicious" tenders (user, 2026-12-02): open tenders of ours, both portals, Screened first, that have
// 1. no files, 2. no clear reading (failed, not read yet, low accuracy), or 3. incomplete data (a line of ours
// without its quantity, or without both ABC/Unit and ABC Total; or our molecule named by the notice with no line).
// Read-only. One-lot tenders are counted apart: they are left out of Bid Match by rule (lib/packageTender.js).
import { allRows } from './allRows.mjs';
import { isPackageTender, noticeLotType, noticeOneLot } from './packageTender.js';
import { LOW_ACCURACY } from './readingAccuracy.mjs';

const complete = (i) => i.quantity != null && (i.unit_price != null || i.total != null);
const written = (i) => String(i.written || i.line || '').slice(0, 110);
const gapOf = (i) => (i.quantity == null ? 'no quantity' : 'no ABC');

/** Lines of ours that are incomplete: the reader's items plus the ones it set aside with a reason. */
function gaps(items, outside) {
  const all = [...(items || []), ...(outside || []).filter((o) => o.why).map((o) => ({ ...o, written: o.line }))];
  const ours = all.filter((i) => (i.our_products || []).length);
  return { lines: ours.length, done: ours.filter(complete).length, empty: ours.filter((i) => !complete(i)).map((i) => ({ products: i.our_products, missing: i.why || gapOf(i), line: written(i), file: i.source || null })) };
}

export async function suspiciousTenders(db) {
  const { data: screenedRows } = await db.from('screened_tenders').select('source, ref');
  const screened = new Set((screenedRows || []).map((s) => `${s.source}:${s.ref}`));
  const out = [];
  let checked = 0;
  let lots = 0;
  const add = (portal, ref, agency, isScreened, reasons, extra) => reasons.length && out.push({ portal, ref, agency: String(agency || '').slice(0, 70), screened: isScreened, reasons, ...extra });

  // PS-PhilGEPS: the notices of the last Sync and their readings
  const { data: snap } = await db.from('ps_philgeps_snapshot').select('notices').eq('id', 'latest').maybeSingle();
  const { data: readings } = await allRows(() => db.from('ps_tender_analysis').select('ref, status, error, result, documents_read').order('ref'));
  const readingOf = new Map((readings || []).map((r) => [String(r.ref), r]));
  for (const [ref, n] of Object.entries(snap?.notices || {})) {
    if (!n) continue;
    const r = readingOf.get(ref);
    const isScreened = screened.has(`ps:${ref}`);
    const g = gaps(r?.result?.items, r?.result?.outside_table);
    if (!(n.matched || []).length && !g.lines && !isScreened) continue;
    if (noticeOneLot(n) || (isPackageTender('', r?.result?.package) && noticeLotType(n) !== 'multi')) {
      lots++;
      continue;
    }
    checked++;
    const files = (n.documents || []).filter((d) => !d.removed);
    const kept = files.filter((d) => d.path);
    const reasons = [];
    if (!files.length) reasons.push('no files on the notice');
    else if (!kept.length) reasons.push(`${files.length} files listed, none downloaded`);
    else if (!r) reasons.push('files not read yet');
    else if (r.status === 'failed') reasons.push(`reading failed: ${String(r.error || '').slice(0, 120)}`);
    else if (r.status !== 'done') reasons.push(`reading ${r.status}`);
    const accuracy = r?.result?.accuracy?.percent ?? null;
    if (accuracy != null && accuracy <= LOW_ACCURACY) reasons.push(`low reading accuracy ${accuracy}%`);
    if (g.empty.length) reasons.push(`${g.empty.length} of ${g.lines} lines incomplete`);
    // Priced lines on the notice page complete a tender whose documents give none
    const noticePriced = (n.matched_items || []).some(complete);
    if (r?.status === 'done' && !g.lines && (n.matched || []).length && !noticePriced) reasons.push('names only: the notice names our molecule, no line of ours in the files');
    add('PS-PhilGEPS', ref, n.agency || n.agency_name || n.title, isScreened, reasons, { accuracy, files: kept.length, read_as: (r?.documents_read || []).map((d) => d.kind), empty: g.empty.slice(0, 6) });
  }

  // PhilGEPS: open tenders with our molecules, or Screened
  const { data: bids } = await allRows(() =>
    db.from('philgeps_opportunities').select('ref_no, procuring_entity, closing_date, matched_molecules, items_text, details->package, details->documents, details->documents_status, details->documents_read_key, details->documents_items, details->documents_outside_table, details->documents_accuracy').order('ref_no')
  );
  for (const b of bids || []) {
    if (b.closing_date && new Date(b.closing_date) < new Date()) continue;
    const isScreened = screened.has(`philgeps:${b.ref_no}`);
    if (!(b.matched_molecules || []).length && !isScreened) continue;
    if (isPackageTender(b.items_text, b.package)) {
      lots++;
      continue;
    }
    checked++;
    const kept = (b.documents || []).filter((d) => d.path);
    const g = gaps(b.documents_items, b.documents_outside_table);
    const reasons = [];
    // (documents_status is the download's outcome: pick-up, closed, ...; a reading leaves documents_read_key)
    if (!kept.length) reasons.push(b.documents_status === 'pick-up' ? 'no files: documents are pick-up only' : (b.documents || []).length ? 'files listed, none downloaded' : 'no files');
    else if (!b.documents_read_key) reasons.push('files not read yet');
    const accuracy = b.documents_accuracy?.percent ?? null;
    if (accuracy != null && accuracy <= LOW_ACCURACY) reasons.push(`low reading accuracy ${accuracy}%`);
    if (g.empty.length) reasons.push(`${g.empty.length} of ${g.lines} lines incomplete`);
    if (kept.length && b.documents_read_key && !g.lines) reasons.push('names only: no line of ours in the files');
    add('PhilGEPS', b.ref_no, b.procuring_entity, isScreened, reasons, { accuracy, files: kept.length, empty: g.empty.slice(0, 6) });
  }

  out.sort((a, b) => Number(b.screened) - Number(a.screened) || a.portal.localeCompare(b.portal) || String(a.ref).localeCompare(String(b.ref)));
  return { checked_at: new Date().toISOString(), tenders_checked: checked, one_lot_left_out: lots, suspicious: out.length, screened_suspicious: out.filter((t) => t.screened).length, tenders: out };
}
