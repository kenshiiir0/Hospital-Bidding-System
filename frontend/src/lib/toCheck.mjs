// What to check in a tender (user, 2026-12-02: "Please show them all and do not hide them. We might miss important
// and valuable offers in the tenders. How can I check if I do not know what to check?"). Until then a line of ours
// without its Qty or its ABC was set aside and shown nowhere, and nothing said which molecules of a tender had no
// complete line. Both portals, the same rule everywhere (Bid Match label, View details, the Excel, lib/suspicious.mjs):
// - a line is COMPLETE with its Qty and its ABC (ABC/Unit or ABC Total);
// - a molecule of ours is TO CHECK in a tender when it is named there (a table line without Qty or ABC, the files'
//   text outside a table, or only the notice page) and no complete line gives it, in the documents or on the notice.
// A line without numbers whose molecule has a complete line elsewhere is a COPY (the same item listed again in the
// Technical Specifications or a delivery schedule): shown, not counted as something to check.
// Plain .mjs (no Next imports): also used by node scripts and the server.

export const completeLine = (i) => i != null && i.quantity != null && (i.unit_price != null || i.total != null);

const productsOf = (i) => i?.our_products || i?.products || [];

/** Lines of ours the reader set aside for a missing Qty or ABC (psDocs.mjs outside_table with a why) */
export const setAsideLines = (outside) => (outside || []).filter((o) => o?.why && productsOf(o).length);

/** Lines naming our products in the files' text, outside any table (specifications, terms, lists) */
export const textMentions = (outside) => (outside || []).filter((o) => o && !o.why && productsOf(o).length);

/** Our molecules a tender's set-aside lines name: they are molecules of the tender, as those of its complete lines */
export const setAsideProducts = (outside) => [...new Set(setAsideLines(outside).flatMap(productsOf))];

// Most telling first: a table line with its quantity, a table line without, text outside a table, the notice alone
const WHY = ['no ABC', 'no Qty', 'named in the text only', 'named by the notice only'];

/**
 * { done: Set of molecules with a complete line, toCheck: [{ product, why, line, source }] (one per molecule, its
 * most telling line), copies: number of lines without numbers whose molecule is complete elsewhere }
 * items: the lines read from the documents (with or without numbers); outside: outside_table; matched: the molecules
 * the notice names; noticeItems: the notice page's own line items (matched_items).
 */
export function tenderGaps({ items = [], outside = [], matched = [], noticeItems = [] } = {}) {
  const done = new Set();
  for (const i of items || []) if (completeLine(i)) for (const p of productsOf(i)) done.add(p);
  for (const i of noticeItems || []) if (completeLine(i)) for (const p of productsOf(i)) done.add(p);
  const found = new Map();
  let copies = 0;
  const note = (p, rank, line, source) => {
    const had = found.get(p);
    if (!had || rank < had.rank) found.set(p, { product: p, rank, why: WHY[rank], line: String(line || '').slice(0, 160), source: source || null });
  };
  const open = (i, rank, line, source) => {
    const missing = productsOf(i).filter((p) => !done.has(p));
    if (!missing.length) return false;
    for (const p of missing) note(p, rank, line, source);
    return true;
  };
  for (const i of items || []) if (!completeLine(i) && !open(i, i.quantity != null ? 0 : 1, i.written || i.line, i.source)) copies++;
  for (const i of noticeItems || []) if (!completeLine(i)) open(i, i.quantity != null ? 0 : 1, i.line, 'Notice page (Line Item Details)');
  for (const o of setAsideLines(outside)) if (!open(o, o.why === 'no ABC' ? 0 : 1, o.line, o.source)) copies++;
  for (const o of textMentions(outside)) open(o, 2, o.line, o.source);
  for (const p of matched || []) if (!done.has(p) && !found.has(p)) note(p, 3, '', 'Notice page');
  const toCheck = [...found.values()].sort((a, b) => a.rank - b.rank || a.product.localeCompare(b.product)).map(({ rank, ...rest }) => rest);
  return { done, toCheck, copies };
}

/** "Cetirizine (no Qty) · Amikacin (named in the text only)" */
export const toCheckText = (toCheck) => (toCheck || []).map((c) => `${c.product} (${c.why})`).join(' · ');
