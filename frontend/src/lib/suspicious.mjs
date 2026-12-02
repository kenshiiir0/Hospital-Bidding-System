// "Suspicious" tenders (user, 2026-12-02): tenders of ours, both portals, Screened first, that have
// 1. no files, 2. no clear reading (failed, not read yet, low accuracy, numbers that do not add up), or
// 3. incomplete data: a molecule of ours with no complete line (Qty and ABC), whether its line lacks them, it is only
//    named in the files' text, or only by the notice (lib/toCheck.mjs: the same rule as the "to check" label).
// Open tenders, plus the Screened ones that have closed (they leave the Sync's notices, lib/readNow.mjs).
// Read-only. One-lot tenders are counted apart: they are out of Filtered by rule (lib/packageTender.js).
import { allRows } from './allRows.mjs';
import { isPackageTender, noticeLotType, noticeOneLot } from './packageTender.js';
import { LOW_ACCURACY, lineIssues } from './readingAccuracy.mjs';
import { completeLine, tenderGaps } from './toCheck.mjs';
import { RULES_VERSION } from './psDocs.mjs';

const written = (i) => String(i.written || i.line || '').slice(0, 110);

// Complete lines whose own numbers look wrong (Qty x ABC/Unit != ABC Total, Qty 0, an ABC/Unit out of range)
const oddLines = (items) =>
  (items || [])
    .filter(completeLine)
    .map((i) => ({ i, why: lineIssues(i).filter((w) => w !== 'amount left in the name') }))
    .filter((x) => x.why.length)
    .map((x) => ({ products: x.i.our_products, why: x.why.join('; '), line: written(x.i), file: x.i.source || null }));

// The same numbered row of a molecule read twice with different numbers (two copies of a scanned table)
function twiceRead(items) {
  const seen = new Map();
  const out = [];
  for (const i of (items || []).filter(completeLine)) {
    const no = i.item_no ?? /^\W*([A-Za-z]?\d{1,4})[.)]*\s/.exec(i.written || i.line || '')?.[1];
    if (no == null) continue;
    for (const p of i.our_products || []) {
      const key = `${p}|${String(no).replace(/^[il]/i, '1')}`;
      const first = seen.get(key);
      if (!first) seen.set(key, i);
      else if (first.quantity !== i.quantity || first.total !== i.total) out.push({ products: [p], line: `${written(first).slice(0, 52)} ⇄ ${written(i).slice(0, 52)}`, file: i.source || null });
    }
  }
  return out;
}

export async function suspiciousTenders(db) {
  const { data: screenedRows } = await db.from('screened_tenders').select('source, ref, title, products:tender->products');
  const screened = new Map((screenedRows || []).map((s) => [`${s.source}:${s.ref}`, s]));
  const out = [];
  let checked = 0;
  let lots = 0;
  const add = (portal, ref, agency, isScreened, reasons, extra) => reasons.length && out.push({ portal, ref: String(ref), agency: String(agency || '').slice(0, 70), screened: isScreened, reasons, ...extra });

  // What one reading says, the same for both portals
  const judge = ({ reasons, items, outside, matched, noticeItems, accuracy }) => {
    const gaps = tenderGaps({ items, outside, matched, noticeItems });
    const odd = oddLines(items);
    const twice = twiceRead(items);
    if (accuracy != null && accuracy <= LOW_ACCURACY) reasons.push(`low reading accuracy ${accuracy}%`);
    if (gaps.toCheck.length) reasons.push(`${gaps.toCheck.length} molecule${gaps.toCheck.length > 1 ? 's' : ''} with no complete line`);
    if (odd.length) reasons.push(`${odd.length} line${odd.length > 1 ? 's' : ''} whose numbers do not add up`);
    if (twice.length) reasons.push(`${twice.length} row${twice.length > 1 ? 's' : ''} read twice with different numbers`);
    return { to_check: gaps.toCheck, copies: gaps.copies, complete: (items || []).filter(completeLine).length, odd: odd.slice(0, 8), twice: twice.slice(0, 8) };
  };

  // PS-PhilGEPS: the notices of the last Sync and their readings
  const { data: snap } = await db.from('ps_philgeps_snapshot').select('notices, bidMatch:lists->bidMatch').eq('id', 'latest').maybeSingle();
  const agencyOf = new Map();
  const at = (snap?.bidMatch?.headers || []).indexOf('Agency name');
  for (const row of snap?.bidMatch?.rows || []) {
    const ref = (row.links || []).map((l) => /viewBidNotice\/(\d+)/.exec(l.href || '')?.[1]).find(Boolean) || row.cells?.[0];
    if (ref && at >= 0) agencyOf.set(String(ref), row.cells[at]);
  }
  const { data: readings } = await allRows(() => db.from('ps_tender_analysis').select('ref, status, error, result, documents_read').order('ref'));
  const readingOf = new Map((readings || []).map((r) => [String(r.ref), r]));
  const psTender = (ref, n, closed) => {
    const r = readingOf.get(ref);
    const isScreened = screened.has(`ps:${ref}`);
    const matched = n ? n.matched || [] : screened.get(`ps:${ref}`)?.products || [];
    const any = matched.length || (r?.result?.items || []).length || (r?.result?.outside_table || []).some((o) => o.why && (o.our_products || []).length);
    if (!any && !isScreened) return;
    if (n && (noticeOneLot(n) || (isPackageTender('', r?.result?.package) && noticeLotType(n) !== 'multi'))) {
      lots++;
      return;
    }
    checked++;
    const reasons = [];
    const files = n ? (n.documents || []).filter((d) => !d.removed) : null;
    const kept = files ? files.filter((d) => d.path) : null;
    if (files && !files.length) reasons.push('no files on the notice');
    else if (files && !kept.length) reasons.push(`${files.length} files listed, none downloaded`);
    else if (!r) reasons.push(closed ? 'never read (closed before it was read)' : 'files not read yet');
    else if (r.status === 'failed') reasons.push(`reading failed: ${String(r.error || '').slice(0, 120)}`);
    else if (r.status !== 'done') reasons.push(`reading ${r.status}${r.error ? `: ${String(r.error).slice(0, 100)}` : ''}`);
    const found = r?.status === 'done' ? judge({ reasons, items: r.result.items, outside: r.result.outside_table, matched, noticeItems: n?.matched_items, accuracy: r.result.accuracy?.percent ?? null }) : {};
    add('PS-PhilGEPS', ref, agencyOf.get(ref) || screened.get(`ps:${ref}`)?.title, isScreened, reasons, {
      ...(closed && { closed: true }),
      accuracy: r?.result?.accuracy?.percent ?? null,
      files: kept ? kept.length : null,
      read_as: (r?.documents_read || []).map((d) => `${d.kind}${d.ocr_pages ? ` (OCR ${d.ocr_pages} p)` : ''}`),
      ...found,
    });
  };
  for (const [ref, n] of Object.entries(snap?.notices || {})) if (n) psTender(ref, n, false);
  // Screened tenders that have closed: no longer among the notices, their reading stays
  for (const s of screenedRows || []) if (s.source === 'ps' && !snap?.notices?.[s.ref]) psTender(String(s.ref), null, true);

  // PhilGEPS: open tenders with our molecules, or Screened
  const { data: bids } = await allRows(() =>
    db
      .from('philgeps_opportunities')
      .select('ref_no, procuring_entity, closing_date, matched_molecules, items_text, details->package, details->documents, details->documents_status, details->documents_read_key, details->documents_items, details->documents_outside_table, details->documents_accuracy, details->matched_items')
      .order('ref_no')
  );
  for (const b of bids || []) {
    const isScreened = screened.has(`philgeps:${b.ref_no}`);
    const closed = Boolean(b.closing_date) && new Date(b.closing_date) < new Date();
    if (closed && !isScreened) continue;
    if (!(b.matched_molecules || []).length && !isScreened) continue;
    if (isPackageTender(b.items_text, b.package)) {
      lots++;
      continue;
    }
    checked++;
    const kept = (b.documents || []).filter((d) => d.path);
    const reasons = [];
    // (documents_status is the download's outcome: pick-up, closed, ...; a reading leaves documents_read_key)
    if (!kept.length) reasons.push(b.documents_status === 'pick-up' ? 'no files: documents are pick-up only' : (b.documents || []).length ? 'files listed, none downloaded' : 'no files');
    else if (!b.documents_read_key) reasons.push('files not read yet');
    const found = judge({ reasons, items: b.documents_items, outside: b.documents_outside_table, matched: b.matched_molecules, noticeItems: b.matched_items, accuracy: b.documents_accuracy?.percent ?? null });
    add('PhilGEPS', b.ref_no, b.procuring_entity, isScreened, reasons, { ...(closed && { closed: true }), accuracy: b.documents_accuracy?.percent ?? null, files: kept.length, ...found });
  }

  // Screened first, open before closed, then by portal and number
  out.sort((a, b) => Number(b.screened) - Number(a.screened) || Number(Boolean(a.closed)) - Number(Boolean(b.closed)) || a.portal.localeCompare(b.portal) || a.ref.localeCompare(b.ref));
  return { checked_at: new Date().toISOString(), rules: RULES_VERSION, tenders_checked: checked, one_lot_left_out: lots, suspicious: out.length, screened_suspicious: out.filter((t) => t.screened).length, tenders: out };
}
