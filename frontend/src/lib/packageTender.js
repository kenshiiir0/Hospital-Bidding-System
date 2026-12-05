// Tenders bought as ONE whole package or lot with no line items, which the team doesn't bid on: hidden on both portals
// and in the Screened export (user, 2026-10-31: "If it has one lot but has line items then still show it. If it is only
// indicated as 1 lot but no line items then hide it. But if it has multiple lots then show it"). Several lots are
// grouped by lot in View details (PS 119068; psDocs.mjs wholeLot, manyLots). A lot is found in the documents (psDocs.mjs lotSchedule): the Bid Data Sheet's "The number of lot(s): One (1)" (checked first, "that is
// mostly where the Lot is indicated"; PS 107468, itemised but one lot), a Schedule of Requirements quantity of 1 lot /
// package, or a price list headed by the whole as one lot; or in the description (PACKAGE_ROW, BDS_ONE_LOT).

// Never by the tender's name or a file name: Adela Serra Ty "PACKAGE 1 - ..." and Taguig "Medicines - Lot F" both
// list their items one by one (user, 2026-10-27: only what the description or the documents say counts, for both
// "Lot" and "Package").

// A Schedule of Requirements row asking for the whole as one: "1 Package Drugs and Medicines 1 30 Calendars Days"
export const PACKAGE_ROW = /^\W{0,2}1[.)]?\s+(?:package|lot|lump[\s-]*sum)s?\b.*?\s1(?:\s|$)/i;

// The Bid Data Sheet's clause 1.2 saying the whole is one lot: "The number of lot(s): One (1)", "number of lots: 1",
// "No. of Lot/s: one lot" (not two or more, not "Not applicable", not "One (1) item only"; PS 107468, 106930)
export const BDS_ONE_LOT = /\b(?:number|no\.?)\s+of\s+lots?\s*(?:\(s\)|\/s)?\s*[:.-]?\s*(?:one\b|1\b|\(1\)|single\b)(?!\s*(?:\(1\)\s*)?(?:line\s+)?items?\b)/i;

/** True when a tender is bought as one package or lot: its documents say so (psDocs.mjs result.package), or a line
 * of its description does ("1 Package Drugs and Medicines 1", "The number of lot(s): One (1)"; PhilGEPS items_text,
 * PS-PhilGEPS keeps none). documentsPackage false: the documents give several lots or line items, whatever the
 * description says */
export function isPackageTender(description, documentsPackage) {
  if (documentsPackage === false) return false;
  return Boolean(documentsPackage) || String(description || '').split('\n').some((line) => PACKAGE_ROW.test(line.trim()) || BDS_ONE_LOT.test(line));
}

/** A PS-PhilGEPS notice whose Line Item Details give the purchase as ONE lot: our product's line is "1 Lot" (a whole
 * list of items in one row: "1 150 Pieces Ibuprofen ... 4 150 Pieces Loratadine ...", PS 163216, 164641, 165710).
 * The tender goes to one bidder for everything: not an opportunity, left out of Bid Match, Screened and the export
 * (user, 2026-11-26: "I told u to not include if it says 1 lot ... Do not include them in bid matches as
 * opportunities") */
export const LOT_UNIT = /^\s*(?:lots?|packages?|lump[\s-]*sums?)\s*$/i;
// ... or whose "Lot Type" field says "Single Lot" (psSync.mjs readLotType; PS 166581)
export const SINGLE_LOT = /^\s*single\s+lot\s*$/i;
/** What the website's own "Lot Type" field says, when the Sync has read it: 'single', 'multi' or null. The website's
 * field is the authority (user 2026-11-26, PS 161025: its Bid Data Sheet's template clause said single lot, the notice
 * says Multi Lot): a tender it lists as several lots is shown whatever the documents' wording */
export const noticeLotType = (notice) => (SINGLE_LOT.test(notice?.lot_type || '') ? 'single' : notice?.lot_type ? 'multi' : null);
export const noticeOneLot = (notice) => SINGLE_LOT.test(notice?.lot_type || '') || (notice?.matched_items || []).some((i) => Number(i.quantity) === 1 && LOT_UNIT.test(i.unit || ''));

/** A PS-PhilGEPS tender bought as one lot. The documents decide (user, 2026-12-05, PS 157556: the notice says Single
 * Lot, its Bid Prices form lists 422 line items each with its ABC per unit: "always base on documents and if it is line
 * items then it is not lot"): documentsPackage false (line items, no one lot in the documents) is never a lot, whatever
 * the notice says; true is a lot unless the notice says Multi Lot (PS 161025); not read yet, the notice decides. */
export const psOneLot = (notice, documentsPackage) => {
  if (documentsPackage === false) return false;
  if (isPackageTender('', documentsPackage)) return noticeLotType(notice) !== 'multi';
  return noticeOneLot(notice);
};
