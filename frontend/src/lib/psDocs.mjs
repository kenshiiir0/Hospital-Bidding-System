import { serverDb } from './db/index.mjs';
import { readingAccuracy } from './readingAccuracy.mjs';
import { loadMatcher, withOcrUnits } from './products.mjs';
import JSZip from 'jszip';
import { extractText, getDocumentProxy } from 'unpdf';
import { OCR_STILL_GOOD, OCR_VERSION, QUANTITY_COLUMN_MARK, ocrImage, ocrPdfPages } from './ocr.mjs';
import { BDS_ONE_LOT, PACKAGE_ROW } from './packageTender.js';
import { dropFiles, fullyRead } from './documentKeep.mjs';
import { setAsideProducts } from './toCheck.mjs';
import { DOWNLOAD_BUDGET_MESSAGE, countDownload, downloadsOverBudget } from './usageMeter.mjs';
import { docsIdle, docsStamp, markDocsIdle } from './docsIdle.mjs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { allRows } from './allRows.mjs';
import { noticeClosed, readAgain } from './readAgain.mjs';

// Reads each PS-PhilGEPS tender's bid documents (Storage bucket ps-documents) with free, rule-based text
// reading and stores per tender in ps_tender_analysis:
// - bid_data_sheet: the sentences giving the pre-bid conference, bid opening, submission deadline,
//   delivery period, bid validity and bid security (as written in the documents),
// - items (molecule tracker): every line that names one of our products (table products), with item no.,
//   quantity, unit, unit price and total where the line's layout allows (same rules as parseItemLine in
//   scraper.js); the raw line is always kept.
// PDFs, Word (.docx) and Excel (.xlsx) files are read; a table row of a Word or Excel file becomes one line.
// PDF pages with no text layer (scanned) are read with OCR (lib/ocr.mjs); a document whose pages still give
// too little text is listed in documents_read as "scanned".
// A tender is read again only when its documents, RULES_VERSION or our product list (matcher.key) change.
// Plain .mjs (no Next imports) so it can also be run directly with node.

// rules-71: documents giving one lot AND line items (each row its own Qty and ABC) are no lot. rules-70: a Stock No. before the Item No. is cut (the Item No. was read as the quantity); "Lot No. 1 (Item No. 402 to 417)" opens a lot; in a tender of line items its lots are left out whole (PS 157556). rules-67: our product in our strength on its own line is kept to check when only the next lines undo it. rules-66: a scan's broken row numbers mended when quantity × price then gives the total (dots for a quantity's thousands, a total or price split by a space, a price's point read as a space). (2026-11-21, same rules-64, PS 119747 and 121806 re-read by hand) a bidder's field ("Brand:") after a row's amount is cut; a priced row of our molecule in another form takes its unpriced copies with the same Item No. with it. // (2026-11-21, same rules-64, PS 121823 re-read by hand, the others at their next reading: the month's download budget is used up) words of another column after a row's Total are cut; an item code's digits and a description wrapped in its cell on the lines below are the row's (strength, pack volume, form); a page scanned column by column with descriptions all in capitals is put back together. // (2026-11-21, same rules-64, no re-read: the month's reading budget was used up; PhilGEPS 13318682 corrected by hand) a page headed as a hazardous / high-alert / cytotoxic drugs list holds no rows. (2026-11-14, same rules-64, affected tenders re-read by hand: in a tender of lots, a row without Qty/ABC is set aside when its lot is priced row by row, itemisedLots.) rules-64: scanned margin marks after the last amount; a total on its own line, or the total of a row, corrects a one-digit misread of the price or quantity; a one-digit price cell (PS 114413). rules-63: a lot's rows by Item No. unless only a few have one. rules-62: a list of lots with amounts opens no lot; a lot's rows by Item No. only when most have one. rules-61: lot headings with a title in capitals or a letter (LOT 10 ANTINEOPLASTIC, LOT 8-A). rules-60: a lot ends at its subtotal or a LINE ITEMS heading; a lot's rows counted by Item No. rules-59: of several lots only those with every molecule ours count. rules-58: one lot with line items is shown, a lot's rows show without their ABC, their Source to check. rules-57: only one whole lot is hidden; several lots, or line items with lots, are read, each row tagged with its lot. rules-56: amounts without centavos (an Excel list) read when they multiply out. rules-55: the peso sign scanned as P; pages scanned column by column put back together when they add up; a row cut mid-phrase goes on past a blank line. rules-54: a product only in a "with ..." after another of ours is an accessory. rules-53: price-first numbers lines and a row number two lines above end/start a row; scanned peso signs, stray end marks and cut totals; 'mi' = mL. rules-52: bid dates from their own sentence only, never a form's revision date or a long-past date; month names only. rules-51: only a table row with its quantity and ABC counts as ours (the rest set aside for checking). rules-50: the Bid Data Sheet's "number of lot(s): One (1)" makes a tender a lot (hidden), checked first. rules-49: a page's amount meaning only where it makes sense for the row (box prices, garbled totals); quantity-first next rows end a row. rules-48: a row's look-ahead ends at the next row's number; a scan's dotted thousands, 'rna' for mg and 'droDs' for drops; a loose mark after a row number; a strength-less priced row paired with its Item No.'s listing; a row's numbers after its bidder field; marks before the next row's name; a carried header naming one amount column checked against its page's rows. rules-47: a priced copy of a row is read even when an unpriced copy starts alike; Item | Qty | Unit | ABC | Description; '-' cells empty; the Price Schedule form's and offer/in-words columns are the bidder's; one amount meaning per page without a header; a row ends at its numbers and a lot heading; a '/' partner is a combination; the row's own form wins; a Schedule of Requirements quantity of 1 lot/package (or a price list headed by the whole as one lot) makes the tender a lot. rules-46: an ABC column that doesn't say per unit or total is read one way for its whole table, by which reading gives sensible unit prices; "ABC Unit Price" and "ABC Total" are one column each. rules-39: a chewable line only for a product our list states as chewable (Loratadine is a plain tablet). rules-38: our Bupivacaine is 0.5% as the Product List gives it, a line adding another percent strength (8% dextrose) is not ours, isobaric is. rules-37: concentration and our pack volume (bracket total ignored), whole row checked again (unit column form), rejected rows' copies dropped, a row's next lines read up to 8. rules-36: a volume-only product never against another strength, a product "in dextrose" needs dextrose. rules-35: our concentration x volume must give our amount, hospitals' shorthand (250MG/2ML), dosage form strict, a scan's "10 mg ml". rules-34: exact dosages (no concentration read as an amount, no concentration x volume), the same row kept once by its own number. rules-33: a quantity and amount alone on a row's last line end the row above. rules-32: a Price Schedule's bidder fields end a row, a dosage only from the row's own lines, delivery plan copies dropped. rules-31: big single amount is the total, unit price from total when they disagree, garbled amounts set aside, next row on a line cut, heading after the amounts, rows read once (best file first), package Schedule of Requirements. rules-30: only a table's rows are fetched (isTableRow; others kept as outside_table), a header starts at its own first line. rules-29: a row's price on its wrapped next line (with or without a header). rules-28: "Unit PR Price" and the bidder's empty bid columns, an empty Brand column keeps the description, Item | Qty | Unit | Description | amount, quantity on a scan's second line, dots in amounts, quantity written twice; worked-out amounts marked computed. rules-27: numbers lines below a row with no header, "... 100's box 50" rows, "Within twenty (20)" delivery; missing ABC/Unit or Total worked out. rules-26: a description going on with a strength ("100 mg tablet") is not the next row. rules-25: an ABC/unit of 100,000 or more is the ABC total. rules-24: one amount after the quantity (unit price for injectables, total for cheap tablets), delivery text and -do- set aside, only real unit words as units. rules-23: a long table's header carried to its next pages, rows read through their numbers line (up to 12 lines), delivery split and text columns after the numbers, ₱ signs, repeated rows without a quantity dropped. rules-22: a molecule's sub-rows (".01 250mg/ml ... 2,000 235.00 5,640,000.00") read as rows of their own; quantity before unit price when the total doesn't multiply out. rules-21: a dosage counts only in its molecule's own part of the line (lib/products.mjs ownPart). rules-20: several rows on one line never read by a header; Item No. + Unit on the line above a row; quantity above only under a Quantity-first header. rules-19: rows read by their table's header first (columns before the description from the left, after it from the right). rules-18: layouts Item | Description | Unit Price | Qty | Unit, Item | ABC Total | Description | Qty | Unit, Item | Unit | Description | Qty | Price, quantity on the line above ("200 PFS" / product / ABC per unit). rules-17: a Quantity column read on its own is used only when it agrees with the rows and never over a row whose quantity × price = total; "7.826" read as 7,826 when the total adds up. rules-16: a number whose next line starts with a strength unit ("1" / "g Vial") is never the quantity. rules-15: a quantity is a whole number (never an amount with centavos), unit "Ampule/Vial", numbered rows with no quantity read again without the Item No. (a bare number at the end; of two, the first). rules-14: an Item No. needs three rows numbered in order and is set aside only when it was read as the quantity; layouts Unit | Qty | Description, price before quantity, "pfs". rules-13: Item No. never the quantity. rules-12: each item keeps its row's text (written) for "As written". rules-11: the form under a table ("Purpose:", "Requested By") is never part of its last row. rules-10: scans straightened and table rules removed (ocr-3), rules left in a line, two-word units ("prefilled syringe"), a row's number when its quantity cell is empty, "Amikacide", "125mmg". rules-9: "<row no.> <unit> <description> <qty>" rows and rows broken over lines (the row number was read as the quantity). rules-8: misspelled names ("Rocorunium", "Epoeitin"). rules-7: molecule AND dosage (lib/products.mjs; B2B price list + PRODUCT LIST). rules-6: table products. rules-4: Word and Excel files, item codes like "DM14"
export const RULES_VERSION = 'rules-71';
const READABLE = /\.(pdf|docx|xlsx|jpe?g|png|zip)$/i;
// A photo of the document posted as the tender's file, read by OCR like a scanned page (photoText)
const PHOTO = /\.(jpe?g|png)$/i;
const BUCKET = 'ps-documents';
const TEXT_PAGE_MIN_CHARS = 200; // fewer letters per page than this on average = scanned
const TENDERS_AT_ONCE = 3;
const OCR_MAX_MS = 90 * 1000; // OCR time per readDocuments call when the caller gives no deadline
// OCR is heavy on CPU. On the deployed server (Vercel Hobby: 4 h of CPU a month, 98% used on 2026-10-24, mostly
// by OCR retried every 5 minutes) it runs only with the setting OCR_ON_SERVER=on; on a team computer always.
// Pages OCR'd before stay in use from the cache.
export const OCR_ENABLED = !process.env.VERCEL || process.env.OCR_ON_SERVER === 'on';
// Pages per document; a longer scan is read up to here (40 cut the item lists of 90- to 180-page bidding
// documents, whose schedule of requirements is near the end)
const OCR_MAX_PAGES = 250;
// OCR text is kept in the same bucket under _ocr/<document path>.json (per page), so a re-read (e.g. after a
// product list change) or a reading cut short by time doesn't OCR the same pages again
const ocrCachePath = (doc) => `_ocr/${doc.path}.json`;

function admin() {
  const db = serverDb();
  if (!db) throw new Error('The database settings (SUPABASE_URL + SUPABASE_KEY, or DATABASE_URL) are not set on this server.');
  return db;
}

// ---------- our products ----------

// The matcher for our product list (table products, lib/products.mjs: the PRODUCT LIST plus Add Molecule)
export { loadMatcher };

// ---------- item lines (ported from scraper.js parseItemLine / parseItemColumns; keep in step) ----------

const num = (s) => Number(s.replace(/,/g, ''));

// A delivery period after the amounts ("... 78,120.00 15 calendar days", "... 462,500.00 Fifteen (15)
// calendar days", "... 70,000.00 Fifteen (15)") or a "-do-" (ditto) is not part of the item
const DELIVERY_TAIL = /\s+(?:\d+\s*(?:calendar\s+|working\s+)?days?\b|(?:within\s+)?(?:[A-Za-z-]+\s+)?\(\s*\d+\s*\)(?:\s*(?:calendar|working|days?)\b)?).*$|\s+-do-\s*$/i;
// "<description> <quantity> [unit] <amount>": the one amount is the ABC total when it is at least this and comes
// to this much a unit or more (70 vials, 10,500.00 = 150.00 each), else the unit price (100 vials, 215.00 each)
const TOTAL_AT_LEAST = 1000;
const TOTAL_PER_UNIT_AT_LEAST = 0.2;
const CHEAP_UNIT_PRICE_UP_TO = 100;

// An amount after a row's quantity above this, with at least this quantity, is the ABC total, not the unit price
const LARGE_AMOUNT = 50000;
const SIZEABLE_QUANTITY = 20;
// A unit price below this (₱ per unit) is not one: the amount is something else
const MIN_UNIT_PRICE = 0.1;

// quantity × unit price gives the total (1% for rounded prices)
const adds = (quantity, unitPrice, total) => quantity > 0 && Math.abs(quantity * unitPrice - total) <= total * 0.01;

// Units a quantity is counted in, for the layouts with no fixed column order
const KNOWN_UNIT_RE = String.raw`(?:pre-?\s?filled\s+)?(?:pfs|tab|tablet|cap|capsule|bottle|btl|botl|bot|vial|vl|amp|ampule|ampoule|box|bx|pc|piece|pack|sachet|tube|inhaler|nebule|syringe|bag|kit|set|unit|each|ea)(?:e?s)?\.?(?:\s?\/\s?(?:vial|amp|bottle|bot)s?)?`;

const KNOWN_UNIT_WORD = new RegExp(`^${KNOWN_UNIT_RE}$`, 'i');

// Sub-rows of a molecule ("33 Amikacin sulfate" / ".01 250mg/ml, 2ml ampule 2,000 235.00 5,640,000.00" / ".02
// ...", Philippine Heart Center): each strength is its own row, read as "33.01 Amikacin sulfate 250mg/ml, 2ml
// ampule 2,000 235.00 5,640,000.00" so its dosage is checked against ours and its numbers read; the molecule's own
// line (no numbers) is not a row then (isVariantParent)
const VARIANT = /^\.(\d{1,2})\s+(.*)$/;
const VARIANT_PARENT = /^(\d{1,4})[.)]?\s+([A-Za-z][^\d]*)$/;
export function expandVariants(lines) {
  let parent = null;
  return lines.map((line) => {
    const variant = VARIANT.exec(line || '');
    if (variant && parent) return `${parent.no}.${variant[1]} ${parent.name} ${variant[2]}`;
    const head = VARIANT_PARENT.exec(line || '');
    if (head) parent = { no: head[1], name: head[2].trim() };
    return line;
  });
}
export const isVariantParent = (lines, n) => VARIANT_PARENT.test(lines[n] || '') && VARIANT.test(lines[n + 1] || '');

// A line that starts a new table row: a number, then a word or another number ("26 bottle ...", "DM14 Amikacin
// ...", "5,000 tablet", "10 30,000 Tablet"); not a row's continuation such as "10mg Tablet 100's 250" or a lone
// quantity. Also a row whose number OCR smudged ("© 1s boxes Cefuroxime ..."): a short word, then a unit.
// (Not a strength going on: "100 mg tablet", "mL ampoule 596.00", PhilGEPS 13309762.) Sub-numbered rows too ("8.3
// PROPOFOL ...", "24.3 Folic Acid ...", PhilGEPS 13309069), and "4mL AMPULE ..." is a strength going on (PS 114476).
// A scan's loose mark after the number too ("22 . IV Infusion (microset) ...", PhilGEPS 13279404)
const ROW_START = new RegExp(String.raw`^(?:[A-Z]{0,4}-?\d[\d,]*(?:\.\d{1,2}(?=\s))?[.)]*\s+(?!(?:mg|mcg|µg|g|gm|grams?|ml|l|iu|units?|meq|mmol|%)\b)[\dA-Za-z]|\d{1,4}\s[.•·:;|-]\s+[A-Za-z]|\W*(?!(?:\d+(?:\.\d+)?)?(?:mg|mcg|µg|g|gm|ml|l|iu)\s)\S{1,3}\s+${KNOWN_UNIT_RE}\s)`, 'i');
const LONE_NUMBER = /^\d[\d,]*$/;
// The form around a table, never a row's continuation ("Purpose: Purchase of Drugs ...", "Requested By:"), also the
// bidder's fields under each row of a Price Schedule ("brand", "packaging/model", "country of origin", "cpr
// manufacturer", "Amount In Words", PhilGEPS 13300232). "Packaging: 20 mL x glass ampule or vial" is the row's own
// description going on (PS 101007): a packaging or brand line is a bidder's field only when it is a bare label. A
// lot's heading and subtotal alone on a line ("LOT 2 2,395,500.00", PhilGEPS 13292592) starts the next section
const LOT_HEADING = /^\W*(?:lot|batch|group)\s*(?:no\.?\s*)?\d{1,3}[A-Za-z]?\s*[:.-]?\s*(?:(?:php|₱)?\s*\d[\d,]*\.\d{2})?\s*$/i;
const FORM_TEXT = new RegExp(String.raw`^\W*(?:purpose|requested|approved|prepared|received|certified|noted|recommend\w*|submitted|signed|signature|name|designation|total|grand total|sub-?total|note|notes|remarks|page \d|country of origin|cpr|manufacturer|amount in words)\b|^\W*(?:brand(?:\s+name)?|packaging(?:\s*\/\s*model)?)[\W_]*$|${LOT_HEADING.source}`, 'i');
// Ends in a bare number (a quantity column without its unit), not a pack size such as "x 100" or "/100"
const ENDS_IN_NUMBER = /(?<![x×/]\s?)(?<=\s)\d[\d,]*$/i;
// "<row no.> <unit> ...": the row number is followed by the unit, so the quantity is the row's last number
const ROW_NO_UNIT = new RegExp(`^\\d{1,3}[.)]*\\s+${KNOWN_UNIT_RE}\\s`, 'i');

/** The row of lines[n] with the lines it continues on (at most two), up to the next row. A lone number is the
 * quantity cell only while the row has no quantity yet; after one it is the next row's number: "25 box
 * Cetirizine" / "10mg Tablet 100's 250" / "26" -> "25 box Cetirizine 10mg Tablet 100's 250" */
const OWN_PRICE_AND_TOTAL = /[A-Za-z]{3}.*\s\d[\d,]*\.\d{2}\s.*[A-Za-z].*\s\d[\d,]*\.\d{2}\s*$/;
export function rowText(lines, n) {
  let row = lines[n];
  const rowNo = Number(/^(\d+)[.)]*\s/.exec(row)?.[1]);
  for (const next of lines.slice(n + 1, n + 3)) {
    // A row ends at its numbers ("Vial Amikacin ... 2 mL vial" / "(IM, IV) 20 235.00 4,700.00" / "Capsule Amoxicillin
    // ... 9,000 6.00 54,000.00": the next row's numbers are not this row's, PhilGEPS 13284382)
    // (also a row holding its own unit price and total with words between them, its quantity lost by the scan: "A )
    // Bupivacaine 0.5%, 10 mL Solution for, 237.88 Injection (Isobaric) 71,364.00" took the next row's "60,000 32.44
    // ... 1,946,400.00", PS 153290 page 11, user 2026-12-02 check-up)
    if (!next || ROW_START.test(next) || FORM_TEXT.test(next) || ENDS_IN_NUMBERS.test(row) || OWN_PRICE_AND_TOTAL.test(row)) break;
    if (LONE_NUMBER.test(next)) {
      // The next row's number ("88 ..." / "89") is never this row's quantity
      if (!ENDS_IN_NUMBER.test(row) && Number(next) !== rowNo + 1) row += ` ${next}`;
      break;
    }
    row += ` ${next}`;
  }
  return row;
}

// A table's rules OCR left in a line ("| 60 | vials] Cefoxitin ... |", "4m| 800") are not text; nor is the peso
// sign before an amount ("₱ 90.00")
// (also the peso sign a scan read as "£" or "$", and stray marks ending the line: "2,000 bottles £275.00 $550,000.00 ~
// |", PhilGEPS 13316949), the peso sign read as the letter P ("5,100 P185.79 P 947,529.00") and stray marks between
// cells ("tablet ~~ 60,000", PhilGEPS 13316606)
const withoutRules = (line) =>
  (line || '')
    .replace(/\s*[|[\]]+\s*/g, ' ')
    .replace(/₱\s*/g, '')
    .replace(/[£$€](?=\s?\d)\s?/g, '')
    .replace(/(^|\s)(?:PHP|Php|P)\s?(?=\d[\d,]*\.\d{2}(?!\d))/g, '$1')
    .replace(/\s[~^`°*_=]{2,}(?=\s)/g, '')
    .replace(/(?:\s+[~^`°"'*_=]+)+\s*$/, '')
    .trim();
/** A row with the next row run onto its line ("9 Bupivacaine 0.5%, 5ml ... 700,000.00 10 CalciumCarbonate 6.00 ...",
 * PS 94918; "22 Carboplatin ... vial 600 23 Carvedilol 6.25 mg tablet 564,000", PhilGEPS 13300871): cut where the
 * next row's number and name begin (k+1, then a name that is not a unit) */
function withoutNextRow(line) {
  const own = /^\W{0,2}(\d{1,4})[.)]?\s+[A-Za-z]/.exec(line);
  // A quantity-first row ("22 30 PCS MICROSET (PEDIA) 35.00 1,050.00 23 4 sox Thypolleenic. paper ..."): the next
  // row starts with its number and quantity right after this row's amount (PhilGEPS 13308352)
  const qtyFirst = !own && /^\W{0,2}(\d{1,4})[.)]?\s+\d[\d,]*\s+[A-Za-z]/.exec(line);
  if (qtyFirst) {
    const next = new RegExp(String.raw`(?<=\d\.\d{2})\s+${Number(qtyFirst[1]) + 1}[.)]?\s+\d[\d,]*\s+[A-Za-z]{2,}`).exec(line);
    return next ? line.slice(0, next.index).trim() : line;
  }
  if (!own) return line;
  // (a scan's loose mark after the number and a short first word: "... 10,850.00 22 . IV Infusion (microset) ...",
  // PhilGEPS 13279404)
  const next = new RegExp(String.raw`\s${Number(own[1]) + 1}(?:[.)]|\s[.•·:;|-])?\s+(?!${KNOWN_UNIT_RE}\b)(?:[A-Z][A-Za-z]{3,}|[A-Z]{2,}\s+[A-Z][A-Za-z]{3,})`).exec(line.slice(own[0].length));
  return next ? line.slice(0, own[0].length + next.index).trim() : line;
}
/** An amount broken over two lines by a narrow column ("... 80.39 309,50" / "1.50", "2,417,250.0" / "0", PhilGEPS
 * 13280005): put back together on the first line, the second left empty (the lines keep their places) */
function joinSplitAmounts(lines) {
  const out = [...lines];
  for (let k = 0; k < out.length - 1; k++) {
    const head = /(?<=\s)(\d[\d,.]*\d)$/.exec(out[k]);
    const tail = /^\d{0,3}(?:\.\d{0,2})?$/.exec(out[k + 1]);
    if (!head || !tail || !out[k + 1] || /^\d{1,3}(?:,\d{3})*\.\d{2}$/.test(head[1])) continue;
    const joined = head[1] + out[k + 1];
    if (!/^\d{1,3}(?:,\d{3})+\.\d{2}$/.test(joined)) continue;
    out[k] = out[k].slice(0, head.index) + joined;
    out[k + 1] = '';
  }
  return out;
}
// The same lines cleaned once per page (the header found on a page is kept with them)
const cleanedCache = new WeakMap();
// Cells left empty with a dash after a number ("2mL vial (IV) 1,500 - - 6,300,000.00 - -", PhilGEPS 13282466): gone,
// so the numbers around them are read as neighbours. Not a range ("Folic Acid 20 – 65 mcg"): only before an amount or
// the line's end
const withoutEmptyCells = (line) => line.replace(/(?<=\d)(?:\s+(?:[-–—]{1,2}|n\/a))+(?=\s+\d[\d,]*\.\d{2}(?!\d)|\s*$)/gi, '');
// An amount a scan wrote with dots between its thousands ("300 61.00 18.300.00", "2.087.50", PhilGEPS 13279404): read
// with commas, as every rule expects
const withCommaThousands = (line) => line.replace(/(?<![\d.,])\d{1,3}(?:\.\d{3})+\.\d{2}(?![\d.,])/g, (amount) => amount.replace(/\.(?=\d{3}[.])/g, ','));
// A scanned amount with dots for its thousands and a space before its centavos ("1.817.000 00" for 1,817,000.00, PCMC
// RFQ 2026-1020, PhilGEPS 13314319)
const withScannedAmounts = (line) => line.replace(/(?<![\d.,])(\d{1,3}(?:\.\d{3})+)\s(\d{2})(?![\d.,])/g, (m, whole, cents) => `${whole.replace(/\./g, ',')}.${cents}`);
/** A row's numbers that a scan broke, mended only when quantity × unit price then gives the total to the centavo
 * (user 2026-12-02: "We might miss important and valuable offers"; PS 151988 Lung Center, PS 152042):
 * - a quantity with dots for its thousands: "61 Cetirizine 10 mg Tablet 70.000 0.36 25,200.00" (70,000), "Epoetin
 *   Alfa ... 24.000 185.23 4,445,520.00";
 * - a total split by a space: "255 Vancomycin 1 g Vial 3,800 117.00 444 600.00" (444,600.00; it was read 444 × 600);
 * - a unit price split by a space: "31 L-Asparaginase ... 120 2 000.00 240,000.00" (2,000.00);
 * - a unit price whose decimal point was read as a space: "7 Carboplatin 450 mg Vial 1,000 974 00 974,000.00".
 * Anything else stays as written. */
const QTY_PRICE_TOTAL = (q, p, t) => q > 0 && Math.abs(q * p - t) < 0.005 + t * 1e-9;
const plainNumber = (s) => Number(String(s).replace(/,/g, ''));
export const withScanSplits = (line) => {
  // Both at once ("255 Vancomycin 1g Vial 3.800 117.00 444 600.00", PS 151988 page 95): the quantity's dots first, kept
  // only when one of the splits below then makes the row multiply out
  const dotted = /^(.*\s)(\d{1,3}(?:\.\d{3})+)(\s+\d.*)$/.exec(line);
  if (dotted) {
    const commas = `${dotted[1]}${dotted[2].replace(/\./g, ',')}${dotted[3]}`;
    const mended = scanSplit(commas);
    if (mended !== commas) return mended;
  }
  return scanSplit(line);
};
const scanSplit = (line) => {
  let m = /^(.*\s)(\d{1,3}(?:\.\d{3})+)(\s+)(\d[\d,]*\.\d{2})(\s+)(\d[\d,]*\.\d{2})$/.exec(line);
  if (m && QTY_PRICE_TOTAL(Number(m[2].replace(/\./g, '')), plainNumber(m[4]), plainNumber(m[6]))) return `${m[1]}${m[2].replace(/\./g, ',')}${m[3]}${m[4]}${m[5]}${m[6]}`;
  m = /^(.*\s)(\d[\d,]*)\s+(\d[\d,]*\.\d{2})\s+(\d{1,3}(?:,\d{3})*)\s(\d{3}\.\d{2})$/.exec(line);
  if (m && QTY_PRICE_TOTAL(plainNumber(m[2]), plainNumber(m[3]), plainNumber(m[4] + m[5]))) return `${m[1]}${m[2]} ${m[3]} ${Number(plainNumber(m[4] + m[5])).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
  m = /^(.*\s)(\d[\d,]*)\s+(\d{1,3})\s(\d{3}\.\d{2})\s+(\d[\d,]*\.\d{2})$/.exec(line);
  if (m && QTY_PRICE_TOTAL(plainNumber(m[2]), plainNumber(m[3] + m[4]), plainNumber(m[5]))) return `${m[1]}${m[2]} ${m[3]},${m[4]} ${m[5]}`;
  m = /^(.*\s)(\d[\d,]*)\s+(\d[\d,]*)\s(\d{2})\s+(\d[\d,]*\.\d{2})$/.exec(line);
  if (m && QTY_PRICE_TOTAL(plainNumber(m[2]), plainNumber(`${m[3]}.${m[4]}`), plainNumber(m[5]))) return `${m[1]}${m[2]} ${m[3]}.${m[4]} ${m[5]}`;
  return line;
};
/** Words of the next column run onto a row after its Total ("9 PH 093 CYCLOPHOSPHAMIDE VIAL 420 150.00 63,000.00
 * delivery", "... 441,420.00 ‘urchase": a Delivery Schedule cell spanning several rows, "Staggered delivery based on
 * Purchase Order/s ...", PS 121823; user 2026-11-21 "The purchase on the side is in a different column"): cut. Only
 * after a quantity, unit price and total that multiply out, and only words (no numbers) after them, so a row whose
 * own text follows its numbers is never cut short. */
const AFTER_TOTAL = /^(.*[A-Za-z]{3}.*?\s(\d[\d,]*)(?:\s+[A-Za-z][A-Za-z/.'’-]*){0,2}\s+(\d[\d,]*\.\d{2})\s+(\d[\d,]*\.\d{2}))\s+([^\d\s][^\d]{0,40})$/;
// A bidder's field of the "Bidder's Offer" column after the row's amount ("17 FILGRASTIM, 300mcg/1.2 mL (IV, SC) Vial 25
// 47,040.00 Brand:", the Technical Specifications of PS 121806; user 2026-11-21): the bidder's to fill, not the row's
const BIDDER_FIELD_AFTER = /^(.*[A-Za-z]{3}.*\s\d[\d,]*\.\d{2})\s+(?:brand(?:\s+name)?|manufacturer|country\s+of\s+origin|cpr(?:\s*no\.?)?(?:\s*\/\s*coe(?:\s*no\.?)?)?|packaging(?:\s*\/\s*model)?|model)\s*:[\s_]*$/i;
export const withoutTextAfterTotal = (line) => {
  const field = BIDDER_FIELD_AFTER.exec(line || '');
  if (field) return field[1];
  const m = AFTER_TOTAL.exec(line || '');
  if (!m) return line;
  const [quantity, price, total] = [m[2], m[3], m[4]].map((s) => Number(s.replace(/,/g, '')));
  return quantity > 0 && Math.abs(quantity * price - total) <= Math.max(1, total * 0.005) ? m[1] : line;
};
/** A row's item code between its number and its name ("2 51131602 Heparin", PS-PhilGEPS's UNSPSC codes: Sr.No. | Item
 * Code | Lot Name | ...): never the quantity. On a Delivery Schedule page, whose rows carry no amounts, it was read as
 * one (51,131,602 "Heparin"), so the page's rows were not seen as copies of the priced ones and counted as rows
 * missing their ABC (PS 161025 read at 55%; user 2026-11-26). Not a quantity-first row ("3 12000000 pcs ..."). */
const ITEM_CODE_AFTER_NO = new RegExp(String.raw`^(\W{0,2}\d{1,4}[.)]?\s+)\d{7,9}\s+(?=[A-Za-z])(?!${KNOWN_UNIT_RE}\s)`, 'i');
// ... or before it: Stock No. | Item No. | Unit | Description | Qty | ABC per unit ("401100284 1 tablet Cetirizine 10mg
// 30000 1.02": the Item No. was read as the quantity, 1 tablet instead of 30,000; PS 157556, Paulino J. Garcia)
const ITEM_CODE_BEFORE_NO = /^(\W{0,2})\d{7,9}\s+(?=\d{1,4}[.)]?\s+[A-Za-z])/;
export const withoutItemCode = (line) => line.replace(ITEM_CODE_AFTER_NO, '$1').replace(ITEM_CODE_BEFORE_NO, '$1');
const cleanLines = (rawLines) => {
  let lines = cleanedCache.get(rawLines);
  if (!lines) cleanedCache.set(rawLines, (lines = joinSplitAmounts(rawLines.map((line) => withCentavos(withScanSplits(withoutEmptyCells(withCommaThousands(withoutTextAfterTotal(withoutNextRow(withoutItemCode(withoutRules(withScannedAmounts(line)))))))))))));
  return lines;
};

// A line's first number (not a strength such as "10 mg"), or a lone number (a row number on a line of its own)
const LEADING_NUMBER = /^\W*(\d{1,4})[.)]*(?:\s+(?!(?:mg|mcg|g|gm|ml|l|iu|units?|%)\b)|$)/i;
const leadingNumber = (line) => {
  const m = LEADING_NUMBER.exec(line || '');
  return m ? Number(m[1]) : null;
};
// A line that goes on with a strength's unit ("g Vial ...", "IU/Ml Solution ...", "mL Solution for Injection")
const STRENGTH_UNIT_START = /^\W*(?:mg|mcg|µg|g|gm|grams?|ml|l|iu|units?|%)\b/i;
// How far up and down to look for the rows numbered just before and after
const NUMBERING_REACH = 3;

/** The Item No. of lines[n]: its first number when it is one of three rows numbered in order nearby (k-1, k,
 * k+1, or the two before or after it: "58 vials ..." / "59 vials ..." / "60 vials Cefoxitin ..."), else null.
 * One neighbour isn't enough: a quantity-first list ("10 btl ...", "11 box ...") can have two in a row. */
function itemNumberOf(lines, n) {
  const k = leadingNumber(lines[n]);
  if (k == null) return null;
  const above = new Set();
  const below = new Set();
  for (let d = 1; d <= NUMBERING_REACH; d++) {
    above.add(leadingNumber(lines[n - d]));
    below.add(leadingNumber(lines[n + d]));
  }
  const run = (above.has(k - 1) && below.has(k + 1)) || (above.has(k - 1) && above.has(k - 2)) || (below.has(k + 1) && below.has(k + 2));
  return run ? k : null;
}

/** The columns of the table row starting on lines[n], also when the row is broken over lines (the text layer or
 * OCR puts the description's end and the quantity on the next lines). A line's own reading stays when it is
 * priced (quantity × unit price gives its total) or already has its quantity (the next lines are another row).
 * Rows numbered in order: the first number is the Item No. and never the quantity (user, 2026-10-26); the
 * quantity is read from the rest of the row, and stays empty when the row has none. */
// written: the row's text as the document gives it (its own line, or with the lines it continues on), shown as
// "As written"
export function parseItemRow(rawLines, n) {
  const lines = cleanLines(rawLines);
  const oneLine = ROW_ABC_UNIT_QTY.exec(lines[n] || '');
  if (oneLine) return { item_no: oneLine[1], description: oneLine[2], quantity: num(oneLine[5]), unit: oneLine[4], ...amountBeforeUnit(lines, n, num(oneLine[3]), num(oneLine[5])), written: lines[n] };
  // The table's own header first (user, 2026-10-26: "the documents usually have this on top so you will know
  // where is the name, quantity, and other needed info"); the row rules below when there is none or the row
  // doesn't fit it
  const fromHeader = byHeader(lines, n);
  const row = abcTotalNotUnit(fromHeader || quantityAbove(lines, n, rowColumns(lines, n)));
  // (never when the line holds its own unit price and total, its quantity lost by the scan: the lines below are the
  // next rows, PS 153290 page 11 took Diazepam's "600 234.89 ... 140,934.00"; OWN_PRICE_AND_TOTAL, as in rowText)
  if (row.quantity == null) return OWN_PRICE_AND_TOTAL.test(lines[n] || '') ? row : rowBelow(lines, n) || row;
  // Its amounts on the lines below, after its unit ("5 Propofol ... (IV) 4,000" / "vial /" / "ampule 250.00
  // 1,000,000.00 500,000.00", PhilGEPS 13282466)
  const below = row.unit_price == null && row.total == null && rowBelow(lines, n);
  return below && below.quantity === row.quantity && (below.unit_price != null || below.total != null) ? below : row;
}

// A numbers line ending a row: its unit, then quantity, unit price and/or total ("syringe/vial 10,000 450.00
// 4,500,000.00", "Syringe 50 20,000.00")
const UNIT_NUMBERS_LINE = /^[A-Za-z][A-Za-z/.'’-]*(?:\s+[A-Za-z][A-Za-z/.'’-]*)?\s+\d[\d,]*\s+\d[\d,]*\.\d{2}(?:\s+\d[\d,]*\.\d{2})?$/;
// A unit broken over lines after the quantity ("... 400 ampule /" / "vial 72.00 28,800.00 14,400.00"; "... (IV) 4,000" /
// "vial /" / "ampule 250.00 1,000,000.00 500,000.00", PhilGEPS 13282441, 13282466; "3,100 pre-filled" / "syringe
// 264.71 820,601.00", PS 101007): the row so far ends in its quantity
const SPLIT_UNIT_END = /\s\d[\d,]*(?:\s+[A-Za-z][A-Za-z/-]*)*(?:\s*\/)?$/;
const UNIT_AMOUNTS_LINE = /^\W*[A-Za-z][A-Za-z/-]*(?:\s+\d[\d,]*\.\d{2}){1,3}(?:\s+[A-Za-z(].*)?$/;
// Only the quantity and its amount(s) on the row's last line ("78 Enoxaparin ... prefilled" / "syringe" / "600 410.00",
// PS 105627): the end of the row above, not a row of its own
const QTY_AMOUNT_LINE = /^\d[\d,]*\s+\d[\d,]*\.\d{2}(?:\s+\d[\d,]*\.\d{2})?$/;
// The row's numbers alone in the order ABC/unit, quantity, total ("170. Epoetin Alfa (recombinant human" / ... /
// "552.68 201 111,088.68", PhilGEPS 13300127): its end, not the next row
const PRICE_QTY_TOTAL_LINE = /^\d[\d,]*\.\d{2}\s+\d[\d,]*\s+\d[\d,]*\.\d{2}$/;
// The row's numbers in the order ABC, unit, quantity, the Bid Data Sheet's "Item | Description | ABC | Unit | Quantity"
// ("8 VANCOMYCIN HYDROCHLORIDE 500MG" / "VIAL (IV)" / "765,810.00 VIAL 3000", PhilGEPS 13317511): its end, the amount
// the item's ABC (its total)
const ABC_UNIT_QTY_LINE = /^(\d[\d,]*\.\d{2})\s+([A-Za-z][A-Za-z/.-]*(?:\s+[A-Za-z][A-Za-z/.-]*)?)\s+(\d[\d,]*)$/;
// ... with the quantity on the next line ("462,000.00 AMPULE" / "3300", PhilGEPS 13316957) or the whole row on one line
// ("28 ONDANSETRON 8MG TABLET 112,000.00 TABLET 1600")
const ABC_UNIT_LINE = /^(\d[\d,]*\.\d{2})\s+([A-Za-z][A-Za-z/.-]*(?:\s+[A-Za-z][A-Za-z/.-]*)?)$/;
// The amount before the unit is the item's ABC total, unless the table's header gives an ABC per unit, or it is too
// small to be a total for its quantity ("2.50 tab 1000": a unit price)
const amountBeforeUnit = (lines, n, amount, quantity) =>
  unitAbcOnly(lines, n) || (quantity > 0 && amount / quantity < SENSIBLE_UNIT_PRICE) ? { unit_price: amount } : { total: amount };
const ROW_ABC_UNIT_QTY = /^\W*(\d{1,4})[.)]?\s+([A-Za-z].*?)\s+(\d[\d,]*\.\d{2})\s+([A-Za-z][A-Za-z/.-]*)\s+(\d[\d,]*)$/;
// A line that stops mid-phrase: the row goes on
const UNFINISHED = /(?:\b(?:for|of|in|with|and|or|to|as|per)|[,(/+-])$/i;

/** A row with no header to read it by whose description runs over lines and whose numbers end it some lines
 * below ("7" / "Epoetin alfa 4000iu/0.4ml OR" / "4000iu/1ml,IV,SC (Recombinant Human" / ... / "syringe/vial 10,000
 * 450.00 4,500,000.00", PS 107172): read whole from the row's first line (its number before it or on it), up to
 * the next row; null otherwise */
/** The row's number alone on a line, then its unit over one to three short lines, then its name: the narrow cells
 * of a "Summary of Bid Prices" table ("9" / "Sterile Twist" / "Cap Plastic" / "Vial" / "BUPIVACAINE" / "ISOBARIC as" /
 * "Hydrochloride 0.5%," / "10ml" / "540 435.53 235,186.20", PS 166098 page 85; user 2026-11-26). Returns [, number,
 * unit] like the other forms, or null */
const UNIT_CELL_LINE = /^[A-Za-z][A-Za-z /-]{0,22}$/;
function numberOverUnit(lines, n) {
  const words = [];
  for (let k = n - 1; k >= Math.max(0, n - 4); k--) {
    const line = lines[k] || '';
    if (/^\d{1,4}[.)]?$/.test(line)) return words.length ? [line, line.replace(/[.)]+$/, ''), words.reverse().join(' ')] : null;
    if (!UNIT_CELL_LINE.test(line)) return null;
    words.push(line);
  }
  return null;
}

function rowBelow(lines, n) {
  const before = lines[n - 1] || '';
  const ownNumber = /^\d{1,4}[.)]*\s+[A-Za-z]/.test(lines[n]);
  // The row's number and unit on the lines above ("12 Prefilled" / "Syringe" / "Filgrastim (G-CSF)" / ... / "1,300
  // 598.00 777,400.00", PS 115220)
  // or both on the line above ("2 Vial" / "Paclitaxel With Safety Filter Set (1:1) 6Mg/Ml-" / ... / "900 1,595.00",
  // the Item No. | UOM | Item/Specification | Qty. | ABC/Unit RFQ of PhilGEPS 13321259)
  const numberAbove =
    (!ownNumber && /^[A-Za-z][A-Za-z/-]*$/.test(before) && /^(\d{1,4})[.)]?\s+[A-Za-z][A-Za-z/-]*$/.exec(lines[n - 2] || '')) ||
    (!ownNumber && /^(\d{1,4})[.)]?\s+([A-Za-z][A-Za-z/-]*)$/.exec(before)) ||
    (!ownNumber && numberOverUnit(lines, n));
  if (!(ownNumber || numberAbove || !before || LONE_NUMBER.test(before) || /\d\.\d{2}$/.test(before))) return null;
  const parts = [lines[n]];
  let found = false;
  for (const [k, next] of lines.slice(n + 1, n + ROW_LINES).entries()) {
    // The Quantity written twice on a line of its own (Quantity | Total Quantity: "500 500", PS 105627)
    const twice = /^(\d[\d,]*)\s+(\d[\d,]*)$/.exec(next || '');
    // "3,100 pre-filled" / "syringe 264.71 820,601.00" (PS 101007): this row's quantity, its unit going on below
    const qtyGoesOn = SPLIT_UNIT_END.test(` ${next}`) && UNIT_AMOUNTS_LINE.test(lines[n + 2 + k] || '');
    if (twice && twice[1] === twice[2] && parts.length >= 2) {
      const itemNo = ownNumber ? leadingNumber(lines[n]) : LONE_NUMBER.test(before) ? Number(before) : null;
      const text = [...parts, next].join(' ');
      return { ...(itemNo != null && { item_no: String(itemNo) }), description: parts.join(' ').replace(LEADING_NUMBER, ''), quantity: num(twice[1]), written: text };
    }
    // Each cell on a line of its own ("vial" / "40,000" / "132.00" / "5,280,000.00", PS 106363): a lone number
    // followed by a lone amount is this row's quantity, the amounts after it its prices
    if (LONE_NUMBER.test(next || '') && MONEY_TOKEN.test(lines[n + 2 + k] || '') && parts.length >= 2) {
      parts.push(next, ...lines.slice(n + 2 + k, n + 4 + k).filter((l) => MONEY_TOKEN.test(l)));
      found = true;
      break;
    }
    // A blank line inside a row cut mid-phrase ("212 Filgrastim (G-CSF) 300mcg/0.5mi solution for" / "" / "injection
    // in prefilled syringe pfs 100 P514.56 P 51,456.00", PhilGEPS 13316606)
    if (!next && UNFINISHED.test(parts.at(-1)) && lines[n + 2 + k]) continue;
    const abcUnit = ABC_UNIT_LINE.exec(next || '');
    const qtyAfter = abcUnit && /^\d[\d,]*$/.test(lines[n + 2 + k] || '') ? lines[n + 2 + k] : null;
    const abcUnitQty = ABC_UNIT_QTY_LINE.exec(next || '') || (qtyAfter && [next, abcUnit[1], abcUnit[2], qtyAfter]);
    if (abcUnitQty && parts.length >= 1) {
      const itemNo = ownNumber ? leadingNumber(lines[n]) : numberAbove ? Number(numberAbove[1]) : LONE_NUMBER.test(before) ? Number(before) : null;
      const description = parts.join(' ').replace(LEADING_NUMBER, '');
      return { ...(itemNo != null && { item_no: String(itemNo) }), description, quantity: num(abcUnitQty[3]), unit: abcUnitQty[2], ...amountBeforeUnit(lines, n, num(abcUnitQty[1]), num(abcUnitQty[3])), written: [...parts, next, ...(qtyAfter ? [qtyAfter] : [])].join(' ') };
    }
    if (!next || LONE_NUMBER.test(next) || FORM_TEXT.test(next) || (ROW_START.test(next) && !NUMBERS_LINE.test(next) && !QTY_AMOUNT_LINE.test(next) && !PRICE_QTY_TOTAL_LINE.test(next) && !qtyGoesOn)) return null;
    parts.push(next);
    if ((found = UNIT_NUMBERS_LINE.test(next) || NUMBERS_LINE.test(next) || QTY_AMOUNT_LINE.test(next) || PRICE_QTY_TOTAL_LINE.test(next) || ROW_AMOUNTS.test(next) || (SPLIT_UNIT_END.test(parts.slice(0, -1).join(' ')) && UNIT_AMOUNTS_LINE.test(next)))) break;
  }
  if (!found) return null;
  const itemNo = ownNumber ? leadingNumber(lines[n]) : numberAbove ? Number(numberAbove[1]) : LONE_NUMBER.test(before) ? Number(before) : null;
  const text = parts.join(' ');
  let parsed = parseItemLine(ownNumber ? text.replace(LEADING_NUMBER, '') : text);
  if (parsed.quantity == null) return null;
  // One amount under a header with an ABC per unit and no ABC total ("Qty. ABC/Unit", PhilGEPS 13321259): the unit price
  if (parsed.unit_price == null && parsed.total != null && unitAbcOnly(lines, n)) parsed = { ...parsed, unit_price: parsed.total, total: undefined };
  const unit = parsed.unit ?? (numberAbove?.[2] || undefined);
  return abcTotalNotUnit({ ...parsed, ...(unit && { unit }), ...(itemNo != null && { item_no: String(itemNo) }), written: text });
}

// The table's header (the lines just above the row) names an ABC per unit and no ABC total; a bidder's own "Unit
// Cost / Total Cost" columns don't count
function unitAbcOnly(lines, n) {
  const head = lines.slice(Math.max(0, n - 15), n).join(' ');
  return /\bABC\s*(?:\/|per)\s*unit\b|\bunit\s*ABC\b/i.test(head) && !/\btotal\s*ABC\b|\bABC\s*(?:\/\s*)?(?:total|item)\b|\bapproved\s+budget\b/i.test(head);
}

// An ABC/unit can't be hundreds of thousands (user, 2026-10-27: "always assume it as abc total"): such an amount
// read as the unit price is the ABC total
const UNIT_PRICE_MAX = 100000;
// One amount that, as the unit price, would make the line's total this big while still a sensible price a unit is
// the ABC total ("Amikacin ... 2mL Vial 700 49,000.00" under "Approved Budget Cost": ₱70 a vial, not ₱34.3M; PS 102904)
const LINE_TOTAL_TOO_BIG = 10000000;
const SENSIBLE_UNIT_PRICE = 0.5;
function abcTotalNotUnit(row) {
  const tooBig =
    row.unit_price >= UNIT_PRICE_MAX ||
    (row.total == null && row.quantity > 0 && row.unit_price * row.quantity > LINE_TOTAL_TOO_BIG && row.unit_price / row.quantity >= SENSIBLE_UNIT_PRICE);
  if (!tooBig) return row;
  const { unit_price: amount, ...rest } = row;
  return { ...rest, total: rest.total ?? amount };
}

// The missing amount worked out as the team's sheet does (user, 2026-10-27): ABC/Unit = ABC Total ÷ Qty, ABC
// Total = Qty × ABC/Unit. Applied when a row is kept, after the Quantity column check (a worked-out price always
// "adds up")
// The least an injectable of ours costs a unit (withBothAmounts; INJECTABLE_FORM below)
const INJECTABLE_MIN_PRICE = 10;
// ... and the most (an amount above it is no unit price: a misread row, an item code read as the quantity, PS 161025)
const INJECTABLE_MAX_PRICE = 50000;
export function withBothAmounts(row) {
  if (!(row.quantity > 0)) return row;
  // A unit price that doesn't give the total (a scan misreading a digit: "800 ... 1043.00 1,316,480.00" for 1645.60,
  // PS 107166): the row's quantity and ABC total stand, the ABC/Unit is worked out from them
  if (row.unit_price != null && row.total != null && !adds(row.quantity, row.unit_price, row.total) && Math.abs(row.quantity * row.unit_price - row.total) > row.total * 0.01) {
    // ... unless it is the quantity's digit that was misread: the price gives the total exactly with a whole quantity
    // one digit away ("1,860 ampule/vial 469.50 685,470.00" for 1,460, PS 114413)
    const quantity = Math.round(row.total / row.unit_price);
    if (Math.abs(quantity * row.unit_price - row.total) < 0.005 && oneDigitOff(quantity, row.quantity)) return { ...row, quantity, quantity_from: 'total', read_quantity: row.quantity };
    // ... or a scan that split the quantity's thousands and lost the row number ("2 300 J Filgrastim ... 290.00
    // 1,817,000.00" for item 1, 2,300 vials at 790.00, PCMC, PhilGEPS 13314319): read as row 2, quantity 300. The joined
    // quantity gives a price exact to the centavo one digit away from the one read
    const split = row.item_no != null && row.quantity < 1000 && new RegExp(`^\\W*${row.item_no}\\s+${String(row.quantity).padStart(3, '0')}\\s`).test(row.written || '');
    const joined = split && Number(row.item_no) * 1000 + row.quantity;
    const price = joined && Math.round((row.total / joined) * 100) / 100;
    if (joined && Math.abs(joined * price - row.total) < 0.005 && oneDigitOff(price, row.unit_price)) {
      const { item_no, ...rest } = row;
      return { ...rest, quantity: joined, unit_price: price, computed: 'unit_price', read_unit_price: row.unit_price, quantity_from: 'total', read_quantity: row.quantity };
    }
    return { ...row, unit_price: Math.round((row.total / row.quantity) * 100) / 100, computed: 'unit_price', read_unit_price: row.unit_price };
  }
  // One amount read as the total that would make an injectable cost under ₱10 a unit is its unit price: "13
  // Atracurium ... Amp 1,000 ampule 327.00" is ₱327 an ampule, not ₱0.33 (PS 160151; "Propofol ... 100 vial 445.00",
  // PS 166580; user 2026-11-26). No vial, ampule or syringe of ours costs that little
  if (row.unit_price == null && row.total != null && row.total / row.quantity < INJECTABLE_MIN_PRICE && row.total <= INJECTABLE_MAX_PRICE && (!row.unit || KNOWN_UNIT_WORD.test(row.unit)) && INJECTABLE_FORM.test(`${row.unit || ''} ${row.written || row.description || ''}`)) {
    return { ...row, unit_price: row.total, total: Math.round(row.quantity * row.total * 100) / 100, computed: 'total', amount_read_as: 'unit_price' };
  }
  // computed: which amount was worked out, not read (shown green: View details, the Excel)
  if (row.unit_price == null && row.total != null) return { ...row, unit_price: Math.round((row.total / row.quantity) * 100) / 100, computed: 'unit_price' };
  if (row.total == null && row.unit_price != null) return { ...row, total: Math.round(row.quantity * row.unit_price * 100) / 100, computed: 'total' };
  return row;
}

// A scan that misread one digit of the unit price and left the row's total on a line of its own beside the row
// ("88,350.00" / "163 Dacarbazine powder, 200mg (IV, 283.50 100 vial" for 883.50, PS 114413): the row has no total, so
// quantity x the wrong price would stand. A lone amount within reach that gives, over the row's quantity, a price
// exact to the centavo and one digit away from the one read is the row's total, and the price comes from it
const LONE_AMOUNT = /^\W*(\d[\d,]*\.\d{2})\W*$/;
const STRAY_TOTAL_REACH = 5;
const oneDigitOff = (a, b) => {
  const [x, y] = [a.toFixed(2), b.toFixed(2)];
  return x.length === y.length && [...x].filter((c, i) => c !== y[i]).length === 1;
};
export function strayTotal(lines, n, row) {
  if (!(row.quantity > 0) || row.unit_price == null || row.total != null) return row;
  for (let k = Math.max(0, n - STRAY_TOTAL_REACH); k <= n + STRAY_TOTAL_REACH; k++) {
    const amount = k !== n && LONE_AMOUNT.exec(lines[k] || '');
    if (!amount) continue;
    const total = Number(amount[1].replace(/,/g, ''));
    const price = Math.round((total / row.quantity) * 100) / 100;
    if (Math.abs(price * row.quantity - total) < 0.005 && oneDigitOff(price, row.unit_price)) {
      return { ...row, total, unit_price: price, computed: 'unit_price', read_unit_price: row.unit_price };
    }
  }
  return row;
}

// ---------- reading a row by its table's header ----------

// Header words, in the order they are tried at each place in the header line ("Item Description" is the
// description, not the Item No.; "Unit Cost" is a price, not the Unit)
const HEADER_WORDS = [
  ['description', /^(?:item\s+description|description(?:\s+of\s+(?:items?|goods))?|particulars|articles?|item\s+name|generic\s+name)\b/i],
  // The bidder's own columns, left empty in the bid documents ("Unit Bid Price", "Total Bid Price", PhilGEPS 13309750)
  // ("Unit Offer Total Offer Total Amount in Words" after the ABC's Unit Cost / Total Cost, PhilGEPS 13282462)
  // The Price Schedule form's own columns, "Unit price CIF ...", "Total CIF or CIP price per item", "Unit Price
  // Delivered at Place (DAP)", "Total Price delivered DDP", "Unit price EXW per item" (the hospital's amount is its
  // "ABC per line item" column, PS 107827)
  ['bid', /^(?:(?:unit|total)\s+bid\s+(?:price|amount)|bid\s+(?:price|amount)|offered\s+(?:unit\s+)?price|(?:unit|total)\s+offer(?:ed)?(?:\s+(?:price|amount))?|(?:total\s+)?amount\s+in\s+words|bidder'?s\s+(?:unit\s+)?(?:price|offer|amount)|unit\s+price\s+(?:cif|cip|exw|fob|delivered|ddp|dap)|total\s+(?:cif|cip|exw)|total\s+price,?\s+(?:delivered|per\s+unit|exw))\b/i],
  // ("ABC Unit Price" is one column, PhilGEPS 13298236)
  ['price', /^(?:unit\s+(?:pr\.?\s+)?(?:cost|price|value)|abc\s*(?:\/|per)\s*unit|abc\s+unit\s+(?:pr\.?\s+)?(?:cost|price|value)|price\s+per\s+unit|estimated\s+unit\s+cost|cost\s+per\s+(?:unit|item)|unit\s+abc)\b/i],
  // An ABC column that doesn't say per unit or total ("ABC", "ABC per Item", "ABC Per Line Item"): hospitals put the
  // unit price in it (PS 106895) or the line's total (PhilGEPS 13300773); its table's rows decide (abcColumn)
  ['abc', /^abc(?:\s*(?:\/|per)\s*(?:line\s+)?item)?\b(?!\s+(?:total|amount)\b)/i],
  // (\"Total Cost Per Item\" is the line's total, one column: PS 160952, 166518)
  ['total', /^(?:total\s+(?:cost|price|amount|abc|value)(?:\s+per\s+(?:line\s+)?item)?|abc\s+(?:total|amount)|total|amount|estimated\s+(?:cost|budget)|approved\s+budget)\b/i],
  ['quantity', /^(?:quantity|qty)\b\.?/i],
  ['unit', /^(?:unit\s+of\s+(?:issue|measure(?:ment)?)|uom|u\/m|unit)\b/i],
  ['item', /^(?:item\s*(?:no\.?|#|number)|stock\s*(?:\/\s*property\s*)?(?:no\.?|number)|property\s*no\.?|no\.|item|lot\s*no\.?)/i],
  // Delivery split columns ("1st Delivery 2nd Delivery 3rd Delivery"): each holds a number or "-", never the quantity
  ['delivery', /^\d+(?:st|nd|rd|th)\s+delivery\b/i],
  ['text', /^(?:brand(?:\s+name)?|remarks?|delivery(?:\s+(?:period|schedule))?|manufacturer|country\s+of\s+origin)\b/i],
];
// Columns a header can name more than once in a row
const REPEATING = new Set(['delivery']);

/** The columns a header line names, in order, e.g. ['item', 'unit', 'description', 'quantity', 'price', 'total'];
 * null unless it names a description and a quantity */
function headerColumns(line) {
  const columns = [];
  const text = line.replace(/\s+/g, ' ').trim();
  // After the ABC's own column, a "Unit Cost" / "Total Cost" is the bidder's, left empty ("Qty Unit ABC Per Line Item
  // Unit Cost Total Cost", PS 106895)
  let abcSeen = false;
  for (let at = 0; at < text.length; ) {
    const rest = text.slice(at);
    const hit = HEADER_WORDS.find(([, re]) => re.test(rest));
    if (hit) {
      const words = hit[1].exec(rest)[0];
      const amount = hit[0] === 'price' || hit[0] === 'total' || hit[0] === 'abc';
      const key = abcSeen && amount && !/abc|budget/i.test(words) ? 'bid' : hit[0];
      if (amount && /abc|budget/i.test(words)) abcSeen = true;
      if (columns.at(-1) !== key || REPEATING.has(key)) columns.push(key);
      at += words.length;
    } else {
      const space = rest.indexOf(' ');
      at += space < 0 ? rest.length : space + 1;
    }
  }
  if (!columns.includes('description') || !columns.includes('quantity')) return null;
  // Beside a Unit Cost column the ABC one is the total, beside a Total the unit price
  return columns.includes('price') ? columns.map((c) => (c === 'abc' ? 'total' : c)) : columns.includes('total') ? columns.map((c) => (c === 'abc' ? 'price' : c)) : columns;
}

// A unit price that makes sense: ₱1 or more, up to ₱1,000 a tablet or capsule and ₱50,000 a vial, ampule, bottle.
// A box or pack of tablets is priced as a pack: ₱20 to ₱50,000 ("450 Box Cetirizine ... Box of 100's 1,125.00" is
// ₱1,125 a box, not ₱2.50; PhilGEPS 13309776)
const INJECTABLE_FORM = /\b(?:vials?|amp\w*|syringes?|pfs|bottles?|btls?|bots?|inj\w*)\b/i;
const PACK_UNIT = /\b(?:box(?:es)?|bx|packs?|cartons?)\b|\d+\s*['’]s\b/i;
const sensibleUnitPrice = (price, row) => {
  const text = `${row.description} ${row.unit || ''}`;
  if (PACK_UNIT.test(row.unit || '') || (!INJECTABLE_FORM.test(text) && PACK_UNIT.test(text))) return price >= 20 && price <= 50000;
  return price >= 1 && price <= (INJECTABLE_FORM.test(text) ? 50000 : 1000);
};

/** What a table's lone ABC column holds, 'price' or 'total', one meaning for the whole table (the user: "they are in a
 * one table"): its rows read both ways, the reading giving more sensible unit prices wins, the total when even
 * ("Divalproex ... 8,000 tablet 23.00" is ₱23 a tablet, PS 106895; "20 Liter (L) Nitrous Oxide 70% ₱207,000.00" the
 * line's total, PhilGEPS 13300773). Kept with the header, so the pages a long table goes on to read it alike. */
function abcColumn(lines, n, columns) {
  if (columns.abc) return columns.abc;
  const headers = headersOf(lines);
  const from = headers.findLast((h) => h.at < n)?.at ?? -1;
  const to = Math.min(headers.find((h) => h.at > n)?.at ?? lines.length, from + 1 + HEADER_REACH);
  const asTotal = columns.map((c) => (c === 'abc' ? 'total' : c));
  let asPrice = 0;
  let asLineTotal = 0;
  for (let k = from + 1; k < to; k++) {
    const row = byHeader(lines, k, asTotal);
    const amount = row && (row.total != null) !== (row.unit_price != null) ? row.total ?? row.unit_price : null;
    if (!amount || !row.quantity) continue;
    const price = sensibleUnitPrice(amount, row);
    const total = sensibleUnitPrice(amount / row.quantity, row);
    if (price && !total) asPrice++;
    else if (total && !price) asLineTotal++;
  }
  // No rows to judge by on this page: the total, judged again on the next page
  if (!asPrice && !asLineTotal) return 'total';
  columns.abc = asPrice > asLineTotal ? 'price' : 'total';
  return columns.abc;
}

// How far above a row its header may be, in lines (a table running down the page)
const HEADER_REACH = 120;
const headerCache = new WeakMap();

// A header broken over up to this many lines ("Item" / "No. Description Quantity Unit Unit Cost Total Cost" /
// "Delivery Schedule" / "1st Delivery 2nd Delivery 3rd Delivery")
const HEADER_LINES = 4;

// The headers on a page, [{ at: line, columns }] (cached with the page's cleaned lines)
function headersOf(lines) {
  let found = headerCache.get(lines);
  if (!found) {
    found = [];
    lines.forEach((line, i) => {
      if (found.at(-1)?.at >= i - HEADER_LINES) return;
      for (let k = 1; k <= HEADER_LINES && i + k <= lines.length; k++) {
        const end = i + k;
        let columns = headerColumns(lines.slice(i, end).join(' '));
        if (!columns) continue;
        // Starting at its own first line, not the title lines above it ("BAC No. EPA 2027-002" / "Supply and Delivery
        // of ..." / "Quantity Unit Item Description ...": no Item No. or Delivery column, PS 107166)
        let start = i;
        // A line starting with a column name is the header's own ("Item" / "Number Description Quantity ...")
        // ... unless it holds an amount: a header names columns, it gives no figures ("ABC: ₱ 68,404.00", a lot's budget
        // above its table, was taken for an ABC column and made the table's own "Total Cost Per Item" the bidder's
        // empty column: Cetirizine 2,000 tablets for ₱2,000.00 showed ₱2,000 a tablet; PS 160952, user 2026-11-26)
        const ownLine = (line) => HEADER_WORDS.some(([, re]) => re.test(line.trim())) && !/\d[\d,]*\.\d{2}(?!\d)/.test(line);
        while (start < end - 1 && !ownLine(lines[start]) && headerColumns(lines.slice(start + 1, end).join(' '))) start++;
        columns = headerColumns(lines.slice(start, end).join(' '));
        // The longest reading of a header broken over lines
        let all = columns;
        for (let more = end + 1; more <= end + 2 && more <= lines.length; more++) all = headerColumns(lines.slice(start, more).join(' ')) || all;
        found.push({ at: start, columns: all });
        break;
      }
    });
    headerCache.set(lines, found);
  }
  return found;
}

/** The header of the table lines[n] is in: the nearest one above (also a header broken over lines, and the one
 * carried over from the page before when a long table goes on: carryHeader), or null */
function headerFor(lines, n) {
  return headersOf(lines).findLast((h) => h.at < n && n - h.at <= HEADER_REACH)?.columns || null;
}

// A page starting a table of its own ("Item Specification Statement of Compliance", "Item No. Item Particulars /
// Description Total Amount"): a line naming two or more column words, the item one among them
const TABLE_START = /\bitem\b.*\b(?:description|specifications?|particulars|quantity|qty|compliance)\b|\b(?:description|specifications?)\b.*\b(?:quantity|qty|compliance)\b/i;

/** A long table going on onto the next page without its header (13309076: page 70 has it, 71-72 go on): the next
 * page's rows are read by the page before's header, unless that page starts a table of its own. Returns the header
 * to carry on to the page after. */
export function carryHeader(rawLines, columns) {
  const lines = cleanLines(rawLines);
  const found = headersOf(lines);
  const ownTable = found.length || lines.some((l) => TABLE_START.test(l));
  if (columns && !ownTable) found.unshift({ at: -1, columns });
  return found.at(-1)?.columns || (ownTable ? null : columns);
}

// An amount, also with OCR's dots between thousands ("413.074.00")
const MONEY_TOKEN = /^(?:\d[\d,]*|\d{1,3}(?:[.,]\d{3})+)\.\d{2}$/;
// An amount with letters the scan put in for digits ("3IRS.000.00"): ends in .dd, mostly digits
const GARBLED_MONEY = /^(?=(?:[^\d]*\d){3})[\dA-Za-z,.]{4,}[.,]\d{2}$/;
const money = (s) =>Number(s.replace(/[.,](?=\d{3}(?:[.,]|$))/g, ''));
const COUNT_TOKEN = /^(?:\d{1,3}(?:[.,]\d{3})+|\d+)$/;
const ITEM_TOKEN = /^[A-Z]{0,4}-?\d+[.)]*$/;
const WORD_TOKEN = /^[A-Za-z][A-Za-z/.'’-]*$/;
// (also a concentration: "Rocuronium 10 mg/mL" is never 10 of unit "mg/mL", PS 101007)
const STRENGTH_TOKEN = /^(?:mg|mcg|µg|g|gm|grams?|ml|l|iu|units?|meq|mmol|%)(?:\/[\d.]*\s*(?:ml|l|g|kg|dose|tab\w*|cap\w*))?\.?,?$/i;

/** A row read by its table's header: the columns before the description from the left, those after it from the
 * right (an empty cell is skipped: an amount can only fill a price or total, a whole number the quantity), e.g.
 * "1 btl Amoxicillin ... 60ml/Oral 22,752 78.00 1,774,656.00" under "Item No. | Unit | Item Description |
 * Quantity | Unit Cost | Total Cost". null when the page has no header or the row has no quantity this way. */
function byHeader(lines, n, given) {
  let columns = given || headerFor(lines, n);
  if (!columns) return null;
  if (columns.includes('abc')) columns = columns.map((c) => (c === 'abc' ? abcColumn(lines, n, columns) : c));
  const read = (text) => {
    // Delivery text after the numbers also when the header has no column for it ("... 138,000.00 Fifteen (15)
    // calendar days upon receipt of an advice for delivery.", PhilGEPS 13299419)
    const tokens = text.replace(DELIVERY_TAIL, '').split(/\s+/).filter(Boolean);
    const out = { written: text };
    const middle = columns.indexOf('description');
    // From the left: Item No., Unit, Quantity written before the description
    for (const key of columns.slice(0, middle)) {
      const token = tokens[0];
      if (token == null) return null;
      if (key === 'item' && ITEM_TOKEN.test(token)) out.item_no = tokens.shift().replace(/[.)]+$/, '');
      // The Item No. alone on the line above the row ("19" / "FLUOROURACIL 50mg/mL," / "10mL VIAL 200 Vial
      // 13,600.00" under "... Qty Unit of Issue Total ABC", PS 114450)
      else if (key === 'item' && LONE_NUMBER.test(lines[n - 1] || '')) out.item_no = lines[n - 1];
      else if (key === 'quantity' && COUNT_TOKEN.test(token)) out.quantity = num(tokens.shift().replace(/\./g, ''));
      else if (key === 'unit' && WORD_TOKEN.test(token) && !STRENGTH_TOKEN.test(token)) {
        out.unit = tokens.shift();
        if (/^pre-?filled$/i.test(out.unit) && /^syringes?$/i.test(tokens[0] || '')) out.unit += ` ${tokens.shift()}`;
      } else if (key !== 'text') return null;
    }
    // From the right: Quantity, Unit, Unit Cost, Total after the description; an empty cell is skipped
    for (const key of columns.slice(middle + 1).reverse()) {
      const token = tokens.at(-1);
      if (token == null) break;
      if (key === 'bid') continue;
      if (key === 'delivery') {
        if (COUNT_TOKEN.test(token) || /^[-–—]$/.test(token)) tokens.pop();
      } else if (key === 'text') {
        // A text cell after the numbers ("Fifteen (15) calendar days" under Delivery Schedule): its words go. One
        // before them (an empty Brand column, PhilGEPS 13309750) holds the description's end, kept
        // Only after a row's amounts: a row without them on its line keeps its words ("68 Amikacin 250 mg/mL, 2 mL"
        // is not quantity 2, PhilGEPS 13292520)
        const numbersRead = out.total != null || out.unit_price != null || out.quantity != null;
        const hasAmounts = tokens.some((t) => MONEY_TOKEN.test(t));
        while (!numbersRead && hasAmounts && tokens.length && !MONEY_TOKEN.test(tokens.at(-1)) && !COUNT_TOKEN.test(tokens.at(-1))) tokens.pop();
      } else if ((key === 'total' || key === 'price') && MONEY_TOKEN.test(token)) out[key === 'total' ? 'total' : 'unit_price'] = money(tokens.pop());
      // An amount the scan garbled ("3IRS.000.00" for 385,000.00, PS 108640): its cell is set aside, the amount
      // worked out from the others
      else if ((key === 'total' || key === 'price') && GARBLED_MONEY.test(token)) tokens.pop();
      else if (key === 'quantity' && COUNT_TOKEN.test(token) && !STRENGTH_TOKEN.test(tokens.at(-2) || '')) out.quantity = num(tokens.pop().replace(/\./g, ''));
      // A Quantity cell with its unit and no Unit column ("Vial 800 vial 25,600.00" under "Description Quantity
      // Total", PhilGEPS 13292520)
      else if (key === 'quantity' && !columns.includes('unit') && WORD_TOKEN.test(token) && !STRENGTH_TOKEN.test(token) && COUNT_TOKEN.test(tokens.at(-2) || '')) {
        out.unit = tokens.pop();
        out.quantity = num(tokens.pop().replace(/\./g, ''));
      }
      else if (key === 'unit' && WORD_TOKEN.test(token) && !STRENGTH_TOKEN.test(token) && out.quantity == null) {
        out.unit = tokens.pop();
        // A unit of two words right after the quantity ("3,000 Lump Sum 777,000.00", "6,000 Pre-filled Syringe ..."):
        // with only its last word taken the quantity was not found and the row's item code was read as it
        // ("4 51131508 Epoetin alfa": quantity 51,131,508; PS 161025)
        if (WORD_TOKEN.test(tokens.at(-1) || '') && !STRENGTH_TOKEN.test(tokens.at(-1)) && COUNT_TOKEN.test(tokens.at(-2) || '')) out.unit = `${tokens.pop()} ${out.unit}`;
      }
    }
    // A header the scan read only in part (no Unit Cost column found, PS 108640 "Item Nao."): an amount left ending
    // the description is the unit cost (a description never ends in an amount)
    if (out.unit_price == null && !columns.includes('price') && MONEY_TOKEN.test(tokens.at(-1) || '')) out.unit_price = money(tokens.pop());
    // An amount still ending the description: the header (carried from another table) doesn't fit this row ("2
    // 25200000 Folic Acid, 5mg 5.00 10,000" under "Description Quantity Price Total", PhilGEPS 13311929)
    if (MONEY_TOKEN.test(tokens.at(-1) || '')) return null;
    out.description = tokens.join(' ');
    if (out.quantity == null || !/[A-Za-z]/.test(out.description)) return null;
    // Several rows on one line ("Cetirizine 10 mg 500 Tablets Cinnarizine 25 mg 3000 Tablets Epinephrine ... 100
    // Ampules"): a quantity and unit inside the description with more words after them; the row rules read it
    if (new RegExp(`(?<![\\d.,])\\d[\\d,]*\\s+${KNOWN_UNIT_RE}\\s+[A-Za-z]{4,}`, 'i').test(out.description)) return null;
    // One amount in a column it can't be (the nearest header belongs to another table): a "total" under ₱0.10 a
    // unit is the unit price ("Amikacin ... 1,500 65.00"), a large "unit price" on a sizeable quantity the total
    if (out.total != null && out.unit_price == null && out.total / out.quantity < MIN_UNIT_PRICE) [out.unit_price, out.total] = [out.total, undefined];
    else if (out.unit_price != null && out.total == null && out.unit_price > LARGE_AMOUNT && out.quantity >= SIZEABLE_QUANTITY) [out.total, out.unit_price] = [out.unit_price, undefined];
    return out;
  };
  // A row whose numbers come on a line of their own below it is read whole first ("30 PLAIN NSS 1 LITER" /
  // "94,920 Bottle 60.00 5,695,200.00": the "1" of 1 liter is not the quantity)
  const whole = numbersBelow(lines, n);
  if (whole) {
    const read2 = read(whole);
    if (read2) return read2;
  }
  // A Quantity-first table whose quantity and unit OCR put on the row's second or third line ("BUPIVACAINE 0.5%" /
  // "as hydrochloride 4 ml" / "6.000 amp-vial (spinal) with 8% 69.18 413.074.00", PS 107166)
  if (columns.indexOf('quantity') < columns.indexOf('description') && !COUNT_TOKEN.test(lines[n].split(' ')[0])) {
    for (let k = n + 1; k <= n + 3 && lines[k]; k++) {
      const m = /^(\d{1,3}(?:[.,]\d{3})+|\d+)\s+([A-Za-z][A-Za-z/.'’-]*)\s+(.*\d\.\d{2}\b.*)$/.exec(lines[k]);
      if (!m || STRENGTH_TOKEN.test(m[2])) continue;
      const late = read([m[1], m[2], ...lines.slice(n, k), m[3]].join(' '));
      if (late) return { ...late, written: lines.slice(n, k + 1).join(' ') };
      break;
    }
  }
  // The row on its own line, else with the lines it continues on
  const alone = read(lines[n]);
  // Not when the line's last number is a strength going on below ("... 1" / "g Vial ...")
  if (alone && !(STRENGTH_UNIT_START.test(lines[n + 1] || '') && /\s\d[\d,]*$/.test(lines[n]))) {
    // Its price on the next line, the description wrapping (PhilGEPS 13309780)
    const priced = alone.unit_price == null && alone.total == null && (columns.includes('price') || columns.includes('total')) && pricedRow(lines, n, read);
    return priced && priced.quantity === alone.quantity ? priced : alone;
  }
  const row = rowText(lines, n);
  return row === lines[n] ? null : read(row);
}

// The numbers of a row on a line of their own: "2,100 Ampule 90.00 189,000.00" (Quantity, Unit, Unit Cost,
// Total Cost after the description's lines)
// (an amount, not a strength: "14 Chlorhexidine 0.12%, 120" is the next row, PhilGEPS 13299419)
const NUMBERS_LINE = /^\d[\d,]*\s+[A-Za-z][A-Za-z/.'’-]*(?:\s+[A-Za-z][A-Za-z/.'’-]*)?\s+\d[\d,]*\.\d{2}(?![\d%])/;
// A row's quantity, unit and amount(s) inside a line, with text before or after them ("ampule 7,000 154.00
// 1,078,000.00 Fifteen (15)", "mg/mL, 2.5mL AMPULE 200 amp 18,800.00"; a third amount column: "300 vial 800.00
// 240,000.00 120,000.00", PhilGEPS 13282441); not a strength ("10 mg 5.00")
const ROW_AMOUNTS = /(?<![\d.,])\d[\d,]*(?:\s+(?!(?:mg|mcg|µg|g|gm|ml|l|iu|units?|%)\b)[A-Za-z][A-Za-z/.'’-]*)?\s+\d[\d,]*\.\d{2}(?![\d%])(?:\s+\d[\d,]*\.\d{2}){0,2}(?:\s+[A-Za-z(].*)?$/i;
// How many lines a row of a table with a header may take (a long description broken over lines)
const ROW_LINES = 12;

/** Under a header: the row from lines[n] through its numbers line below ("31 PROPOFOL 10MG/ML," / "20ML AMPULE" /
 * "2,100 Ampule 90.00 189,000.00"), stopping before the next numbered row; null when no numbers line comes */
function numbersBelow(lines, n) {
  // A row with its own numbers ends there ("19 Sevelamer ... 54,000 18.15 980,100.00" / "LOT 2 2,395,500.00", PhilGEPS
  // 13292592)
  if (NUMBERS_LINE.test(lines[n]) || ENDS_IN_NUMBERS.test(lines[n])) return null;
  const parts = [lines[n]];
  // The next row's own line, starting with the number after this row's ("10 CalciumCarbonate 6.00 30,000 ..." after
  // "9 Bupivacaine ...", PS 94918), is never this row's numbers line
  const rowNo = leadingNumber(lines[n]);
  // (also with marks before its name: "18 **Butamirate Citrate 50mg tab ...", PhilGEPS 13269780; or its quantity
  // first: "23 4 sox Thypolleenic. paper ...", PhilGEPS 13308352)
  const nextRow = rowNo == null ? null : new RegExp(String.raw`^${rowNo + 1}[.)]?\s+(?:[*•·"'(]{0,3}[A-Za-z]{4,}|\d[\d,]*\s+[A-Za-z]{2,})`);
  for (const next of lines.slice(n + 1, n + ROW_LINES)) {
    // The next row's number alone on its line ("... 2.5mL AMPULE 200 amp 18,800.00" / "2" / "BUPIVACAINE ...", PS 114476)
    // (a lot's heading here; other form lines after the numbers test: a row's numbers may follow its bidder field,
    // "CPR & COD 15,000 pcs 158.00", PS 106895)
    if (!next || nextRow?.test(next) || (rowNo != null && LONE_NUMBER.test(next) && Number(next) === rowNo + 1) || LOT_HEADING.test(next)) break;
    // Its numbers starting with the unit or ending the description's last line, delivery text after them ("ampule
    // 7,000 154.00 1,078,000.00 Fifteen", PhilGEPS 13312124; "800mg TABLET 10,000 Tab 140,000.00", PS 114538)
    if (NUMBERS_LINE.test(next) || ROW_AMOUNTS.test(next) || (SPLIT_UNIT_END.test(parts.join(' ')) && UNIT_AMOUNTS_LINE.test(next))) return [...parts, next].join(' ');
    // The next numbered row ("49 IMATINIB ..."), not a strength going on ("100 mg tablet")
    if (/^\d{1,4}[.)]?\s+(?!(?:mg|mcg|µg|g|gm|grams?|ml|l|iu|units?|meq|mmol|%)\b)[A-Za-z]/i.test(next) || FORM_TEXT.test(next)) break;
    parts.push(next);
  }
  return null;
}

// "<qty> <unit>" alone on a line: the Quantity and Unit columns of the row below it (not a strength: "500 mg")
const QTY_UNIT_LINE = /^(\d[\d,]*)\s+(?!(?:mg|mcg|µg|g|gm|grams?|ml|l|iu|units?|meq|mmol|%)\.?$)([A-Za-z][A-Za-z/.'’]*(?:\s+syringes?)?)$/i;
const MONEY_END = /(?<![\d.,])(\d[\d,]*\.\d{2})$/;

/** A row read without a quantity whose line above is only "<qty> <unit>": QUANTITY | UNIT | DESCRIPTION | ABC/unit
 * forms whose text layer puts the quantity first, then the description, then the ABC/unit ("200 PFS" /
 * "Filgrastim 300 mcg/0.5 mL solution for injection" / "in pre-filled syringe (IV, SC) 1,500.00", PhilGEPS
 * 13298769). The unit price is the amount ending this line or one of the next two, before the next row. */
function quantityAbove(lines, n, parsed) {
  const above = QTY_UNIT_LINE.exec(lines[n - 1] || '');
  // "<Item No.> <Unit>" above a row ending in "<qty> <unit price>": the row's start broken onto the line above
  // ("1 Ampule" / "or Vial Rocuronium Br 10Mg/Ml-5Ml Iv 180 99.78", PhilGEPS 13303642)
  const ends = /(?<![\d.,])(\d[\d,]*)\s+(\d[\d,]*\.\d{2})$/.exec(lines[n]);
  if (above && ends && parsed.item_no == null && /^[a-z]/.test(lines[n])) return { ...parsed, item_no: above[1], unit: above[2], quantity: num(ends[1]), unit_price: num(ends[2]), total: undefined };
  if (parsed.quantity != null || !above) return parsed;
  if (ends) return { ...parsed, item_no: above[1], unit: above[2], quantity: num(ends[1]), unit_price: num(ends[2]) };
  // Only under a header that puts the Quantity before the Description: elsewhere "<qty> <unit>" above is the end
  // of the row before (PhilGEPS 13283536)
  const columns = headerFor(lines, n);
  if (!columns || columns.indexOf('quantity') > columns.indexOf('description')) return parsed;
  let unitPrice;
  for (const line of lines.slice(n, n + 3)) {
    if (line !== lines[n] && QTY_UNIT_LINE.test(line)) break;
    const money = MONEY_END.exec(line);
    if (money) {
      unitPrice = num(money[1]);
      break;
    }
  }
  return { ...parsed, quantity: num(above[1]), unit: above[2], ...(unitPrice != null && { unit_price: unitPrice }) };
}

function rowColumns(lines, n) {
  const parsed = readRow(lines, n);
  if (parsed.unit_price != null) return parsed;
  const itemNo = itemNumberOf(lines, n);
  // The row read with its Item No. as the quantity, or with no quantity: read again without that number; no
  // quantity if none is left
  if (itemNo == null || (parsed.quantity != null && parsed.quantity !== itemNo)) return itemNo == null || parsed.item_no != null ? parsed : { ...parsed, item_no: String(itemNo) };
  const read = (text) => {
    const rest = text.replace(LEADING_NUMBER, '');
    const columns = parseItemLine(rest);
    // Item | Description | Quantity with no unit: the bare number ending the row ("28 Cetirizine 10mg/tablet X 100
    // 340"), not a pack size; of two, the first ("51 Cetirizine 10mg/tablet 2,500 10": Quantity, then Estimated
    // Cost per Item)
    // Not when the next line starts with a strength's unit: "69 Cefepime hydrochloride 1" / "g Vial ..." is 1 g
    const strengthGoesOn = text === lines[n] && STRENGTH_UNIT_START.test(lines[n + 1] || '');
    const bare = columns.quantity == null && !strengthGoesOn && /(?<![x×/]\s?)(?<=\s)(\d[\d,]*)(?:\s+\d[\d,]*)?$/i.exec(rest);
    const found = bare ? { description: rest.slice(0, bare.index).trim(), quantity: num(bare[1]) } : columns;
    return { ...found, item_no: String(itemNo), written: text };
  };
  const alone = read(lines[n]);
  const row = rowText(lines, n);
  const whole = row === lines[n] ? alone : read(row);
  return whole.quantity != null ? whole : alone;
}

/** The row of lines[n] read with the lines it continues on (rowText) when that gives it a price or total, else null */
function pricedRow(lines, n, readText) {
  const row = rowText(lines, n);
  if (row === lines[n]) return null;
  const read = readText(row);
  return read && (read.unit_price != null || read.total != null) ? { ...read, written: row } : null;
}

function readRow(lines, n) {
  const own = { ...parseItemLine(lines[n]), written: lines[n] };
  if (own.unit_price != null) {
    // Its unit and total on the next line ("... 5.00 10,000" / "tablet/capsule 50,000.00", PhilGEPS 13311929)
    const withTotal = own.total == null && own.quantity != null && pricedRow(lines, n, (row) => parseItemLine(row));
    return withTotal && withTotal.quantity === own.quantity && withTotal.total != null ? withTotal : own;
  }
  // A row with its quantity whose description wraps and whose price ends the next line ("48 200 Vial Heparin
  // ... Solution for Injection" / "(IV/SC), 5mL Vial 316.80", PhilGEPS 13309780): read with that line
  const priced = own.quantity != null && own.total == null && pricedRow(lines, n, (row) => parseItemLine(row));
  if (priced && priced.quantity === own.quantity) return priced;
  // "<row no.> <unit> <description> <qty>": its own reading takes the row number as the quantity
  if (!ROW_NO_UNIT.test(lines[n]) && (own.quantity != null || ENDS_IN_NUMBER.test(lines[n]))) return own;
  const row = rowText(lines, n);
  const whole = row === lines[n] ? {} : { ...parseItemLine(row), written: row };
  return whole.quantity != null ? whole : own;
}

/** "<description> <quantity> [unit] <amount>" with no quantity read otherwise ("68 Cefazolin sodium 1 g Vial 70
 * 10,500.00", "18 Cetirizine 10mg tablet 3000 pcs 2,100.00", "1 Amikacin ... 2ml 100 vial 215.00"): the whole number
 * before the amount (and its unit) is the quantity; the amount is the total or the unit price (TOTAL_AT_LEAST) */
function oneAmount(line, parsed, rawLine = line) {
  if (parsed.quantity != null) return amountAfterDescription(rawLine, parsed);
  const m = /^(.*[A-Za-z].*?)\s+(\d{1,3}(?:,\d{3})+|\d+)(?:\s+([A-Za-z][A-Za-z/.'’-]*))?\s+(\d[\d,]*\.\d{2})$/.exec(line);
  if (!m) return parsed;
  const [, before, qtyText, unit, amountText] = m;
  // Not a strength ("... 500 mg 200.00") nor a number glued to the description's last word
  if (unit && /^(?:mg|mcg|g|gm|ml|l|iu|units?|%)\.?$/i.test(unit)) return parsed;
  const quantity = num(qtyText);
  const amount = num(amountText);
  if (!quantity) return parsed;
  const isTotal = amountIsTotal(amount, quantity, `${before} ${unit || ''}`);
  const item = /^(\d{1,4}(?:\.\d{1,2})?)[.)]?\s+/.exec(before);
  return {
    ...parsed,
    ...(item && { item_no: item[1] }),
    description: item ? before.slice(item[0].length) : before,
    quantity,
    ...(unit && { unit }),
    ...(isTotal ? { total: amount } : { unit_price: amount }),
  };
}

// Tablets, capsules, pieces cost little each: a large amount coming to ₱100 or less each is their total. Vials,
// ampules, syringes, bottles: the amount is the unit price (Sugammadex "40 vial 5,818.00") unless it can't be
function amountIsTotal(amount, quantity, text) {
  const cheap = !INJECTABLE_FORM.test(text);
  return amount > LARGE_AMOUNT || (cheap && amount >= TOTAL_AT_LEAST && amount / quantity >= TOTAL_PER_UNIT_AT_LEAST && amount / quantity <= CHEAP_UNIT_PRICE_UP_TO);
}

// "<quantity> <unit> <description> <one amount>": the quantity came first, so the amount was left at the end of the
// description ("20000 tablet Sevelamer 800mg tablet 692,600.00" under "Approved Budget for the Contract (ABC)", a
// header the text layer prints after the row; PS 152976). Only when the line as written ends with that amount (before
// any clean-up), so a strength or pack ("... 2.50 mg", "... 10.00 mL") never becomes a price
function amountAfterDescription(line, parsed) {
  if (parsed.unit_price != null || parsed.total != null || !(parsed.quantity > 0)) return parsed;
  const m = /^(.*[A-Za-z].*?)\s+(\d[\d,]*\.\d{2})$/.exec(parsed.description || '');
  if (!m || !line.trimEnd().endsWith(m[2])) return parsed;
  const amount = num(m[2]);
  // Another amount in the description ("Loratadine 10 mg tablet 1.000 2.00 2,000.00") is a row this can't read
  if (!(amount > 0) || /\d\.\d{2}\b/.test(m[1])) return parsed;
  // The first number may be the row number of a price list ("56 Ampule Atracurium ... 400.00", PS 158352): only a
  // quantity no row number reaches (1,000 or more) or an amount that is clearly its line total is taken
  const isTotal = amountIsTotal(amount, parsed.quantity, `${m[1]} ${parsed.unit || ''}`);
  if (!isTotal && parsed.quantity < ROW_NUMBER_BELOW) return parsed;
  return { ...parsed, description: m[1], ...(isTotal ? { total: amount } : { unit_price: amount }) };
}
const ROW_NUMBER_BELOW = 1000;

// A heading or place in capitals after a row's last amount ("... 2,150.00 ANTIBACTERIALS", "... 1,038.00 LOT 3: ORAL
// MEDICINES: TABLETS/CAPSULES", "... 2,000.00 GSO WAREHOUSE /"; PS 106978, PhilGEPS 13299861, 13298409)
const HEADING_TAIL = /(\d\.\d{2})\s+[A-Z][A-Z0-9 :;&,/()'.-]{4,}$/;
// A page's margin stamps and signatures scanned after a row's last amount ("... 226 vial 108,480.00 BF", "69,531.00
// zo", "2,051.30 =", PS 114413): up to three bits of one to three characters, none a unit ("... 2.50 tab" stays)
const MARGIN_MARKS = /(\d\.\d{2})((?:\s+[^\s\d]{1,3}){1,3})\s*$/;
// "Ampule/ vial": one unit (PS 114413)
const SPLIT_UNIT = /\b(amp(?:ule|oule)?s?|vials?)\s*\/\s+(amp(?:ule|oule)?s?|vials?)\b/gi;
const withoutMarginMarks = (line) => {
  const m = MARGIN_MARKS.exec(line);
  return m && !new RegExp(String.raw`\s(?:${KNOWN_UNIT_RE})(?:\s|$)`, 'i').test(`${m[2]} `) ? line.slice(0, m.index + m[1].length) : line;
};

// Amounts in an Excel list carry no centavos ("... vial 800 1100 880000", PS 119066): the last three numbers are the
// row's quantity, unit price and total only when they multiply out exactly
const PLAIN_AMOUNTS = /^(.*[A-Za-z)]\S*\s+)(\d[\d,]*)\s+(\d[\d,]*(?:\.\d+)?)\s+(\d[\d,]*(?:\.\d+)?)$/;
const withCentavos = (line) => {
  const m = PLAIN_AMOUNTS.exec(line);
  if (!m || /\.\d{2}$/.test(m[3]) && /\.\d{2}$/.test(m[4])) return line;
  const [, rest, qty, price, total] = m;
  if (num(qty) < 2 || num(price) <= 0 || Math.abs(num(qty) * num(price) - num(total)) >= 0.005) return line;
  return `${rest}${qty} ${num(price).toFixed(2)} ${num(total).toFixed(2)}`;
};

export function parseItemLine(fullLine) {
  const line = withCentavos(withoutMarginMarks(fullLine.replace(DELIVERY_TAIL, '').replace(HEADING_TAIL, '$1'))).replace(SPLIT_UNIT, '$1/$2');
  // A price cell of which the scan kept one digit ("8800 vial 5 514,800.00" for 58.50, PS 114413): the number before
  // the unit is the quantity when the total divides by it to the centavo; the price is worked out
  const lostPrice = new RegExp(String.raw`^(.*?)\s(\d[\d,]*)\s+(${KNOWN_UNIT_RE})\s+\d\s+(\d[\d,]*\.\d{2})$`, 'i').exec(line);
  if (lostPrice && num(lostPrice[2]) > 9 && Number.isInteger(Math.round((num(lostPrice[4]) / num(lostPrice[2])) * 1e6) / 1e4)) {
    const item = /^(\d{1,4})[.)]?\s+/.exec(lostPrice[1]);
    return { ...(item && { item_no: item[1] }), description: item ? lostPrice[1].slice(item[0].length) : lostPrice[1], quantity: num(lostPrice[2]), unit: lostPrice[3], total: num(lostPrice[4]) };
  }
  // A total the scan cut short ("2,000 bottles 275.00 550" for 550,000.00, PhilGEPS 13316949): read without it when
  // quantity × unit price starts with its digits; the total is then worked out
  const cutTotal = /^(.*\s(\d[\d,]*)\s+[A-Za-z][A-Za-z/.'’-]*\s+(\d[\d,]*\.\d{2}))\s+(\d{2,})$/.exec(line);
  if (cutTotal && String(Math.round(num(cutTotal[2]) * num(cutTotal[3]))).startsWith(cutTotal[4])) {
    const read = parseItemLine(cutTotal[1]);
    if (read.quantity === num(cutTotal[2])) return read;
  }
  // A third amount column after Unit Price and Total ("400 ampule / vial 72.00 28,800.00 14,400.00", PhilGEPS
  // 13282441): read without it when the quantity, unit price and total add up
  const third = /^(.*\s\d[\d,]*\.\d{2}\s+\d[\d,]*\.\d{2})\s+\d[\d,]*\.\d{2}$/.exec(line);
  if (third) {
    const two = parseItemLine(third[1]);
    if (two.unit_price != null && adds(two.quantity, two.unit_price, two.total)) return two;
  }
  const parsed = parseItemColumns(line);
  // A priced row is taken as is when its quantity × unit price gives its total (a row whose own numbers
  // never add up keeps these columns)
  if (parsed.unit_price != null && adds(parsed.quantity, parsed.unit_price, parsed.total)) return parsed;
  // Any other layout ending in "<unit price> <total>": the quantity is the number that times the unit price
  // gives the total, the one nearest the price when several do, e.g. "500 TABLET Amlodipine 5 mg Tablet 2
  // 1,000.00", or "55100000 vial Vancomycin ..., 1gram 3000 450.00 1,350,000.00" (55100000 is a stock number)
  const tail = /^(.*\S)\s+([\d,]+(?:\.\d+)?)\s+([\d,]+\.\d{2})$/.exec(line);
  if (!tail) return oneAmount(line, priceBeforeQuantity(line, parsed), fullLine);
  const [, rest, priceText, totalText] = tail;
  // "... <unit price> <quantity> <total>" ("9 Bupivacaine 0.5%, 5ml Solution for 350.00 2,000 700,000.00", PS 94918):
  // a whole number between two amounts is the quantity
  if (!priceText.includes('.') && /\d\.\d{2}$/.test(rest)) {
    const swapped = priceBeforeQuantity(line, parsed);
    if (swapped.quantity === num(priceText)) return swapped;
  }
  const total = num(totalText);
  // A scan that dropped the unit price's decimal point ("5 vial 75000 3,750.00" for 750.00, "660 vial 171200
  // 1,129,920.00" for 1,712.00, PS 114413): the quantity before it times the price read with its point gives the
  // total to the centavo
  const pointless = !priceText.includes('.') && new RegExp(`(?<![\\d.,])(\\d[\\d,]*)(?:\\s+${KNOWN_UNIT_RE})?$`, 'i').exec(rest);
  if (pointless && Math.abs(num(pointless[1]) * (num(priceText) / 100) - total) < 0.005 && num(pointless[1]) > 0) {
    const before = rest.slice(0, pointless.index).trim();
    const item = /^(\d{1,4}(?:\.\d{1,2})?)[.)]?\s+/.exec(before);
    const unit = new RegExp(`(${KNOWN_UNIT_RE})$`, 'i').exec(rest)?.[1];
    return { ...(item && { item_no: item[1] }), description: item ? before.slice(item[0].length) : before, quantity: num(pointless[1]), ...(unit && { unit }), unit_price: num(priceText) / 100, total };
  }
  const unitPrice = num(priceText);
  const quantity = (rest.match(/\d[\d,]*/g) || []).map(num).findLast((q) => adds(q, unitPrice, total));
  if (quantity == null) {
    // "<description> <quantity> <unit price> <total>" whose numbers don't multiply out (a total over 12 months:
    // "33.01 Amikacin sulfate 250mg/ml, 2ml ampule 2,000 235.00 5,640,000.00", Philippine Heart Center): the
    // whole number right before the unit price is the quantity
    const before = parsed.quantity == null && /^(.*[A-Za-z].*?)\s+(\d[\d,]*)$/.exec(rest);
    if (!before || STRENGTH_UNIT_START.test(priceText)) return oneAmount(line, parsed, fullLine);
    const item = /^(\d{1,4}(?:\.\d{1,2})?)[.)]?\s+/.exec(before[1]);
    const description = item ? before[1].slice(item[0].length) : before[1];
    const unit = /([A-Za-z]+)$/.exec(description)?.[1];
    return { ...parsed, ...(item && { item_no: item[1] }), description, quantity: num(before[2]), ...(unit && KNOWN_UNIT_WORD.test(unit) && { unit }), unit_price: unitPrice, total };
  }
  // "<stock no.> <unit> <description> <quantity>" (PhilGEPS RFQ tables: Stock/Property No. | Unit | Description | Qty)
  const stock = /^(\S*\d\S*)\s+([A-Za-z][A-Za-z.'’]*)\s+(.+?)\s+([\d,]+)$/.exec(rest);
  if (stock && num(stock[4]) === quantity) {
    // Only a real unit word is the unit ("13 Cetirizine 10 mg Tablet tablet 15,000 ...": Cetirizine is the product)
    if (KNOWN_UNIT_WORD.test(stock[2])) return { item_no: stock[1], unit: stock[2], description: stock[3], quantity, unit_price: unitPrice, total };
    const unit = new RegExp(`(${KNOWN_UNIT_RE})$`, 'i').exec(stock[3])?.[1];
    return { item_no: stock[1], ...(unit && { unit }), description: `${stock[2]} ${stock[3]}`, quantity, unit_price: unitPrice, total };
  }
  const base = parseItemColumns(rest);
  return { ...base, description: base.description || rest, quantity: adds(base.quantity, unitPrice, total) ? base.quantity : quantity, unit_price: unitPrice, total };
}

// "... <unit price> <quantity> <unit> <total>", e.g. "1 092600000 Lapatinib 250mg tablet, bottle of 30's 12,375.00 90
// Bottle 1,113,750.00": the quantity is the whole number that times a price on the line gives the total
function priceBeforeQuantity(line, parsed) {
  const end = /^(.*\S)\s+(\d[\d,]*\.\d{2})$/.exec(line);
  if (!end) return parsed;
  const total = num(end[2]);
  const prices = (end[1].match(/\d[\d,]*\.\d{2}/g) || []).map(num);
  // A whole number, also with a dot between thousands (OCR's "7.826" for 7,826: "7.826 1050.00 ~ 8,217,300.00")
  const whole = (s) => Number(s.replace(/[.,]/g, ''));
  for (const unitPrice of prices) {
    const m = [...end[1].matchAll(/(?<![\d.,])(\d{1,3}(?:[.,]\d{3})+|\d+)(?![\d.,])(?:\s+([A-Za-z][A-Za-z/-]*(?:\s+syringes?)?))?/g)].findLast((x) => adds(whole(x[1]), unitPrice, total));
    if (!m) continue;
    // The name is what comes before the unit price, without the Item No. and Stock No. ("1 23800000 FILGRASTIM 300
    // mcg/ 0.5 ml 1,225.00 259 pre-filled syringes 317,275.00", PhilGEPS 13311841)
    const at = end[1].lastIndexOf(end[1].match(/\d[\d,]*\.\d{2}/g).find((p) => num(p) === unitPrice), m.index);
    const name = at > 0 && at < m.index ? end[1].slice(0, at).trim().replace(/^\d{1,4}[.)]?\s+(?:\d{6,}\s+)?/, '') : null;
    return { ...parsed, ...(name && /[A-Za-z]/.test(name) && { description: name }), quantity: whole(m[1]), unit: m[2] || parsed.unit, unit_price: unitPrice, total };
  }
  return parsed;
}

function parseItemColumns(line) {
  // Item numbers may carry a letter code, e.g. "DM14"
  const ITEM = String.raw`([A-Z]{0,4}-?\d+)[.)]*`;
  // "Ampule/Vial" too
  const UNIT = String.raw`([A-Za-z][A-Za-z.'’]*(?:\/[A-Za-z]+)?)`;
  // A quantity is a whole number starting with a digit: a lone "," left by OCR is not one, nor an amount with
  // centavos ("3 293,100.00 Oxaliplatin ..." is a price, the quantity is further on)
  const QTY = String.raw`(\d[\d,]*)(?![.\d])`;
  const PRICE = String.raw`([\d,]+\.\d{2})`;
  // Item | Quantity | Unit | Description | Unit Price | Total
  const priced = new RegExp(`^${ITEM}\\s+${QTY}\\s+${UNIT}\\s+(.+?)\\s+${PRICE}\\s+${PRICE}$`).exec(line);
  if (priced) return { item_no: priced[1], quantity: num(priced[2]), unit: priced[3], description: priced[4], unit_price: num(priced[5]), total: num(priced[6]) };
  // A whole quantity, also with a dot between thousands (OCR's "27.100" for 27,100)
  const COUNT = String.raw`(\d{1,3}(?:[.,]\d{3})+(?![.,]?\d)|\d+(?![.,]?\d))`;
  const count = (s) => Number(s.replace(/[.,]/g, ''));
  // Item | Description | Unit Price | Quantity | Unit: "1 Capecitabine 500mg ... (VAT EXEMPT) 14.23 27.100 tab"
  // (also a two-part unit: "97.00 4,800 ampule/vial", "1,225.00 259 pre-filled syringe", PhilGEPS 13311929, 13311841;
  // the Stock No. after the Item No. is not part of the name: "1 3100000 Amikacin Sulfate, ...")
  const priceQty = new RegExp(`^${ITEM}\\s+(.+?)\\s+${PRICE}\\s+${COUNT}\\s+(?!(?:mg|ml|mcg|g|gm|kg|l|iu|units?|%)\\.?$)([A-Za-z]{1,12}(?:[/-][A-Za-z]{1,12})*\\.?(?:\\s+syringes?)?)$`, 'i').exec(line);
  if (priceQty) return { item_no: priceQty[1], description: priceQty[2].replace(/^\d{6,}\s+/, ''), unit_price: num(priceQty[3]), quantity: count(priceQty[4]), unit: priceQty[5] };
  // The same with its unit on the next line ("2 25200000 Folic Acid, 5mg 5.00 10,000" / "tablet/capsule 50,000.00"):
  // the Stock No. is never the quantity
  const stockPriceQty = new RegExp(`^${ITEM}\\s+\\d{6,}\\s+(.*[A-Za-z].*?)\\s+${PRICE}\\s+${COUNT}$`, 'i').exec(line);
  if (stockPriceQty) return { item_no: stockPriceQty[1], description: stockPriceQty[2], unit_price: num(stockPriceQty[3]), quantity: count(stockPriceQty[4]) };
  // Item | ABC Total | Description | Quantity | Unit: "1 650,000.00 Idarubicin (as hydrochloride) powder, 5 mg vial 100 vial"
  const totalFirst = new RegExp(`^${ITEM}\\s+${PRICE}\\s+(.*[A-Za-z].*?)\\s+${COUNT}\\s+(?!(?:mg|ml|mcg|g|gm|kg|l|iu|units?|%)\\.?$)([A-Za-z]{1,12}\\.?)$`, 'i').exec(line);
  if (totalFirst) return { item_no: totalFirst[1], total: num(totalFirst[2]), description: totalFirst[3], quantity: count(totalFirst[4]), unit: totalFirst[5] };
  // Item | Quantity | Unit | Description, e.g. "21. 5000 TAB LOSARTAN 100 MG"
  const qtyFirst = new RegExp(`^${ITEM}\\s+${QTY}\\s+${UNIT}\\s+(.+)$`).exec(line);
  if (qtyFirst) {
    // The row's amount after the description ("20 2000 Box Cetirizine ... Box of 100's 1,125.00", PhilGEPS 13309750):
    // the unit price, or the total when large on a sizeable quantity
    const [, item, qtyText, unit, rest] = qtyFirst;
    const quantity = num(qtyText);
    // Item | Qty | Unit | ABC | Description: the amount before the description is the row's ("42 30,000 tablet
    // 555,000.00 Capecitabine 500 mg Tablet", "17 400 vial 23,400.00 Cefepime ...", PhilGEPS 13296270, 13295470,
    // 13298283): the line's total unless only the unit price makes sense (a description never starts with an amount)
    const lead = /^(\d{1,3}(?:,\d{3})+\.\d{2}|\d+\.\d{2})(?![\d%])\s+(?!(?:mg|mcg|g|gm|ml|l|iu|%)\b)(.*[A-Za-z].*)$/i.exec(rest);
    if (lead && quantity > 0) {
      const amount = num(lead[1]);
      const row = { description: lead[2], unit };
      const asPrice = sensibleUnitPrice(amount, row) && !sensibleUnitPrice(amount / quantity, row);
      return { item_no: item, quantity, unit, description: lead[2], ...(asPrice ? { unit_price: amount } : { total: amount }) };
    }
    const end = /^(.*[A-Za-z].*?)\s+(\d[\d,]*\.\d{2})$/.exec(rest);
    if (!end) return { item_no: item, quantity, unit, description: rest };
    const amount = num(end[2]);
    const isTotal = amount > LARGE_AMOUNT && quantity >= SIZEABLE_QUANTITY;
    return { item_no: item, quantity, unit, description: end[1], ...(isTotal ? { total: amount } : { unit_price: amount }) };
  }
  // Item | Description | Quantity | Unit, e.g. "9 MIDAZOLAM 5MG/ML AMPULE 10’S 40 BX"
  const qtyLast = new RegExp(`^${ITEM}\\s+(.+?)\\s+(\\d[\\d,]*)\\s+(?!(?:mg|ml|mcg|g|gm|kg|l|iu|units?|%)\\.?$)([A-Za-z]{1,12}\\.?)$`, 'i').exec(line);
  if (qtyLast) return { item_no: qtyLast[1], description: qtyLast[2], quantity: num(qtyLast[3]), unit: qtyLast[4] };
  // Item | Description | Unit | Quantity, the unit a pack: "16.Cetirizine, 10mg, tablet, 100's box 50", "74
  // Loratadine 10mg/ tab, 100's/ box box 21"
  const packQty = /^(\d{1,3})[.)]*\s*([A-Za-z].*?)\s+(box(?:es)?|bx|bottles?|btls?|bots?|vials?|amp(?:ule|oule)?s?|packs?|tubes?|sachets?|bags?)\.?\s+(\d[\d,]*)$/i.exec(line);
  if (packQty) return { item_no: packQty[1], description: packQty[2], unit: packQty[3], quantity: num(packQty[4]) };
  // The remaining layouts have no fixed column order, so their unit must be a known one
  const KNOWN_UNIT = `(${KNOWN_UNIT_RE})`;
  // Item | Unit | Description | Quantity, e.g. "40 box Loratidine 10 mg Tablet 100's 150": the first number is the
  // row's number, the last one the quantity (not a pack size such as "x 100")
  const unitFirst = new RegExp(`^(\\d{1,3})[.)]*\\s+${KNOWN_UNIT}\\s+(.*[A-Za-z].*?)(?<![x×/])\\s+(\\d[\\d,]*)$`, 'i').exec(line);
  if (unitFirst) return { item_no: unitFirst[1], unit: unitFirst[2], description: unitFirst[3], quantity: num(unitFirst[4]) };
  // Item | Unit | Description | Quantity | Unit Price: "10 Tablet Capecitabine 500Mg In Blister Or Foil Pack 3,000 19.00"
  const unitFirstPriced = new RegExp(`^(\\d{1,3})[.)]*\\s+${KNOWN_UNIT}\\s+(.*[A-Za-z].*?)\\s+${COUNT}\\s+${PRICE}$`, 'i').exec(line);
  if (unitFirstPriced) {
    // The amount is the unit price ("3,000 19.00") or the ABC total ("32 box Cetirizine 10mg ... 100 336,000.00": a
    // box at ₱336,000 is not a price): a large amount on a sizeable quantity is the total
    const quantity = count(unitFirstPriced[4]);
    const amount = num(unitFirstPriced[5]);
    const isTotal = amount > LARGE_AMOUNT && quantity >= SIZEABLE_QUANTITY;
    return { item_no: unitFirstPriced[1], unit: unitFirstPriced[2], description: unitFirstPriced[3], quantity, ...(isTotal ? { total: amount } : { unit_price: amount }) };
  }
  // Unit | Quantity | Description ("Tablet 2,500 Cetirizine 10mg/tablet", once its Item No. is set aside)
  const unitQty = new RegExp(`^${KNOWN_UNIT}\\s+${QTY}\\s+(.*[A-Za-z].*)$`, 'i').exec(line);
  if (unitQty) return { unit: unitQty[1], quantity: num(unitQty[2]), description: unitQty[3] };
  // Unit | Description | Quantity: such a row once its Item No. is set aside ("Boxes Losartan 50mg/tab (60’s) 105")
  const unitDesc = new RegExp(`^${KNOWN_UNIT}\\s+(.*[A-Za-z].*?)(?<![x×/])\\s+(\\d[\\d,]*)$`, 'i').exec(line);
  if (unitDesc) return { unit: unitDesc[1], description: unitDesc[2], quantity: num(unitDesc[3]) };
  const descPriced = new RegExp(`^${ITEM}\\s+(.+?)\\s+${QTY}\\s+${KNOWN_UNIT}\\s+${PRICE}\\s+${PRICE}$`, 'i').exec(line);
  if (descPriced) return { item_no: descPriced[1], description: descPriced[2], quantity: num(descPriced[3]), unit: descPriced[4], unit_price: num(descPriced[5]), total: num(descPriced[6]) };
  const noItem = new RegExp(`^${QTY}\\s+${KNOWN_UNIT}\\s+(.+)$`, 'i').exec(line);
  if (noItem) return { quantity: num(noItem[1]), unit: noItem[2], description: noItem[3] };
  const descNoItem = new RegExp(`^(.*[A-Za-z].*?)\\s+(\\d[\\d,]*)\\s+${KNOWN_UNIT}$`, 'i').exec(line);
  if (descNoItem) return { description: descNoItem[1], quantity: num(descNoItem[2]), unit: descNoItem[3] };
  return {};
}

// ---------- bid data sheet ----------

const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
// (a month by its name: "1-lot/792,000 kg" is no date, PhilGEPS 13296270)
const MONTH_NAME = String.raw`(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?`;
const DATE = String.raw`(?:[A-Z][a-z]+\.? \d{1,2},? \d{4}|\d{1,2}(?:st|nd|rd|th)? (?:day of )?[A-Z][a-z]+,? \d{4}|\d{1,2}[-/ ]${MONTH_NAME}[-/ ]\d{2,4}|\d{1,2}\/\d{1,2}\/\d{2,4})`;

// The first passage after one of the words that also holds the expected kind of value, cut to ~220
// characters at a sentence end, e.g. "Pre-Bid Conference: October 30, 2026, 1:30 PM via Zoom"
// A schedule date (pre-bid, opening, deadline) is never a form's revision date ("HOPSS-PROC-F-23 Rev.2 July 8, 2024
// Page 6 of 7" in a checklist footer after "opening of bids", PhilGEPS 13316995) nor more than a year in the past:
// such a passage is skipped and the next one read ("9) Bid opening shall be on November 19, 2026; 9:00 am")
const STALE_DATE_MS = 365 * 24 * 60 * 60 * 1000;
function scheduleDateOk(window) {
  const m = new RegExp(DATE).exec(window);
  if (!m) return true;
  if (/\brev(?:ision)?\.?\s*(?:no\.?\s*)?\d*\s*[,:-]?\s*$/i.test(window.slice(Math.max(0, m.index - 20), m.index))) return false;
  const at = Date.parse(m[0].replace(/(\d)(?:st|nd|rd|th)/, '$1').replace(/ day of /, ' '));
  return !Number.isFinite(at) || Date.now() - at < STALE_DATE_MS;
}

function passage(text, words, value) {
  const re = new RegExp(words, 'gi');
  for (let m; (m = re.exec(text)); ) {
    const window = text.slice(m.index, m.index + 260);
    // (a sentence also ends before a numbered clause: "... the bid opening. 2) The VSMMC ...")
    const cut = window.search(/(?<=\S{3}[.;])\s+(?:[A-Z]|\d{1,2}[.)]\s)/);
    // The value in the words' own sentence: "... before the bid opening. 2) The VSMMC now invites ... December 31,
    // 2027" is not a bid opening date (PhilGEPS 13316995)
    if (cut >= 0 && cut <= m[0].length + 2) continue;
    const scope = cut > 40 ? window.slice(0, cut) : window.slice(0, 220);
    if (!new RegExp(value, 'i').test(scope)) continue;
    if (value === DATE && !scheduleDateOk(scope)) continue;
    return clean(scope);
  }
  return null;
}

export function readBidDataSheet(text) {
  return {
    prebid_conference: passage(text, 'pre-?bid conference', DATE),
    bid_opening: passage(text, 'opening of (?:the )?bids|bid opening', DATE),
    bid_submission_deadline: passage(text, 'deadline (?:for|of) (?:the )?submission|submission of bids|bids must be (?:delivered|submitted)|submit (?:their|your) (?:bids|quotations?)', DATE),
    delivery_period: passage(text, 'delivery (?:period|schedule|time|of (?:the )?goods)', String.raw`\d+\s*(?:calendar\s+|working\s+)?days|${DATE}`),
    bid_validity: passage(text, 'bid validity|bids shall be valid|valid (?:for|until)', String.raw`\d+\s*(?:calendar\s+)?days|${DATE}`),
    bid_security: passage(text, 'bid securing declaration|bid security', String.raw`\d+(?:\.\d+)?\s*%|php|₱|declaration`),
  };
}

// ---------- reading a file ----------

const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const xmlText = (xml) =>
  xml
    .replace(/<w:tab\/>/g, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(amp|lt|gt|quot|apos|#\d+);/g, (m, e) => (e[0] === '#' ? String.fromCharCode(Number(e.slice(1))) : XML_ENTITIES[e]));

// Word: paragraphs are lines; a table row (its cells side by side) is one line, like a PDF table row
async function docxText(zip) {
  const xml = (await zip.file('word/document.xml')?.async('string')) || '';
  const rows = xml.replace(/<w:tr[ >][\s\S]*?<\/w:tr>/g, (row) =>
    `${(row.match(/<w:tc[ >][\s\S]*?<\/w:tc>/g) || []).map((cell) => clean(xmlText(cell.replace(/<\/w:p>/g, ' ')))).filter(Boolean).join(' ')}</w:p>`
  );
  return xmlText(rows.replace(/<\/w:p>/g, '\n'));
}

// Excel: every sheet row is one line (cells in column order)
async function xlsxText(zip) {
  const shared = ((await zip.file('xl/sharedStrings.xml')?.async('string')) || '').match(/<si>[\s\S]*?<\/si>/g) || [];
  const strings = shared.map((si) => xmlText(si));
  const lines = [];
  for (const name of Object.keys(zip.files).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort()) {
    const xml = await zip.file(name).async('string');
    for (const row of xml.match(/<row[ >][\s\S]*?<\/row>/g) || []) {
      const cells = (row.match(/<c [^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) || []).map((c) => {
        const value = /<v>([\s\S]*?)<\/v>/.exec(c)?.[1] ?? xmlText(/<is>([\s\S]*?)<\/is>/.exec(c)?.[1] || '');
        return / t="s"/.test(c) ? strings[Number(value)] || '' : value;
      });
      const line = clean(cells.join(' '));
      if (line) lines.push(line);
    }
  }
  return lines.join('\n');
}

// Each file's text as read (pages, after OCR), kept in document_text (schema.sql) so a reading again (a rule
// changed, a new Sync, the keep-alive's turn) never downloads the same file again (user 2026-11-19: "Read each
// document once"; re-readings were most of the 2.7 GB of files downloaded in November). Gzipped: about a tenth of
// the file. Bump TEXT_VERSION whenever fileText, withOcr or anything they call changes what a file's pages read,
// so the saved texts are read again from the files.
const TEXT_VERSION = 'text-1';
async function savedTexts(supabase, bucket, documents) {
  const paths = (documents || []).filter((d) => d.path && !d.removed).map((d) => d.path);
  const out = new Map();
  if (!paths.length) return out;
  try {
    const { data, error } = await supabase.from('document_text').select('path, size, version, text').eq('bucket', bucket).in('path', paths);
    if (error) return out;
    for (const r of data || []) {
      if (r.version !== TEXT_VERSION) continue;
      try {
        out.set(r.path, { size: r.size, ...JSON.parse(gunzipSync(Buffer.from(r.text, 'base64')).toString('utf8')) });
      } catch {
        // damaged: the file is read instead
      }
    }
  } catch {
    // not reachable: the files are read instead
  }
  return out;
}
// The paths whose text is saved (paths only: a few kB)
async function savedTextPaths(supabase, bucket) {
  const { data } = await allRows(() => supabase.from('document_text').select('path').eq('bucket', bucket).eq('version', TEXT_VERSION).order('path'));
  return new Set((data || []).map((r) => r.path));
}
async function saveTexts(supabase, bucket, entries) {
  if (!entries.length) return;
  const rows = entries.map(({ path, size, ...text }) => ({ bucket, path, size, version: TEXT_VERSION, text: gzipSync(Buffer.from(JSON.stringify(text), 'utf8')).toString('base64'), saved_at: new Date().toISOString() }));
  await supabase
    .from('document_text')
    .upsert(rows, { onConflict: 'bucket,path' })
    .then(
      () => {},
      () => {}
    );
}

// A file's text as pages (a Word or Excel file is one "page"); [] when it can't be opened.
// pdf: the opened PDF (pdf.js), for OCR of its scanned pages. A change to what it reads: bump TEXT_VERSION above.
const DOCX_PICTURE_MIN_BYTES = 100 * 1024;
const DOCX_PICTURES_MAX = 6;
async function fileText(name, bytes) {
  if (/\.pdf$/i.test(name)) {
    const pdf = await getDocumentProxy(bytes);
    const { text } = await extractText(pdf, { mergePages: false });
    return { pages: text, pdf };
  }
  const zip = await JSZip.loadAsync(bytes);
  // A .zip of the tender's files ("EPA_2027_CB_11 ... .zip": the bidding documents and its forms, PS 164295; user
  // 2026-11-26): each PDF, Word and Excel file in it is read, their pages one after the other. (A scanned PDF or a
  // photo inside is not read with OCR here.)
  if (/\.zip$/i.test(name)) {
    const pages = [];
    for (const inner of Object.values(zip.files)) {
      if (inner.dir || !/\.(pdf|docx|xlsx)$/i.test(inner.name) || /(^|\/)(~\$|\._)/.test(inner.name)) continue;
      try {
        pages.push(...(await fileText(inner.name, await inner.async('uint8array'))).pages);
      } catch {
        // a file in it that can't be opened: the others are read
      }
    }
    if (!pages.length) throw new Error('No PDF, Word or Excel file in the zip.');
    return { pages };
  }
  if (!/\.docx$/i.test(name)) return { pages: [await xlsxText(zip)] };
  // A Word file's pictures: an item list pasted in as a picture ("Invitation_to_Bid_2026.docx": one page of text and
  // a 711 kB picture, PS 164173). The big ones are read by OCR like photos (photoText); logos and signatures are small
  const pictures = [];
  for (const inner of Object.values(zip.files)) {
    if (inner.dir || !/^word\/media\/.+\.(png|jpe?g)$/i.test(inner.name)) continue;
    const picture = await inner.async('uint8array');
    if (picture.length >= DOCX_PICTURE_MIN_BYTES && pictures.length < DOCX_PICTURES_MAX) pictures.push(picture);
  }
  return { pages: [await docxText(zip)], pictures };
}

const letterCount = (text) => (text || '').replace(/\s/g, '').length;

// The files that hold the item table (user, 2026-10-27: "always use the tech specs and price sched")
const TABLE_FILE = /tech\w*[\s._-]*spec|price[\s._-]*sched|schedule[\s._-]*of[\s._-]*req|bill[\s._-]*of[\s._-]*quant|bid[\s._-]*form|\bsor\b/i;
// "Bid_Bulletin_No._2.pdf", "Supplemental Bid Bulletin No. 1", "Addendum 3", a PS-PhilGEPS corrigendum file
export const BULLETIN_FILE = /(?:bid[\s._-]*bulletin|supplement(?:al)?[\s._-]*bulletin|addendum|corrigendum)(?:\D{0,12}?(\d{1,2})(?!\d))?/i;
const DOSE = /\d+(?:[.,]\d+)?\s*(?:(?:mg|mcg|µg|g|gm|ml|l|iu)\b|%)/i;

/** The same row read from several files (or pages): one kept, the most complete reading (quantity, then prices),
 * the Technical Specifications / Price Schedule / Schedule of Requirements first when equal (PhilGEPS 13300871,
 * 13300773, 13304186). Rows are the same when they name the same products, Item No. and strength. In place. */
const hasNumbers = (i) => i.quantity != null && (i.unit_price != null || i.total != null);
/** The lots (by name; '' = rows with no lot) whose rows carry their own Qty and ABC. In a tender of lots a row without
 * numbers stays only in a lot priced as a whole (no row of it priced, user 2026-10-31); in a lot priced row by row it
 * is another listing of the product (brand list, inventory, delivery plan) and is set aside like any other: PS 138892,
 * page 88's brand list "98 Cetirizine Alnix Plus" (no Qty/ABC) beside page 71's "99 Cetirizine 10mg tablet 11445 32.00
 * 366,240.00" (user 2026-11-14: "Why the cetirizine is blank again") */
export function itemisedLots(items) {
  return new Set(items.filter(hasNumbers).map((i) => i.lot ?? ''));
}

export function keepBestReading(items) {
  const flat = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  // Its Item No., else the number its row starts with (a reading that kept none: "41 Docetaxel ... 1,080 550.00
  // 594,000.00" in the Technical Specifications, PhilGEPS 13300871)
  // "Item No. 55 SEVELAMER ... Qty/Unit: 10,000 Tab" (a Technical Specifications form, PS 114538)
  const itemNoOf = (i) => i.item_no ?? /^\W{0,2}(?:item\s*no\.?\s*)?(\d{1,4})[.)]?\s+[A-Za-z]/i.exec(i.written || i.line || '')?.[1] ?? null;
  const keyOf = (i) => (itemNoOf(i) == null ? null : `${[...i.our_products].sort().join('+')}|${itemNoOf(i)}|${flat(DOSE.exec(withOcrUnits(i.written || i.line || i.description || ""))?.[0])}`);
  // A bid bulletin's table replaces the one it amends (user, 2026-11-05: "the previously posted Price Schedule ... have
  // been superseded"): its full reading of a row wins, the latest bulletin first
  const bulletin = (i) => {
    const m = BULLETIN_FILE.exec(i.source || '');
    return m && i.quantity != null && (i.unit_price != null || i.total != null) ? 16 + Number(m[1] || 0) : 0;
  };
  // The "Summary of Bid Prices" table (the agency's own ABC per line beside the bidder's empty offer columns) is the
  // table to go by when a document has it (user, 2026-11-26, PS 166098: "There are complete datas here in the summary
  // of bid prices. Please add that to priority to check")
  const score = (i) => bulletin(i) + (i.table === 'summary' ? 4 : 0) + (i.quantity != null ? 8 : 0) + (i.unit_price != null && i.computed !== 'unit_price' ? 2 : 0) + (i.total != null && i.computed !== 'total' ? 2 : 0) + (TABLE_FILE.test(i.source || '') ? 1 : 0);
  const best = new Map();
  for (const i of items) {
    const key = keyOf(i);
    if (key && (!best.has(key) || score(i) > score(best.get(key)))) best.set(key, i);
  }
  // A delivery plan lists a share of the quantity per delivery ("80 500 Bottle ..." for 760, PhilGEPS 13300232): its
  // row goes when another file gives the same Item No. for the same products, whatever its strength reads
  const rowOf = (i) => `${[...i.our_products].sort().join('+')}|${itemNoOf(i)}`;
  const elsewhere = new Set(items.filter((i) => itemNoOf(i) != null && !DELIVERY_FILE.test(i.source || '')).map(rowOf));
  for (let k = items.length - 1; k >= 0; k--) {
    const key = keyOf(items[k]);
    if ((key && best.get(key) !== items[k]) || (key && DELIVERY_FILE.test(items[k].source || '') && elsewhere.has(rowOf(items[k])))) items.splice(k, 1);
  }
  // A copy of a row with no amounts (a delivery schedule, a compliance form) goes when a priced reading names the
  // same products, strength and quantity, numbered or not (user, 2026-10-28: one table can't be half filled)
  const sameRow = (i) => `${[...i.our_products].sort().join('+')}|${flat(DOSE.exec(withOcrUnits(i.written || i.line || i.description || ""))?.[0])}|${i.quantity}`;
  const isPriced = (i) => i.quantity != null && (i.unit_price != null || i.total != null);
  const priced = new Set(items.filter(isPriced).map(sameRow));
  // ... also a copy whose own text gives no strength, the description wrapping below its first line ("9 BUPIVACAINE
  // ISOBARIC as" / "Hydrochloride 0.5%, 10ml" / ... / "540" on a bidder's price form, PS 166098 page 83, read at 50%
  // beside the priced row): the same products and quantity
  const doseOf = (i) => flat(DOSE.exec(withOcrUnits(i.written || i.line || i.description || ''))?.[0]);
  const loose = (i) => `${[...i.our_products].sort().join('+')}|${i.quantity}`;
  const pricedLoose = new Set(items.filter(isPriced).map(loose));
  // and a priced row read twice (the Price Schedule and the delivery schedule) is kept once: the better source's
  const amounts = new Map();
  // (the same Item No., products, quantity and total is the same row, however two files write its strength: "25 2000
  // vial CEFEPIME 1G vial ... 98.00 196,000.00" in the Schedule of Prices and "25 2000 vial Cefepime 1Gvial (as HCI)
  // ..." in the Technical Specifications both stayed and the Excel's total counted the line twice, PS 134843)
  const numbered = (i) => (itemNoOf(i) != null && i.total != null ? `${[...i.our_products].sort().join('+')}|#${itemNoOf(i)}|${i.quantity}|${i.total}` : null);
  for (let k = 0; k < items.length; k++) {
    const i = items[k];
    const both = `${sameRow(i)}|${i.total}`;
    if (i.quantity != null && i.unit_price == null && i.total == null && (priced.has(sameRow(i)) || (!doseOf(i) && pricedLoose.has(loose(i))))) items.splice(k--, 1);
    else if (i.quantity != null && i.total != null && (amounts.has(both) || amounts.has(numbered(i)))) {
      const first = items.indexOf(amounts.get(both) || amounts.get(numbered(i)));
      if (first >= 0 && score(i) > score(items[first])) {
        items[first] = i;
        amounts.set(both, i);
        if (numbered(i)) amounts.set(numbered(i), i);
      }
      items.splice(k--, 1);
    } else {
      amounts.set(both, i);
      if (numbered(i)) amounts.set(numbered(i), i);
    }
  }
  return items;
}
const DELIVERY_FILE = /deliver(?:y|ies)[\s._-]*(?:plan|sched)/i;

/** The next lines of a row, where its dosage, form and "in dextrose" may go on ("65 Aztreonam" / "1 g Powder for
 * injection"; "4 BUPIVACAINE" / "HYDROCLORIDE 0.5%," / "4ML W/ 8%" / "(SENPIVAC)DEXTROSE", PS 112682), up to the next
 * row: a dosage of the next row is not this row's ("80 500 Bottle Cetirizine 2.5mg/ml, 10ml-" took the 10 mg of row
 * 81's Cetirizine, PhilGEPS 13300232) */
const ROW_AHEAD = 8;
// (any case: "Tablet Ferrous Salt ...", PhilGEPS 13284382)
const UNIT_FIRST_ROW = /^(?:[Tt]ab|[Tt]ablets?|[Cc]ap|[Cc]apsules?|[Vv]ials?|[Aa]mp\w*|[Bb]ottles?|[Bb]ox|[Pp]fs|PFS|[Ss]achets?|[Tt]ubes?)(?:\/(?:tablets?|capsules?|vials?|amp\w*))?\s+[A-Z][a-z]{3,}/;
// A line ending in a row's quantity and amount(s): "... 10ml bottle 300 72.10 21,630.00", or in its unit price and
// total after the description ("22 30 PCS MICROSET (PEDIA) 35.00 1,050.00", PhilGEPS 13308352)
const ENDS_IN_NUMBERS = /\s\d[\d,]*(?:\s+[A-Za-z][A-Za-z/.'’-]*){0,2}(?:\s+\d[\d,]*\.\d{2}){1,3}\s*$|[A-Za-z)].*\s\d[\d,]*\.\d{2}\s+\d[\d,]*\.\d{2}\s*$/;
export function rowAhead(lines, n) {
  const ahead = [];
  // A row ending in its numbers, followed by one that does too: rows without numbers, one per line ("Cetirizine 1mg/ml
  // solution ..., 60ml bottle 1,500 73.00 109,500.00" took the 10 mg of the next row's tablet, PS 106360)
  const complete = ENDS_IN_NUMBERS.test(lines[n] || '');
  // The next row's number alone on its line, after this row's own (on the row or alone above it): "10" / "Cetirizi" /
  // "ne" / "syrup" / "288" / "11" / "Dapagli" / "flozin" / "10mg" - the 10 mg is row 11's (PhilGEPS 13305194)
  const own = leadingNumber(lines[n]) ?? (LONE_NUMBER.test(lines[n - 1] || '') ? Number(lines[n - 1]) : null);
  for (const [k, next] of lines.slice(n + 1, n + 1 + ROW_AHEAD).entries()) {
    // (also a row starting with its unit: "tablet Ferrous Salt ..." / "tablet/capsule Folic Acid 5mg", PhilGEPS 13286049)
    // ... except the row's item code going on with its description (codeGoesOn)
    if (!next || (ROW_START.test(withoutRules(next)) && !(k === 0 && codeGoesOn(lines[n], next, own))) || FORM_TEXT.test(next) || UNIT_FIRST_ROW.test(next)) break;
    if (complete && ENDS_IN_NUMBERS.test(next) && /[A-Za-z]{4,}/.test(next)) break;
    if (own != null && LONE_NUMBER.test(next) && Number(next) === own + 1) break;
    ahead.push(next);
  }
  return ahead.join('\n');
}

/** A row's item code cut by its cell, its digits going on the next line with the description ("2 PH ABIRATERONE
 * ACETATE TAB 70440 79.00 5,564,760.00" / "1141 250MG": item code PH 1141, the strength 250MG; PS 121823): the
 * next line is this row's, not a row numbered 1141. Only under a row with its number and a letters-only code
 * before its description, the next line's number a code (3 to 5 digits, not the next row's number) and no amount */
const BARE_CODE_ROW = /^\W{0,2}\d{1,4}[.)]?\s+[A-Z]{1,4}\s+[A-Z]{3,}/;
const CODE_TAIL = /^\W{0,3}(\d{3,5})\s+(?=\S)/;
function codeGoesOn(line, next, own) {
  const tail = CODE_TAIL.exec(next || '');
  return Boolean(tail) && BARE_CODE_ROW.test(withoutRules(line)) && Number(tail[1]) !== (own ?? -2) + 1 && !/\d\.\d{2}\b/.test(next);
}

/** A row read whole on its first line whose description wraps in its cell onto the lines below ("5 PH CARBOPLATIN
 * 10MG/ML VIAL 210 750.00 157,500.00" / "1102 15ML"; "9 PH 093 CYCLOPHOSPHAMIDE VIAL 420 150.00 63,000.00" / "500MG
 * POWDER"; PS 121823, user 2026-11-21): the wrapped words (no numbers of their own) join its description and its
 * text as written, before its numbers, so its strength, pack volume and form are checked and shown. At most three
 * short lines, and only up to the next row */
const WRAP_MAX_LINES = 3;
const WRAP_MAX_CHARS = 45;
export function withWrappedDescription(lines, n, row) {
  const base = row.written || lines[n] || '';
  // (where its numbers start: its quantity, then up to two unit words and its amounts)
  const numbers = /\s\d[\d,]*(?:\s+[A-Za-z][A-Za-z/.'’-]*){0,2}(?:\s+\d[\d,]*\.\d{2}){1,3}\s*$/.exec(base);
  if (row.quantity == null || !numbers) return row;
  const own = leadingNumber(lines[n]);
  const wraps = [];
  for (const [k, raw] of rowAhead(lines, n).split('\n').entries()) {
    let next = withoutRules(raw).replace(/^[^A-Za-z\d(]+/, '');
    if (k === 0 && codeGoesOn(lines[n], raw, own)) next = next.replace(CODE_TAIL, '');
    if (!next || wraps.length >= WRAP_MAX_LINES || next.length > WRAP_MAX_CHARS || /\d\.\d{2}\b/.test(next) || LONE_NUMBER.test(next) || !/[A-Za-z]/.test(next)) return row;
    // (not a line the row's text already holds: a row read whole from its lines below)
    if (base.includes(next)) continue;
    wraps.push(next);
  }
  // Only when the next row (or the page's end) follows the wrapped lines: never a paragraph below the table
  const after = lines[n + 1 + wraps.length];
  if (!wraps.length || (after && !ROW_START.test(withoutRules(after)) && !LONE_NUMBER.test(after))) return row;
  const text = wraps.join(' ');
  const written = `${base.slice(0, numbers.index).trim()} ${text}${base.slice(numbers.index)}`;
  return { ...row, written, ...(row.description && { description: `${row.description} ${text}` }) };
}

/** A scan's "1g" read as "Ig" / "lg" ("255 Vancomycin Ig Vial 3.800 117.00 444 600.00", PS 151988 page 95; user
 * 2026-12-02 check-up): only between a word of 4+ letters (the molecule) and a dosage form, so "IgG" stays. */
const SCANNED_ONE_GRAM = new RegExp(String.raw`(\b[A-Za-z]{4,}\s+)[Il]\s?g(?=\s+(?:powder|${KNOWN_UNIT_RE})(?:\s|$))`, 'gi');
export const withScannedGram = (line) => (line ? line.replace(SCANNED_ONE_GRAM, '$11 g') : line);

/** A row's name or strength written on the lines ABOVE its numbers: a scan of a table whose cells are centred
 * vertically puts a cell's first line(s) above the row's numbers and its last below ("PH BUPIVACAINE 0.5%" / "2 943
 * (ISOBARIC) 5SML AMPULE AMP 2100 605.00 1,270,500.00" / "(SPINAL)", PS 121953 page 69; ". . 0.5%. 4 mL Solution for
 * Injecti" / "1 Bupivacaine ye reer 250 108.45 27,112.50" / "{Heavy)", PS 153290 page 74; user 2026-12-02 check-up).
 * Joined to the row only when the row lacks a strength or a name of its own, the lines above give what it lacks, and
 * they are cut off from the row above by the table's heading, the page's top or a bracketed line ("(Heavy)",
 * "(SPINAL)": the row above's last line). At most two short lines with no amounts; they are blanked where they were,
 * so they are read once. Lines are kept one for one (same count), as the page's other readings need. */
const ABOVE_MAX_LINES = 2;
const ABOVE_MAX_CHARS = 60;
const HAS_AMOUNT = /\d[.,]\d{2}\b/;
const BRACKETED = /^\W{0,2}[({[].*[)}\]]\W{0,2}$/;
const TABLE_HEADING = /\b(?:description|quantity|qty|unit\s*cost|total\s*cost|item\s*no|stock\s*no|abc)\b/i;
const NOT_A_NAME = /^(?:injection|solution|tablets?|capsules?|vials?|ampoules?|ampules?|amp|bottles?|powder|syrup|suspension|emulsion|cream|ointment|infusion|preparation|with|for|and|dextrose|water|sodium|chloride|isobaric|hyperbaric|heavy|spinal|local|infiltration|piece|pieces|units?|boxes?|hydrochloride|dihydrochloride|sulfate|sulphate|carbonate|acetate|citrate|phosphate|bromide|besilate|besylate|maleate|mesylate|tartrate|succinate|trihydrate|monohydrate)$/i;
const hasName = (text) => (text.match(/[A-Za-z]{5,}/g) || []).some((w) => !NOT_A_NAME.test(w));
const ROW_HEAD = /^(\W{0,2}\d{1,4}[.)]*\s+(?:\d{3,5}\s+)?)(.*)$/;
// (or any line ending in the row above's amount: "oT one Powder Inhaler (DPI) TT 17,185.00" / "Sevelamer" / "226 Carbonate 800 mg
// Tablet 6,000 56.24 337,440.00", PS 151988 page 18; a salt such as "Carbonate" is not the row's name)
const ENDS_IN_AMOUNT = /\d[\d,]*\.\d{2}\s*$/;
const ROW_NUMBERS = /\s\d[\d,]*(?:\s+[A-Za-z][A-Za-z/.'’-]*){0,2}(?:\s+\d[\d,]*\.\d{2}){1,3}\s*$/;
export function withTextAbove(lines) {
  const out = lines.map(withScannedGram);
  for (let n = 1; n < out.length; n++) {
    const line = out[n] || '';
    const head = ROW_HEAD.exec(line);
    const numbers = ROW_NUMBERS.exec(line);
    if (!head || !numbers || !HAS_AMOUNT.test(line)) continue;
    const own = line.slice(head[1].length, numbers.index);
    const needsStrength = !STRENGTH_IN_TEXT.test(own);
    const needsName = !hasName(own);
    if (!needsStrength && !needsName) continue;
    const above = [];
    let k = n - 1;
    for (; k >= 0; k--) {
      const text = (out[k] || '').trim();
      if (!text) continue;
      if (above.length >= ABOVE_MAX_LINES || BRACKETED.test(text) || TABLE_HEADING.test(text) || HAS_AMOUNT.test(text) || /^\W{0,2}\d{1,4}[.)]*(?:\s|$)/.test(text) || text.length > ABOVE_MAX_CHARS || !/[A-Za-z]{2}/.test(text)) break;
      above.unshift({ k, text });
    }
    // Cut off from the row above: the page's top, the heading, a bracketed last line of the row above, or the row
    // above's own numbers line ("120 342 1MG/MLIML(IM,IV.5C) AMP 1630 21.38 34,849.40" / "PH ROCURONIUM BROMIDE" / "13
    // 364 10MG/ML 5ML VIAL / AMP 2800 269.00 753,200.00", PS 121953)
    const stop = k < 0 ? '' : (out[k] || '').trim();
    if (!above.length || !(k < 0 || BRACKETED.test(stop) || TABLE_HEADING.test(stop) || (ROW_HEAD.test(stop) && ROW_NUMBERS.test(stop)) || ENDS_IN_AMOUNT.test(stop))) continue;
    const text = above.map((a) => a.text.replace(/^[^A-Za-z\d(]+/, '')).join(' ');
    if ((needsStrength && !STRENGTH_IN_TEXT.test(text)) || (needsName && !hasName(text))) continue;
    out[n] = needsName ? `${head[1]}${text} ${head[2]}` : `${line.slice(0, numbers.index).trimEnd()} ${text}${line.slice(numbers.index)}`;
    for (const a of above) out[a.k] = '';
  }
  return out;
}

/** A page that only lists medicines for their handling, headed "LIST OF HAZARDOUS PHARMACEUTICALS" (in the Terms and
 * Conditions: "1. Bleomycin Sulfate 15 mg inj." / "26. Vincristine 1 mg and 2 mg inj.", no quantities or prices;
 * PhilGEPS 13318682 page 62), or a high-alert / cytotoxic / look-alike drugs list. Its numbered lines are not rows of
 * the items bought: kept aside as text, so they don't count as rows missing their Qty or ABC (user, 2026-11-21). Only
 * the page's heading counts (its first lines), never a mention further down, and only on a page with no amount at
 * all: a priced lot headed "HAZARDOUS DRUGS" keeps its rows. */
const REFERENCE_LIST = /^\W*(?:list\s+of\s+)?(?:hazardous|high[\s-]*alert|cytotoxic|look[\s-]*alike[\s\w-]*|lasa)\s+(?:pharmaceuticals?|drugs?|medicines?|medications?)\b/i;
const PAGE_AMOUNT = /\d[.,]\d{2}\b/;
export const isReferenceListPage = (lines) =>
  lines.filter(Boolean).slice(0, 6).some((l) => REFERENCE_LIST.test(l)) && !lines.some((l) => PAGE_AMOUNT.test(l));

/** A line read as a table's row: with its quantity, or numbered as a table's rows are (its Item No. on it, the
 * rows around it numbered in order, or its number alone on the line above) */
export function isTableRow(lines, n, row) {
  return row.quantity != null || row.item_no != null || itemNumberOf(lines, n) != null || /^\W{0,2}\d{1,4}[.)]*\s+[A-Za-z]/.test(lines[n]) || LONE_NUMBER.test(lines[n - 1] || '');
}

/** The same product listed again without a quantity (the Technical Specifications, a bid form, a line of a row
 * read with that row): dropped when a row of it with a quantity was read and names the same Item No., or one
 * holds the other's text ("Rocuronium bromide 10mg/ml, 5ml" in "54 Rocuronium bromide 10mg/ml, 5ml vial 200
 * 70,000.00"). In place. */
export function dropRepeatedRows(items) {
  // (without the row's own number at its start: "9 BUPIVACAINE ISOBARIC as" on a bidder's form is the priced
  // "BUPIVACAINE ISOBARIC as Hydrochloride 0.5%, 10ml 435.53 540 235,186.20", whose number is on the line above; PS
  // 166098 page 83, counted as a row missing its Qty and ABC: read at 50%)
  const flat = (s) => String(s || '').replace(/^\W*\d{1,4}[.)]?\s+(?=[A-Za-z])/, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const withQty = items.filter((i) => i.quantity != null);
  for (let k = items.length - 1; k >= 0; k--) {
    const item = items[k];
    if (item.quantity != null) continue;
    const text = flat(item.written || item.line);
    const repeated = withQty.some(
      (q) =>
        q.our_products.some((p) => item.our_products.includes(p)) &&
        ((item.item_no != null && String(q.item_no) === String(item.item_no)) || (text.length > 8 && (flat(q.written || q.line).includes(text) || text.includes(flat(q.description))))),
    );
    if (repeated) items.splice(k, 1);
  }
  return items;
}

// A page's Quantity column read on its own is used only when it agrees with the rows' own quantities at least as
// often as it disagrees (rows read with a quantity and an Item No. in the column); else it belongs to another
// table or column (PhilGEPS 13295969: 11,028 against the row's own 7,826 × 1,050.00 = 8,217,300.00)
function columnAgrees(lines, column) {
  let agree = 0;
  let disagree = 0;
  lines.forEach((line, n) => {
    if (!line) return;
    const row = parseItemRow(lines, n);
    const value = row.item_no != null && row.quantity != null ? column.get(Number(row.item_no)) : undefined;
    if (value == null) return;
    if (value === row.quantity) agree++;
    else disagree++;
  });
  return agree >= disagree;
}

// A page's text without the Quantity column line lib/ocr.mjs adds ("@@quantity-column 31 1 220 20 ..."), and
// that column as Item No. -> quantity (null when the page has none)
function quantityColumnOf(page) {
  const lines = String(page || '').split('\n');
  const at = lines.findIndex((l) => l.startsWith(QUANTITY_COLUMN_MARK));
  if (at < 0) return { text: page, quantities: null };
  const [start, ...values] = lines[at].slice(QUANTITY_COLUMN_MARK.length).trim().split(/\s+/).map(Number);
  lines.splice(at, 1);
  return { text: lines.join('\n'), quantities: new Map(values.map((v, i) => [start + i, v])) };
}

// Replaces the PDF's pages that have too little text with their OCR text (cached in Storage). Returns
// { pages, ocrPages: how many pages came from OCR, version: the OCR version that read them, complete: false when
// time ran out first, error: OCR failed }
async function withOcr(supabase, bucket, doc, pdf, pages, until) {
  const scanned = pages.map((p, i) => (letterCount(p) < TEXT_PAGE_MIN_CHARS ? i + 1 : null)).filter(Boolean).slice(0, OCR_MAX_PAGES);
  if (!scanned.length) return { pages, ocrPages: 0, complete: true };
  let cached = {};
  // The OCR version of the cached pages in use
  let version = OCR_VERSION;
  const { data: blob } = await supabase.storage.from(bucket).download(ocrCachePath(doc));
  if (blob) {
    try {
      const saved = JSON.parse(await blob.text());
      if (saved.size === doc.size) {
        cached = saved.pages || {};
        version = saved.version;
        // An older OCR's pages are read again with the current one where OCR runs (except those it would read
        // the same, OCR_STILL_GOOD); elsewhere (the deployed server) they stay in use until then
        if (saved.version !== OCR_VERSION && OCR_ENABLED) {
          const stillGood = OCR_STILL_GOOD[saved.version];
          cached = stillGood ? Object.fromEntries(Object.entries(cached).filter(([, text]) => stillGood(text || ''))) : {};
          version = OCR_VERSION;
        }
      }
    } catch {
      // unreadable cache: OCR again
    }
  }
  const todo = scanned.filter((n) => cached[n] == null);
  if (todo.length && !OCR_ENABLED) {
    // No new OCR here: what the cache has, and the document counts as read (no retry every few minutes)
    const merged = pages.map((p, i) => (cached[i + 1] != null && letterCount(cached[i + 1]) > letterCount(p) ? cached[i + 1] : p));
    return { pages: merged, ocrPages: scanned.filter((n) => letterCount(cached[n]) > letterCount(pages[n - 1])).length, version, complete: true, error: 'OCR is off on the server' };
  }
  if (todo.length) {
    let texts;
    try {
      ({ texts } = await ocrPdfPages(pdf, todo, { until }));
    } catch (e) {
      // OCR itself failed (not this document): read the rest as before, try the OCR again next run
      return { pages, ocrPages: 0, complete: true, error: e.message };
    }
    Object.assign(cached, texts);
    // Pages with no scanned picture (a short page of a text PDF) aren't worth a cache file
    if (Object.values(texts).some(Boolean) || todo.some((n) => texts[n] == null)) {
      await supabase.storage
        .from(bucket)
        .upload(ocrCachePath(doc), JSON.stringify({ version: OCR_VERSION, size: doc.size, pages: cached }), { contentType: 'application/json', upsert: true });
    }
  }
  const complete = scanned.every((n) => cached[n] != null);
  const merged = pages.map((p, i) => (cached[i + 1] != null && letterCount(cached[i + 1]) > letterCount(p) ? cached[i + 1] : p));
  return { pages: merged, ocrPages: scanned.filter((n) => letterCount(cached[n]) > letterCount(pages[n - 1])).length, version, complete };
}

/** A photo's text: its OCR readings as pages (lib/ocr.mjs ocrImage), kept beside the file like a scan's (_ocr/<path>
 * .json) so it is read once. Where OCR doesn't run (the deployed Vercel server) only a kept reading is used; without
 * one the file counts as a scan waiting for OCR, which the OCR job then reads. */
async function photoText(supabase, bucket, doc, bytes) {
  const { data: blob } = await supabase.storage.from(bucket).download(ocrCachePath(doc));
  if (blob) {
    try {
      const saved = JSON.parse(await blob.text());
      const pages = Object.keys(saved.pages || {}).sort((a, b) => a - b).map((k) => saved.pages[k]);
      if (saved.size === doc.size && pages.length && (saved.version === OCR_VERSION || !OCR_ENABLED)) return { pages, ocrPages: pages.length, version: saved.version };
    } catch {
      // unreadable: read again below
    }
  }
  if (!OCR_ENABLED) return { pages: [''], ocrPages: 0, error: 'OCR is off on the server' };
  let pages;
  try {
    pages = [];
    for (const picture of Array.isArray(bytes) ? bytes : [bytes]) pages.push(...(await ocrImage(picture)));
  } catch (e) {
    return { pages: [''], ocrPages: 0, error: e.message };
  }
  if (!pages.length) return { pages: [''], ocrPages: 0, version: OCR_VERSION };
  await supabase.storage
    .from(bucket)
    .upload(ocrCachePath(doc), JSON.stringify({ version: OCR_VERSION, size: doc.size, pages: Object.fromEntries(pages.map((text, i) => [i + 1, text])) }), { contentType: 'application/json', upsert: true })
    .then(
      () => {},
      () => {}
    );
  return { pages, ocrPages: pages.length, version: OCR_VERSION };
}

// Documents read before OCR, or by an older OCR, that were scanned: read them again
// (never while OCR is off here: they would be queued again every few minutes)
// (ocr_waiting: a text file with scanned pages OCR couldn't run on where it was read, e.g. the deployed server)
export const ocrPending = (read) => OCR_ENABLED && (read || []).some((d) => d.ocr_waiting || ((d.kind === 'scanned' || d.ocr_pages) && d.ocr !== OCR_VERSION));

// ---------- one tender ----------

// Which documents changed since the last reading (and which rules and product list read them)
export const documentsKey = (notice, listKey = '') => `${RULES_VERSION}|${listKey}|${(notice.documents || []).map((d) => `${d.path}:${d.size}`).sort().join('|')}`;

function readTender(supabase, matchProducts, notice, options) {
  return readDocuments(supabase, BUCKET, notice.documents, matchProducts, options);
}

// A file download tried again after a dropped connection ("fetch failed"), so a brief network blip doesn't leave a
// tender unread until the next run
const DOWNLOAD_TRIES = 3;
// Files a Sync has just downloaded in this run (psSync.mjs readNotice, philgepsSync.mjs downloadItems) are read from
// memory, not downloaded back out of Storage: every Storage download counts against the free plan's monthly
// downloads, which ran out in two weeks on 2026-11-03 (user, 2026-11-04: "We have to prevent that from happening
// again"). Each is dropped once read; at most JUST_DOWNLOADED_MAX bytes are held.
const justDownloaded = new Map();
let justDownloadedBytes = 0;
const JUST_DOWNLOADED_MAX = 150 * 1024 * 1024;
export function rememberDownload(bucket, path, bytes) {
  const key = `${bucket}/${path}`;
  if (justDownloaded.has(key) || bytes.length > JUST_DOWNLOADED_MAX) return;
  while (justDownloadedBytes + bytes.length > JUST_DOWNLOADED_MAX && justDownloaded.size) {
    const [oldest, old] = justDownloaded.entries().next().value;
    justDownloaded.delete(oldest);
    justDownloadedBytes -= old.length;
  }
  justDownloaded.set(key, bytes);
  justDownloadedBytes += bytes.length;
}

async function downloadWithRetry(supabase, bucket, path) {
  const fresh = justDownloaded.get(`${bucket}/${path}`);
  if (fresh) {
    justDownloaded.delete(`${bucket}/${path}`);
    justDownloadedBytes -= fresh.length;
    return { data: new Blob([fresh]), error: null };
  }
  // The month's Storage downloads near the free plan's limit: no more until next month (lib/usageMeter.mjs)
  // (On the server's disk the storage checks it itself, only for files still fetched from Supabase)
  if (!supabase.storage?.local && (await downloadsOverBudget(supabase))) return { data: null, error: { message: DOWNLOAD_BUDGET_MESSAGE } };
  let result;
  for (let attempt = 1; attempt <= DOWNLOAD_TRIES; attempt++) {
    result = await supabase.storage.from(bucket).download(path);
    if (!result.error) await countDownload(supabase, result.data?.size || 0);
    if (!result.error || !/fetch failed|network|timed? ?out|ECONN|ETIMEDOUT/i.test(result.error.message || '')) return result;
    await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
  }
  return result;
}

/** For checking the readings (tools, never the Syncs): a file's pages as readDocuments reads them (text layer,
 * scanned pages from the OCR cache only — nothing new is read or saved), each page's lines, and per line the two
 * readings before the Quantity column: { pages: [{ lines, quantities }] } */
export async function documentPages(supabase, bucket, doc) {
  const { data: blob, error } = await downloadWithRetry(supabase, bucket, doc.path);
  if (error) throw new Error(`${doc.name}: ${error.message}`);
  let { pages, pdf } = await fileText(doc.name, new Uint8Array(await blob.arrayBuffer()));
  if (pdf) ({ pages } = await withOcr({ storage: { from: (b) => ({ download: (p) => supabase.storage.from(b).download(p), upload: async () => ({}) }) } }, bucket, doc, pdf, pages, 0));
  return { pages: pages.map(quantityColumnOf).map(({ text, quantities }) => ({ lines: text.split('\n').map(clean), quantities })) };
}

/** The two readings of a row, for checking: by its table's header (null without one) and by the row rules */
// A scanned page read column by column (PhilGEPS 13316606's price list): first every description, then every
// quantity, then every unit price, then every total, each in the rows' order:
//   "Loratadine 10 mg tablet" ... | "2,000" ... | "P2.47" ... | "P 4,940.00" ...
// (or the rows with their quantity, "490 Vancomycin 500mg vial vial 6,500", and the two amount columns after them).
// The columns are put back together only when they hold as many entries as there are rows and most rows add up
// (quantity × unit price = total); otherwise null. Returns { rows: Map(first line -> { text, quantity, unit_price,
// total }), inside: Set(lines that go on a row) }.
const COLUMN_AMOUNT = /^(?:(?:P|PHP|Php|₱|\$|£|€)\s?[\d,.]+|[\d,]*\d[.,]\d{2})$/;
const COLUMN_QUANTITY = /^(?:\d{1,3}(?:,\d{3})+|\d+)$/;
const NUMBERED_ROW = /^(?:[A-Za-z]\s+)?\d{1,4}\s+(?=.*[A-Za-z]{2})/;
// Words that only go on a row's description (its form or pack), never start one: "LYOPHILIZED POWDER", "FILLED SYRINGE"
const COLUMN_FORM_WORD = /^(?:lyophili[sz]ed|powder|concentrate|solution|suspension|emulsion|for|in|a|pre|filled|prefilled|syringe|dose|single|vial|ampule|ampoule|injection|inj|infusion|tablet|tab|capsule|cap|film|coated|oral|iv|im|sc|with|diluent|and)$/i;
export function columnRows(rawLines) {
  const lines = rawLines.map((l) => withoutRules(l).trim());
  const amountAt = rawLines.map((l, k) => (COLUMN_AMOUNT.test(String(l).trim()) ? k : -1)).filter((k) => k >= 0);
  if (amountAt.length < 10) return null;
  const value = (k) => {
    const s = String(rawLines[k]).trim();
    return /[.,]\d{2}$/.test(s) ? Number(s.replace(/\D/g, '')) / 100 : null;
  };
  const n = Math.floor(amountAt.length / 2);
  const prices = amountAt.slice(0, n).map(value);
  const totals = amountAt.slice(n, 2 * n).map(value);
  // The quantity column right before the amounts (a scan's garbled "a0" kept as an unknown quantity)
  let quantities = [];
  let k = amountAt[0] - 1;
  for (; k >= 0; k--) {
    if (!lines[k]) continue;
    if (COLUMN_QUANTITY.test(lines[k])) quantities.unshift(Number(lines[k].replace(/,/g, '')));
    else if (/^[a-z\d,]{1,3}$/i.test(lines[k]) && /\d/.test(lines[k]) && quantities.length) quantities.unshift(null);
    else break;
  }
  // The rows: descriptions before the quantity column (a row goes on over lines starting in small letters, digits
  // or marks, and over a ")" closing its bracket); else numbered rows with their quantity at the end
  const named = quantities.length >= 5;
  const until = named ? k + 1 : amountAt[0];
  const groupBy = (starts, skip = () => false) => {
    const out = [];
    for (let j = 0; j < until; j++) {
      const line = lines[j];
      if (!line || COLUMN_QUANTITY.test(line) || skip(line)) continue;
      if (starts(line, out.at(-1))) out.push({ at: j, lines: [j] });
      else if (out.length) out.at(-1).lines.push(j);
    }
    return out;
  };
  let groups = groupBy((line) => (named ? /^[A-Z]/.test(line) && !/^\S*\)/.test(line) : NUMBERED_ROW.test(line)));
  // Descriptions all in capitals, so every line starts with one ("OXALIPLATIN 5MG/ML" / "CONCENTRATE SOLUTION," /
  // "20ML (IV INFUSION)" / "PACLITAXEL 6MG/ML," / "16.7ML", PS 121823 page 69): a line goes on the row above while
  // that row has no strength yet, its last line is cut ("," "-" "(" or a bracket left open on it) or the line holds only
  // form words (LYOPHILIZED POWDER, FILLED SYRINGE). The item code and unit columns are skipped. Used only when it
  // gives one row per amount and every row its strength.
  if (named && groups.length !== n) {
    const dosed = (g) => g.lines.some((j) => STRENGTH_IN_TEXT.test(lines[j]) || /^\d/.test(lines[j]));
    // (a bracket left open on the row's last line only: a scan drops closing brackets, "ANTI RABIES SERUM (EQUINE")
    const cut = (g) => {
      const last = lines[g.lines.at(-1)];
      return /[,(/+-]$/.test(last) || (last.match(/\(/g) || []).length > (last.match(/\)/g) || []).length;
    };
    const formOnly = (line) => line.split(/[\s/,.-]+/).filter(Boolean).every((w) => COLUMN_FORM_WORD.test(w));
    const unitOnly = (line) => line.split('/').every((w) => KNOWN_UNIT_WORD.test(w.trim()));
    const codeOnly = (line) => /^\W*(?:[A-Z]{1,4}\s*\d{0,5}|\d{3,5})$/.test(line);
    const capitals = groupBy(
      (line, last) => /^[A-Z]/.test(line) && !(last && (!dosed(last) || cut(last) || formOnly(line))),
      (line) => unitOnly(line) || codeOnly(line)
    );
    if (capitals.length === n && capitals.every(dosed)) groups = capitals;
  }
  if (!named) {
    quantities = groups.map((g) => {
      for (const j of g.lines) {
        const m = /\s(\d{1,3}(?:,\d{3})+|\d+)$/.exec(lines[j]);
        if (m) return Number(m[1].replace(/,/g, ''));
      }
      return null;
    });
  }
  if (groups.length !== n || quantities.length !== n) return null;
  const adds = (i) => quantities[i] != null && prices[i] != null && totals[i] != null && Math.abs(quantities[i] * prices[i] - totals[i]) <= Math.max(1, totals[i] * 0.005);
  const added = groups.filter((g, i) => adds(i)).length;
  if (added < n * 0.7) return null;
  const rows = new Map();
  const inside = new Set();
  groups.forEach((g, i) => {
    g.lines.slice(1).forEach((j) => inside.add(j));
    const text = g.lines.slice(0, 4).map((j) => lines[j]).join(' ');
    // A row that doesn't add up keeps its quantity and total (its unit price worked out), as rows read across do
    if (adds(i)) rows.set(g.at, { text, quantity: quantities[i], unit_price: prices[i], total: totals[i] });
    else if (quantities[i] != null && totals[i] != null) rows.set(g.at, { text, quantity: quantities[i], unit_price: null, total: totals[i] });
  });
  return { rows, inside };
}

export function rowReadings(rawLines, n) {
  const lines = cleanLines(rawLines);
  return { byHeader: byHeader(lines, n), byRows: quantityAbove(lines, n, rowColumns(lines, n)) };
}

// Reads a tender's files ([{ name, path }] in Storage bucket `bucket`; also used by the PhilGEPS Sync,
// philgepsSync.mjs) for our products and the bid data sheet. Returns { status: done | skipped, read,
// result: { bid_data_sheet, items }, error }. A file that can't be opened is listed as "unreadable".
// ocrUntil: time (ms) when OCR of scanned pages stops; when it stops before every scanned page is read, this
// throws (the pages read so far are kept), so the caller reads the tender again on its next run.
const SUMMARY_OF_BID_PRICES = /^\W*summary\s+of\s+bid\s+prices?\b/i;
export async function readDocuments(supabase, bucket, documents, matchProducts, { ocrUntil = Date.now() + OCR_MAX_MS } = {}) {
  const items = [];
  // Lines naming our products outside any table: kept for checking, never shown (isTableRow)
  const outside = [];
  // Rows whose whole reading isn't ours (another form or strength): "product|Item No.", so their copies in other
  // files (a Technical Specifications line with no form) go too
  const rejected = new Set();
  // A Schedule of Requirements asking for the whole as one package or lot ("1 Package Drugs and Medicines 1"):
  // the tender isn't ours to bid on (lib/packageTender.js)
  let isPackage = false;
  // Two or more lots or line items in the Bid Data Sheet: not one whole lot, whatever a row's "1 lot" says (manyLots)
  let many = false;
  // Rows named by a lot's heading ("LOT 1 - (Item Nos. 6 & 7)"): Item No. -> lot
  const lotOfItem = new Map();
  // All the rows of each lot, ours or not (completeLots)
  const lotRows = new Map();
  const inLot = (lot, key) => lotRows.set(lot, (lotRows.get(lot) || new Set()).add(key));
  const seen = new Set();
  // Priced rows naming our molecule without any strength, by Item No. (paired after reading)
  const undosed = [];
  const read = [];
  const texts = [];
  // Files' text saved by an earlier reading (loaded at the first file to read), and the text to save from this one
  let texts0;
  const toCache = [];
  for (const doc of documents || []) {
    // (a file not kept, the tender not being ours: lib/documentKeep.mjs)
    if (!doc.path || doc.removed || !READABLE.test(doc.name)) {
      if (doc.path && !doc.removed) read.push({ name: doc.name, kind: 'unsupported' });
      continue;
    }
    let pages;
    let pdf;
    const isPdf = /\.pdf$/i.test(doc.name);
    let ocrPages = 0;
    let ocrError;
    let ocrVersion;
    // Read before: its text, not the file again (savedTexts)
    const saved = (texts0 ??= await savedTexts(supabase, bucket, documents)).get(doc.path);
    if (saved && (doc.size == null || saved.size == null || Number(saved.size) === Number(doc.size)) && (!saved.ocrPages || saved.ocrVersion === OCR_VERSION)) {
      ({ pages, ocrPages, ocrVersion } = saved);
      pdf = saved.pdf || null;
    } else {
      const { data: blob, error } = await downloadWithRetry(supabase, bucket, doc.path);
      if (error) throw new Error(`${doc.name}: ${error.message}`);
      if (PHOTO.test(doc.name)) {
        ({ pages, ocrPages, error: ocrError, version: ocrVersion } = await photoText(supabase, bucket, doc, new Uint8Array(await blob.arrayBuffer())));
        // (read by OCR, as a scanned PDF is: what follows treats it alike)
        pdf = true;
      } else {
        let pictures;
        try {
          ({ pages, pdf, pictures } = await fileText(doc.name, new Uint8Array(await blob.arrayBuffer())));
        } catch {
          read.push({ name: doc.name, kind: 'unreadable' });
          continue;
        }
        // A Word file's pictures, read by OCR after its text (as photos are)
        if (pictures?.length) {
          const photos = await photoText(supabase, bucket, doc, pictures);
          pages = [...pages, ...photos.pages.filter(Boolean)];
          ({ ocrPages, error: ocrError, version: ocrVersion } = photos);
          pdf = true;
        }
      }
      if (pdf && pdf !== true) {
        const ocr = await withOcr(supabase, bucket, doc, pdf, pages, ocrUntil);
        if (!ocr.complete) throw new Error(`${doc.name}: scanned pages are still being read (OCR); the next run continues.`);
        ({ pages, ocrPages, error: ocrError, version: ocrVersion } = ocr);
      }
      // Kept only when nothing is left to read in it (OCR waiting or failed: read again once OCR has run)
      if (!ocrError) toCache.push({ path: doc.path, size: doc.size ?? null, pages, ocrPages, ocrVersion, pdf: Boolean(pdf) });
    }
    const letters = pages.join('').replace(/\s/g, '').length;
    // Not readable: almost no text in the whole file, or mostly empty pages that OCR couldn't run on (yet).
    // Once OCR has read every page, a file with a filled first page and blank signature pages counts as read.
    const ocrRan = Boolean(pdf) && !ocrError;
    if (letters < TEXT_PAGE_MIN_CHARS || (!ocrRan && letters / Math.max(pages.length, 1) < TEXT_PAGE_MIN_CHARS)) {
      // ocr: OCR found no more text, so it isn't tried again; without it (OCR failed) the next run tries again
      read.push({ name: doc.name, kind: 'scanned', pages: pages.length, ...(pdf && (ocrError ? { ocr_error: ocrError.slice(0, 200) } : { ocr: OCR_VERSION })) });
      continue;
    }
    // ocr: which OCR read its scanned pages (an older one's are read again where OCR runs, ocrPending)
    // ocr_waiting: scanned pages left for OCR where it runs (the file must be kept until then, lib/documentKeep.mjs).
    // Where OCR runs and still failed, it is marked tried (ocr_error + this OCR's version) and not queued again: a
    // waiting mark there would download the same files every hour.
    const ocrMark = ocrError && (OCR_ENABLED ? { ocr_error: ocrError.slice(0, 200), ocr: OCR_VERSION } : { ocr_waiting: true });
    read.push({ name: doc.name, kind: 'text', pages: pages.length, ...(ocrPages && { ocr_pages: ocrPages, ocr: ocrVersion }), ...ocrMark });
    const marked = pages.map(quantityColumnOf);
    texts.push(marked.map((m) => m.text).join('\n'));
    // A long table's header carried on to the pages it goes on to (carryHeader)
    let carried = null;
    // The header of the "Summary of Bid Prices" table, while the pages read are that table's
    let summaryHeader = null;
    // The lot of the rows below its heading
    let lotBelow = null;
    marked.forEach(({ text: page, quantities: column }, i) => {
      const raw = page.split('\n').map(clean);
      // A hazardous / high-alert drugs list page holds no rows (isReferenceListPage)
      const referenceList = isReferenceListPage(raw);
      if (manyLots(raw)) many = true;
      if ((/schedule\s+of\s+requirements/i.test(page) && raw.some((l) => PACKAGE_ROW.test(l))) || lotSchedule(raw)) isPackage = true;
      const lines = withTextAbove(expandVariants(raw));
      carried = carryHeader(lines, carried);
      // A "Summary of Bid Prices" page, and the pages its table goes on to (the header carried on)
      if (raw.filter(Boolean).slice(0, 8).some((l) => SUMMARY_OF_BID_PRICES.test(l))) summaryHeader = carried;
      const inSummary = Boolean(summaryHeader) && carried === summaryHeader;
      const quantities = column && columnAgrees(lines, column) ? column : null;
      // A page scanned column by column, put back together (columnRows)
      const columns = columnRows(lines);
      // Lines already read as part of a row above (a description's second line naming the molecule again, "FOLIC
      // ACID) 5 mg capsule 430 5.00 2,150.00" under "15 CAPSULE FOLIC ACID (VITAMIN B12 AND", PS 106978)
      let coveredUntil = -1;
      lines.forEach((line, n) => {
        const opens = inLotList(lines, n) ? null : lotHeading(line);
        if (opens?.items) {
          lotBelow = null;
          for (const no of opens.items) {
            lotOfItem.set(no, opens.lot);
            inLot(opens.lot, lotRowKey(no));
          }
        } else if (opens) lotBelow = opens.lot;
        // A lot ends at its subtotal or the table's line items ("LINE" / "ITEMS" over two lines, PhilGEPS 13311841)
        else if (/^\W*(?:line\s+items?\b|sub\s*-?total\b)/i.test(line) || (/^line$/i.test(line) && /^items?\b/i.test(lines[n + 1] || ''))) lotBelow = null;
        // A row's number alone on its line ("112" / "Heparin Sodium 1000iu/ml,", PhilGEPS 13321539)
        else if (lotBelow && /^\d{1,4}$/.test(line) && /^[A-Za-z]/.test(lines[n + 1] || '')) inLot(lotBelow, lotRowKey(Number(line)));
        else if (lotBelow && /[A-Za-z]{3}/.test(line)) {
          const rowHere = parseItemRow(lines, n);
          if (rowHere.quantity != null) inLot(lotBelow, lotRowKey(rowHere.item_no ?? leadingNumber(line), line));
        }
        // A molecule whose strengths follow as sub-rows: the sub-rows are the rows
        if (isVariantParent(raw, n) || n <= coveredUntil || columns?.inside.has(n)) return;
        // Our molecule on this line in one of our dosages (the dosage may be on the next two lines)
        let products = matchProducts.line(line, rowAhead(lines, n));
        if (!products.length || line.length > 400) {
          // A priced row naming our molecule with no strength at all ("5 Cetirizine, tablet 600,000" / "tablet
          // 204,000.00", PS 107269): kept aside, paired below with the same Item No.'s listing that gives our dosage
          const named = line.length <= 400 && !STRENGTH_IN_TEXT.test(line) ? matchProducts.named?.(line) || [] : [];
          if (named.length) {
            const row = withPageMeaning(lines, n, parseItemRow(lines, n));
            const itemNo = row.item_no ?? leadingNumber(line);
            if (itemNo != null && row.quantity != null && (row.unit_price != null || row.total != null) && !STRENGTH_IN_TEXT.test(row.written || line)) undosed.push({ named, item_no: String(itemNo), row, line, source: `${doc.name}, ${isPdf ? `page ${i + 1}` : PHOTO.test(doc.name) ? 'photo' : /\.zip$/i.test(doc.name) ? 'a file in the zip' : 'Word/Excel file'}` });
          }
          // A priced row naming our molecule with a strength, in a form or strength not ours ("55 Folic acid 5mg capsule
          // 5000 2.65 13,250.00": our Folic Acid is the tablet; PS 119747, user 2026-11-21): its copies with the same
          // Item No. and no numbers ("55 Folic acid 5mg" in the Technical Specifications) go with it, as for a row
          // rejected once read whole (rejected)
          const namedAndDosed = line.length <= 400 && STRENGTH_IN_TEXT.test(line) ? matchProducts.named?.(line) || [] : [];
          if (namedAndDosed.length) {
            const row = parseItemRow(lines, n);
            const itemNo = row.item_no ?? leadingNumber(line);
            if (itemNo != null && row.quantity != null && (row.unit_price != null || row.total != null)) for (const p of namedAndDosed) rejected.add(`${p}|${itemNo}`);
          }
          // Our product in our exact strength on this line alone, undone only by the lines after it: a scan that lost
          // the next row's number ran that row's strength on ("Cefepime 1 gram (IM IV)" / "Clobetasol 0.05%, 5g ...", PS
          // 154576, ABC 150.00 x 4,150 vials; user 2026-12-03 "Why is this tender no data?"). Never dropped silently:
          // kept as a line to check (lib/toCheck.mjs)
          const alone = line.length <= 400 && STRENGTH_IN_TEXT.test(line) ? matchProducts.line(line, '') : [];
          if (alone.length) outside.push({ our_products: alone, line, source: `${doc.name}, ${isPdf ? `page ${i + 1}` : PHOTO.test(doc.name) ? 'photo' : /\.zip$/i.test(doc.name) ? 'a file in the zip' : 'Word/Excel file'}` });
          return;
        }
        // Table rows often break over several lines ("65 Aztreonam 1 g Powder for" / "injection 50 vials ..."),
        // so keep the next two lines to show with it when the line alone has no quantity
        const context = lines.slice(n, n + 3).filter(Boolean).join(' / ');
        let row = withPageMeaning(lines, n, parseItemRow(lines, n));
        const fromColumns = columns?.rows.get(n);
        if (fromColumns && (row.quantity == null || (row.unit_price == null && row.total == null))) {
          const { text, ...numbers } = fromColumns;
          const money = (x) => x.toLocaleString('en-US', { minimumFractionDigits: 2 });
          const cells = [new RegExp(`${numbers.quantity.toLocaleString('en-US')}$`).test(text) ? null : numbers.quantity.toLocaleString('en-US'), numbers.unit_price != null && money(numbers.unit_price), money(numbers.total)];
          row = { ...row, description: row.description || text, ...numbers, written: [text, ...cells.filter(Boolean)].join(' '), from_columns: true };
        } else row = withWrappedDescription(lines, n, row);
        // The same reading met again (a copy of the row in another file) is read once; a copy whose first line is the
        // same but whose numbers differ is read too, keepBestReading chooses (the priced Gemcitabine row behind its
        // unpriced Schedule of Requirements copy, PhilGEPS 13300871; rows 75-77 starting alike, PhilGEPS 13282462)
        const key = [row.written || line, row.quantity, row.unit_price, row.total].join('|').toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        // The whole row read checked again, its unit column too ("44 HYDROXYUREA Oral: 500mg" / "2,400 tablet 31.00
        // ...": a tablet, not our capsule; PhilGEPS 13309534)
        if (row.written && row.written !== line) {
          const whole = new Set(matchProducts.line(row.written, rowAhead(lines, n)));
          const itemNo = row.item_no ?? leadingNumber(line);
          for (const p of products) if (!whole.has(p) && itemNo != null) rejected.add(`${p}|${itemNo}`);
          products = products.filter((p) => whole.has(p));
          if (!products.length) return;
        }
        if (row.quantity != null && row.written) {
          for (let k = n + 1; k < n + ROW_LINES && lines[k] && row.written.includes(withoutRules(lines[k])); k++) coveredUntil = k;
        }
        // The page's Quantity column read on its own (lib/ocr.mjs quantityColumn) gives the row's quantity by its
        // Item No., also when the column is shifted against the rows
        // A row whose own numbers add up (quantity × unit price = total) keeps its own quantity
        const checked = row.unit_price != null && adds(row.quantity, row.unit_price, row.total);
        const fromColumn = row.item_no != null && !checked ? quantities?.get(Number(row.item_no)) : undefined;
        if (fromColumn != null) {
          // The unit from the row itself ("60 vials Cefoxitin ..."), when its own reading had none
          const unit = row.unit || new RegExp(`^\\d{1,4}[.)]*\\s+(${KNOWN_UNIT_RE})\\s`, 'i').exec(row.written || line)?.[1];
          Object.assign(row, { quantity: fromColumn, quantity_from: 'column', ...(unit && { unit }) });
        }
        const source = `${doc.name}, ${isPdf ? `page ${i + 1}` : PHOTO.test(doc.name) ? 'photo' : /\.zip$/i.test(doc.name) ? 'a file in the zip' : 'Word/Excel file'}`;
        // Only a table's rows (user, 2026-10-27: "As long as they are not in table then dont fetch them"), not
        // specifications, bullet points or terms that name our products (PS 112460)
        if (referenceList || (!row.from_columns && !isTableRow(lines, n, row))) {
          outside.push({ our_products: products, line, source });
          return;
        }
        items.push({ our_products: products, ...withBothAmounts(strayTotal(lines, n, row)), line, context, source, ...(lotBelow && { lot: lotBelow }), ...(inSummary && { table: 'summary' }) });
      });
    });
  }
  // A listing of ours with its dosage but no numbers takes the numbers of the priced row with the same Item No. and
  // molecule that gives no strength of its own (one such row, the same quantity when both have one)
  for (const item of items) {
    if (item.unit_price != null || item.total != null) continue;
    const itemNo = item.item_no ?? leadingNumber(item.line);
    if (itemNo == null) continue;
    const pairs = undosed.filter((u) => u.item_no === String(itemNo) && u.named.some((p) => item.our_products.includes(p)) && (item.quantity == null || item.quantity === u.row.quantity));
    if (pairs.length !== 1) continue;
    const { row, source } = pairs[0];
    Object.assign(item, withBothAmounts({ ...row, description: item.description || row.description }), { source, paired_with: item.source });
  }
  dropRepeatedRows(items);
  keepBestReading(items);
  for (let k = items.length - 1; k >= 0; k--) {
    const i = items[k];
    const itemNo = i.item_no ?? leadingNumber(i.written || i.line);
    if (i.quantity == null && itemNo != null && i.our_products.every((p) => rejected.has(`${p}|${itemNo}`))) items.splice(k, 1);
  }
  // Each row under its lot, when the tender has several (a word "Lot 1" alone in a one-lot tender tags nothing)
  for (const i of items) {
    const lot = lotOfItem.get(Number(i.item_no ?? leadingNumber(i.written || i.line)));
    if (lot) i.lot = lot;
  }
  if (!many && new Set(items.map((i) => i.lot).filter(Boolean)).size < 2) for (const i of items) delete i.lot;
  const { kept, left: lotsLeftOut } = completeLots(items, lotRows);
  items.splice(0, items.length, ...kept);
  // Only a table row with its quantity and its ABC (ABC/unit or ABC total; the other is worked out) counts (user,
  // 2026-10-30: "Do not get a molecule if it is not on tab or tabular like this. It should always have quantity,
  // abc/unit, and abc total"; PhilGEPS 13314508's Terms of Reference list "2. Carboplatin 150/450 mg vl." with no
  // numbers). The rest is kept aside for checking (outside_table, why), never shown as ours. In a tender of lots they
  // stay, read or not, with their Source to check by hand: a lot's price may be given for the lot only (user, 2026-10-31)
  const whole = wholeLot(isPackage, many, items);
  const lineItems = hasLineItems(items);
  const ofLots = (isPackage || many) && !whole;
  // (the same row in two files, written a little differently, once: "Box of 100's) ..." / "Box of 100's ...")
  const copies = new Set();
  const itemised = itemisedLots(items);
  // A request for quotation: the hospital lists what it needs with quantities and leaves every price to the bidders,
  // so no row of the documents has an ABC at all ("9 Cefazolin 1g vial 300", PS 161624; "23 1000 TABLET/S Cetirizine
  // 10mg", PS 160753). Its rows are kept with their quantity, marked no_abc, the ABC left empty: set aside, the Excel
  // and View details showed the molecules' names with nothing beside them (user, 2026-11-26: "The problem is still
  // there"). A document with SOME rows priced is different: there a row without its ABC is a reading to check.
  const noPrices = !items.some(hasNumbers);
  for (let k = items.length - 1; k >= 0; k--) {
    const i = items[k];
    if (ofLots) {
      const text = String(i.written || i.line).replace(/[^a-z0-9]/gi, '').toLowerCase();
      const copy = copies.has(text);
      copies.add(text);
      if (copy) {
        items.splice(k, 1);
        continue;
      }
      if (hasNumbers(i) || !itemised.has(i.lot ?? '')) continue;
    } else if (hasNumbers(i)) continue;
    else if (noPrices && Number.isInteger(i.quantity) && i.quantity > 0) {
      i.no_abc = true;
      continue;
    }
    // (with what was read of it: shown under the Molecule tracker and in the Excel, lib/toCheck.mjs)
    outside.push({ our_products: i.our_products, line: i.written || i.line, source: i.source, why: i.quantity == null ? 'no quantity' : 'no ABC', ...(i.quantity != null && { quantity: i.quantity, unit: i.unit || null }), ...(i.description && { description: i.description }) });
    items.splice(k, 1);
  }
  if (!read.some((d) => d.kind !== 'unsupported')) return { status: 'skipped', read, error: 'No PDF, Word or Excel documents.' };
  if (!texts.length) return { status: 'skipped', read, error: 'No readable text (scanned or damaged documents).' };
  // The files' text, for reading them again without downloading them (only a tender of ours: the others' files
  // are let go after reading, lib/documentKeep.mjs)
  if (items.length || outside.some((o) => o.why)) await saveTexts(supabase, bucket, toCache);
  return {
    status: 'done',
    read,
    // How well it was read (lib/readingAccuracy.mjs): the "Check reading" alert at 70% or below, both portals
    result: { bid_data_sheet: readBidDataSheet(clean(texts.join('\n'))), items, outside_table: [...outside.filter((o) => o.why), ...outside.filter((o) => !o.why).slice(0, 100)], accuracy: readingAccuracy({ items, outside, read }),...((isPackage || many || lineItems) && { package: whole }), ...(lotsLeftOut.length && { lots_left_out: lotsLeftOut }) },
  };
}

/** A table without a header whose rows give one amount after the quantity ("Amiodarone, 150mg/3ml ampule 104
 * 34,008.00", "101 Cetirizine, 10mg tablet 9014 288,448.00", PS 107827): one meaning for the page's rows, 'price' or
 * 'total', by the rows whose amount makes sense only one way (the unit price of 9,014 tablets is not ₱288,448);
 * null when fewer than three rows decide or they split evenly */
const amountMeaningCache = new WeakMap();
const AMOUNT_VOTES_NEEDED = 3;
export function pageAmountMeaning(lines) {
  if (amountMeaningCache.has(lines)) return amountMeaningCache.get(lines);
  let asPrice = 0;
  let asTotal = 0;
  // Whole rows, also those broken over lines ("314 Ondansetron," / "2mg/ml(4mg/ml) 114 21,090.00")
  for (const [n, line] of lines.entries()) {
    if (leadingNumber(line) == null && !/\d\.\d{2}$/.test(line)) continue;
    const row = parseItemRow(lines, n);
    if (!row.quantity || (row.unit_price != null) === (row.total != null)) continue;
    const amount = row.unit_price ?? row.total;
    const price = sensibleUnitPrice(amount, row);
    const total = sensibleUnitPrice(amount / row.quantity, row);
    if (price && !total) asPrice++;
    else if (total && !price) asTotal++;
  }
  const meaning = asPrice + asTotal < AMOUNT_VOTES_NEEDED || asPrice === asTotal ? null : asPrice > asTotal ? 'price' : 'total';
  amountMeaningCache.set(lines, meaning);
  return meaning;
}
/** The row's one amount read by its page's meaning (pageAmountMeaning), unless a header names both amount columns: no
 * header, one naming only the bidder's columns ("Price Schedule for Goods" whose "ABC per line item" is printed far
 * below, PS 107827), or one naming a single amount column the page's rows contradict (a Schedule of Requirements'
 * "Quantity | Total" carried onto a list of unit prices, "Erythromycin 500 mg Tablet Tab 1200 7.38", PhilGEPS
 * 13286557) */
export function withPageMeaning(lines, n, row) {
  if (!row.quantity || (row.unit_price != null) === (row.total != null)) return row;
  const columns = headerFor(cleanLines(lines), n) || [];
  if (columns.includes('price') && (columns.includes('total') || columns.includes('abc'))) return row;
  if (columns.includes('abc')) return row;
  const meaning = pageAmountMeaning(lines);
  // Only into a reading that makes sense for this row: "Sevelamer ... 35.000 tab ... 11.00 3IRS.000.00" stays ₱11 a
  // tablet (its garbled total set aside), never a ₱11 total for 35,000 tablets (PS 108640)
  if (meaning === 'total' && row.unit_price != null && sensibleUnitPrice(row.unit_price / row.quantity, row)) {
    const { unit_price: amount, ...rest } = row;
    return { ...rest, total: amount };
  }
  if (meaning === 'price' && row.total != null && sensibleUnitPrice(row.total, row)) {
    const { total: amount, ...rest } = row;
    return { ...rest, unit_price: amount };
  }
  return row;
}

// A strength written in a text ("10mg", "2.5 mg/ml", "0.5%", "1000 IU")
const STRENGTH_IN_TEXT = /\d\s*(?:mg|mcg|µg|g|gm|grams?|ml|l|iu|units?|%)(?![A-Za-z])/i;

// The whole tender bought as one in its Schedule of Requirements' Quantity column: "Supply and Delivery of Drugs and
// Medicines 1 lot (160 items only)" (PhilGEPS 13307875), "258 PACK CESAREAN PACK 1 LOT" (PhilGEPS 13270736), "1 package
// Pharmaceutical Supplies 15,832,478.00" (PhilGEPS 13274749). Only below the schedule's own heading: the Bid Data
// Sheet's "number of lot(s): 1 lot" or "single lot" is said of itemised tenders too (PS 97220, PhilGEPS 13296270)
const LOT_QUANTITY = /(?<![\d.,])\b1\s+(?:lots?|packages?|lump[\s-]*sum)\b/i;
const SCHEDULE_HEADING = /schedule\s+of\s+requirements/i;
const SCHEDULE_REACH = 40;
// A price list headed by the whole tender as one lot with its budget ("1 LOT VARIOUS DRUG AND MEDICINES 6,282,909.00",
// ending "Per Lot Basis Total: Php6,282,909.00"; ceiling prices only, no quantities, PhilGEPS 13299815)
const LOT_TOTAL_ROW = /^\W{0,2}1[.)]?\s+(?:lots?|packages?|lump[\s-]*sum)\s+(?=.*\b(?:drugs?|medicines?|supplies|pharmaceutical)\b)[A-Za-z].*?\s\d[\d,]*\.\d{2}$/i;
// The Bid Data Sheet counting two or more lots or line items: "The number of lot(s): 3 LOTS", "The number of items:
// Seventy-Six (76) line items" / "Six (6) lots" (PS 114065, 119068): not one whole lot. Its count is the first thing
// said, so "1 lot/ Eighty Six (86) items" stays one lot
const BDS_COUNT = /\b(?:number|no\.?)\s+of\s+(?:lots?|items?)\s*(?:\(s\)|\/s)?\s*[:.-]\s*(.+)$/i;
const COUNT_WORDS = /^(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/i;
const countOf = (text) => /^\(?(\d{1,4})\)?(?![\d,]|\.\d)/.exec(text)?.[1] ?? /^[a-z-]+\s*\((\d{1,4})\)/i.exec(text)?.[1] ?? (COUNT_WORDS.test(text) ? 2 : null);
export const manyLots = (lines) => !lines.some((line) => BDS_ONE_LOT.test(line)) && lines.some((line) => Number(countOf(BDS_COUNT.exec(line)?.[1]?.trim() || '')) >= 2);

// The lot a line opens: "LOT 1 - (Item Nos. 6 & 7) the offered products must be of the same brand", "LOT 4 - (Item Nos.
// 22 to 23)" (those rows only, PS 119068), or a heading "Lot 3: ORAL MEDICINES" (the rows below it)
// (or a title in capitals: "LOT 10 ANTINEOPLASTIC", "LOT 8-A ANTIBACTERIALS FOR SYSTEMIC USE", PhilGEPS 13316934)
// (or its items in brackets: "Lot No. 1 (Item No. 402 to 417)", PS 157556)
const LOT_LINE = /^\W*lot\s*(?:no\.?|number|#)?\s*(\d{1,3}(?:-[A-Z]\b)?)\b\s*(?:(?:[:.)–—-]|(?=\(\s*items?\b))\s*(.*)|[A-Z][A-Z0-9 ,.&/()'-]*)?$/i;
const LOT_SEPARATOR = /^\W*lot\s*(?:no\.?|number|#)?\s*[\dA-Z-]+\s*(?:[:.)–—-]|\(\s*items?\b)/i;
const LOT_IN_TITLE = /\s[–—-]\s*LOT\s+(\d{1,3})\s*:/i;
const LOT_ITEMS = /items?\s*nos?\.?\s*(\d+)\s*(&|and|to|-|–|,)\s*(\d+)/i;
// A list of lots with their amounts ("LOT 1 PhP50,000.00" / "LOT 2 PhP25,000.00", the bid security table, PhilGEPS
// 13314851) names them; it opens none
const LOT_AMOUNT = /\d[\d,]*\.\d{2}\s*$/;
export const inLotList = (lines, n) => LOT_AMOUNT.test(lines[n] || '') && [lines[n - 1], lines[n + 1]].some((l) => LOT_AMOUNT.test(l || '') && lotHeading(l));

export function lotHeading(line) {
  const m = LOT_LINE.exec(line || '');
  // Or in a title: "FIRST QUARTER 2027 – LOT 1: DRUGS AND MEDICINES FOR JANUARY 2027 (EPA)" (PS 114065)
  const titled = !m && LOT_IN_TITLE.exec(line || '');
  if (titled) return { lot: `Lot ${Number(titled[1])}` };
  // ("Lot 1 shall be delivered": a sentence)
  if (!m || (/\s[a-z]/.test(line) && !LOT_SEPARATOR.test(line))) return null;
  const lot = `Lot ${m[1].toUpperCase()}`;
  const range = LOT_ITEMS.exec(m[2] || '');
  if (!range) return { lot };
  const [from, to] = [Number(range[1]), Number(range[3])];
  const spans = /to|-|–/.test(range[2]) && to > from && to - from < 200;
  return { lot, items: spans ? Array.from({ length: to - from + 1 }, (_, k) => from + k) : [from, to] };
}

// A row in a lot's table: its Item No., else its text
export const lotRowKey = (itemNo, line) => (itemNo != null ? `#${itemNo}` : String(line).replace(/[^a-z0-9]/gi, '').toLowerCase());

// Of several lots, a lot counts only when every molecule in it is ours (user, 2026-10-31: "A lot need to have complete
// molecules offer to be include so if they have total of 5 molecules in a lot then 5 were compliant to us then fetch
// that. When it became 4 then exclude it"). lotRows: lot -> keys of all its rows. Returns the rows kept and the lots
// left out: { lot, ours, of, molecules }. A lot whose rows couldn't be counted stays
// A tender of line items with some lots among them (Lot No. 1 (Item No. 402 to 417) after items 1 to 401): the lots
// are left out whole, ours or not (user, 2026-12-05, PS 157556: "if you see something like this with the mark of Lot 1
// or Lot 2. Do not consider their molecules in the list")
export function completeLots(items, lotRows) {
  const left = [];
  const ours = (lot) => items.filter((i) => i.lot === lot);
  const amongLineItems = lotRows.size > 0 && hasLineItems(items.filter((i) => !i.lot));
  for (const [lot, rows] of lotRows) {
    if (amongLineItems && ours(lot).length) {
      left.push({ lot, ours: ours(lot).length, of: rows.size, molecules: [...new Set(ours(lot).flatMap((i) => i.our_products))], among_line_items: true });
      continue;
    }
    const mine = new Set(ours(lot).map((i) => lotRowKey(i.item_no ?? leadingNumber(i.written || i.line), i.line)));
    // By Item No. unless only a few rows have one (a wrapped row's other lines are no rows; PS 114065 has 4 in 115)
    const numbered = [...rows].filter((key) => key.startsWith('#'));
    const all = numbered.length * 5 >= rows.size ? numbered : [...rows];
    if (!mine.size || !all.length || mine.size >= all.length || all.every((key) => mine.has(key))) continue;
    left.push({ lot, ours: mine.size, of: all.length, molecules: [...new Set(ours(lot).flatMap((i) => i.our_products))] });
  }
  const out = new Set(left.map((l) => l.lot));
  return { kept: items.filter((i) => !out.has(i.lot)), left };
}

// Hidden only when the documents give one lot and no line items: a row of ours with a quantity is a line item (not a
// row asking for "1 lot" or "1 package")
// (and its own ABC: a lot's list of contents with quantities only is the lot, not line items; user, 2026-11-06,
// PhilGEPS 13307875 "This is a lot ... if it is a one single lot then do not include them")
export const hasLineItems = (items) => items.some((i) => i.quantity != null && (i.unit_price != null || i.total != null) && !/^(?:lots?|packages?)\b/i.test(i.unit || ''));
// A tender the documents give as ONE lot is not ours to bid on, line items or not (user, 2026-11-26: "As long as it is
// mark 'Single Lot' or 'Lot One' in the documents then skip and do not fetch them in bid match"; replaces 2026-10-31's
// "one lot but has line items then still show it"). Several lots are still shown (manyLots). items: kept for the callers
// Since 2026-12-05 line items win again (user: "Yes, line items win there too", asked about documents saying "number of
// lot(s): One (1)" while listing rows each with its own Qty and ABC; PS 157556): such a tender is no lot
export const wholeLot = (oneLot, many, items) => oneLot && !many && !hasLineItems(items);

const SINGLE_LOT_TEXT = /\bsingle\s+lot\b|\bone\s*\(\s*1\s*\)\s*lot\b(?!s)|\blot\s+type\s*:?\s*single\b/i;
const TEMPLATE_LOT_CLAUSE = /grouped\s+in\s+a\s+single\s+lot|partial\s+bids?\s+(?:is|are)\s+not\s+allowed|sub-?\s?lots/i;
export function lotSchedule(lines) {
  // The Bid Data Sheet first: "The number of lot(s): One (1)" (user, 2026-10-30: "Always check the Bid Data Sheet
  // first because that is mostly where the Lot is indicated"; PS 107468 lists priced items but is one lot)
  if (lines.some((line, n) => BDS_ONE_LOT.test(line) || (/\b(?:number|no\.?)\s+of\s+lots?\s*(?:\(s\)|\/s)?\s*[:.-]?\s*$/i.test(line) && /^\s*(?:one\b|1\b|\(1\))/i.test(lines[n + 1] || '')))) return true;
  // "Single Lot", "one (1) lot", "Lot Type: Single" written anywhere (user, 2026-11-26)
  // ... but not the Bid Data Sheet's template clause "Partial bid is not allowed. The goods are grouped in a single lot
  // and the lot shall not be divided into sub-lots": left in tenders the website itself lists as Multi Lot (PS 161025,
  // user 2026-11-26: "It says multi lot therefore we need to fetch it"; PS 165581 states 3 lots beside it)
  if (lines.some((line) => SINGLE_LOT_TEXT.test(line) && !TEMPLATE_LOT_CLAUSE.test(line))) return true;
  if (lines.some((line) => LOT_TOTAL_ROW.test(line.trim()))) return true;
  let heading = -Infinity;
  const rows = lines.filter((line, n) => {
    // Not a table of contents' entry ("Section VI. Schedule of Requirements ....... 67")
    if (SCHEDULE_HEADING.test(line) && !/\.{4,}|…/.test(line)) heading = n;
    return n - heading <= SCHEDULE_REACH && LOT_QUANTITY.test(line) && !/number\s+of\s+lots?|lot\s*no\b|single\s+lot/i.test(line);
  });
  // Several rows of 1 lot each are several lots, not one whole
  return new Set(rows.map((line) => line.trim().toLowerCase())).size === 1;
}

// Reads the tenders whose documents are new or changed, a few at a time, until maxMs has passed.
// onProgress(done, total) after each tender. Returns { read, failed, left, idle }.
// notices: the Sync's own (just saved), so they aren't loaded back. Without refs (the keep-alive's run) it stops
// at once when nothing changed since its last full pass (lib/docsIdle.mjs; idle: true).
export async function analyzePending({ maxMs = 200000, refs: only, notices: given, onProgress } = {}) {
  const started = Date.now();
  const supabase = admin();
  const matchProducts = await loadMatcher(admin());
  const stamp = only ? null : await docsStamp(supabase, `${matchProducts.key}|${RULES_VERSION}|${OCR_ENABLED}`);
  if (await docsIdle(supabase, stamp)) return { read: 0, failed: 0, left: 0, idle: true };

  const notices = given || (await supabase.from('ps_philgeps_snapshot').select('notices').eq('id', 'latest').maybeSingle()).data?.notices;
  // What was read in each file is needed only where OCR runs (ocrPending); elsewhere whether there is a reading
  const { data: done } = await allRows(() => supabase.from('ps_tender_analysis').select(`ref, documents_key, accuracy:result->accuracy->percent, ${OCR_ENABLED ? 'documents_read' : 'documents_read:documents_read->0'}`).order('ref'));
  const known = new Map((done || []).map((r) => [r.ref, r]));
  // Screened tenders first (user, 2026-10-27): the ones the team bids on
  const { data: screened } = await supabase.from('screened_tenders').select('ref').eq('source', 'ps');
  const isScreened = new Set((screened || []).map((s) => String(s.ref)));
  // Files whose text is saved (read again without a download) and, with the month's downloads used up, only the
  // tenders whose files need none: the others wait for next month instead of failing at every run (220 tenders
  // retried each hour in November 2026, each a write and time in the Sync)
  const saved = await savedTextPaths(supabase, BUCKET);
  const overBudget = await downloadsOverBudget(supabase);
  const files = (n) => n.documents.filter((d) => d.path && !d.removed);
  const onDisk = (d) => Boolean(supabase.storage?.local && supabase.storage.exists(BUCKET, d.path));
  const noDownload = (n) => files(n).every((d) => saved.has(d.path) || justDownloaded.has(`${BUCKET}/${d.path}`) || onDisk(d));
  const queue = Object.entries(notices || {})
    .filter(([ref, n]) => (!only || only.includes(ref)) && n.documents?.some((d) => d.path))
    // Read again only when it can change something (lib/readAgain.mjs): never a closed tender, nor one read to 100%
    // for a Product List or rules change alone unless its text is saved
    .filter(([ref, n]) => {
      const r = known.get(ref);
      return readAgain({ stored: r ? r.documents_key : null, wanted: documentsKey(n, matchProducts.key), accuracy: r?.accuracy ?? null, closed: noticeClosed(n), textSaved: files(n).every((d) => saved.has(d.path)), ocrWaiting: Boolean(r) && ocrPending(r.documents_read) });
    })
    .filter(([, n]) => !overBudget || noDownload(n))
    // Screened tenders first, then those that mention our products
    .sort(([refA, a], [refB, b]) => Number(isScreened.has(refB)) - Number(isScreened.has(refA)) || (b.matched?.length || 0) - (a.matched?.length || 0));

  let readCount = 0;
  let failed = 0;
  let next = 0;
  const worker = async () => {
    while (next < queue.length && Date.now() - started < maxMs) {
      const [ref, notice] = queue[next++];
      let outcome;
      try {
        outcome = await readTender(supabase, matchProducts, notice, { ocrUntil: started + maxMs });
      } catch (e) {
        outcome = { status: 'failed', error: e.message };
      }
      if (outcome.status === 'failed') failed++;
      else readCount++;
      // A failed reading never replaces an earlier one (user, 2026-11-19: PS 140616 and 16 other Screened tenders
      // showed "reading budget is used up" in place of their lines). Its documents_key stays the old one, so it is
      // tried again next run; PhilGEPS does the same (philgepsSync.mjs keeps details when readTenderDocuments fails)
      if (outcome.status === 'failed' && known.get(ref)?.documents_read) {
        await onProgress?.(readCount + failed, queue.length);
        continue;
      }
      // Read to the end and none of ours (not Screened either): its files aren't kept. The names go with the
      // reading, so the Sync doesn't download them again (psSync.mjs readNotice; lib/documentKeep.mjs)
      let removed = [];
      // (a table line of ours without its Qty or ABC makes the tender ours too: its files stay, to check it by hand)
      if (outcome.result && !outcome.result.items?.length && !setAsideProducts(outcome.result.outside_table).length && !notice.matched?.length && !isScreened.has(ref) && fullyRead(outcome.status, outcome.read)) {
        const kept = await dropFiles(supabase, 'ps-documents', notice.documents);
        removed = kept.filter((d) => d.removed).map(({ name, size, url, path }) => ({ name, size, url, path }));
      }
      await supabase.from('ps_tender_analysis').upsert({
        ref,
        status: outcome.status,
        result: outcome.result ? { ...outcome.result, ...(removed.length && { files_removed: removed }) } : null,
        documents_read: outcome.read || null,
        // A failed reading keeps no key, so the next run tries again
        documents_key: outcome.status === 'failed' ? null : documentsKey(notice, matchProducts.key),
        error: outcome.error || null,
        model: RULES_VERSION,
        analyzed_at: new Date().toISOString(),
      });
      await onProgress?.(readCount + failed, queue.length);
    }
  };
  await Promise.all(Array.from({ length: TENDERS_AT_ONCE }, worker));
  // Everything was tried: the next runs stop at once until a Sync, the product list or the month changes (the
  // failed ones are tried again then)
  if (next >= queue.length) await markDocsIdle(supabase, stamp);
  return { read: readCount, failed, left: queue.length - next };
}

// Closed Screened tenders (user, 2026-12-01): a closed tender leaves Bid Match and the Sync's notices, so
// analyzePending never sees it again, and a reading that failed (November's download budget), was skipped (a scan
// before OCR) or was made with older rules stayed as it was; the Screened export then had names only. Their files
// are kept (lib/documentKeep.mjs keeps Screened tenders' files) under ps-documents/<ref>/, so the file list is
// rebuilt from there and read like any tender. Only readings with no complete line are read again: failed or
// skipped ones at most once a day, done ones once per rules version.
// notices: the latest Sync's (open tenders are analyzePending's). Returns { read, failed, left }.
export async function readClosedScreened({ maxMs = 200000, notices: given, onProgress } = {}) {
  const started = Date.now();
  const supabase = admin();
  const { data: screened } = await supabase.from('screened_tenders').select('ref').eq('source', 'ps');
  const notices = given || (await supabase.from('ps_philgeps_snapshot').select('notices').eq('id', 'latest').maybeSingle()).data?.notices || {};
  const closed = [...new Set((screened || []).map((s) => String(s.ref)))].filter((ref) => !notices[ref]);
  if (!closed.length) return { read: 0, failed: 0, left: 0 };
  const { data: readings } = await supabase.from('ps_tender_analysis').select('ref, status, model, analyzed_at, result, documents_read').in('ref', closed);
  const known = new Map((readings || []).map((r) => [r.ref, r]));
  const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
  const queue = closed.filter((ref) => {
    const r = known.get(ref);
    if (!r) return true;
    if (hasLineItems(r.result?.items || []) && !ocrPending(r.documents_read)) return false;
    if (r.status === 'done') return r.model !== RULES_VERSION || ocrPending(r.documents_read);
    return Date.parse(r.analyzed_at) < dayAgo;
  });

  const matchProducts = await loadMatcher(supabase);
  let readCount = 0;
  let failed = 0;
  let next = 0;
  while (next < queue.length && Date.now() - started < maxMs) {
    const ref = queue[next++];
    const { data: listed } = await supabase.storage.from(BUCKET).list(ref);
    const documents = (listed || []).filter((f) => f.id && !f.name.startsWith('_')).map((f) => ({ name: f.name, path: `${ref}/${f.name}`, size: f.metadata?.size ?? null }));
    if (!documents.length) continue;
    const notice = { documents };
    let outcome;
    try {
      outcome = await readTender(supabase, matchProducts, notice, { ocrUntil: started + maxMs });
    } catch (e) {
      outcome = { status: 'failed', error: e.message };
    }
    // As in analyzePending: a failed reading never replaces an earlier one that read files
    if (outcome.status === 'failed') failed++;
    else readCount++;
    if (!(outcome.status === 'failed' && known.get(ref)?.documents_read)) {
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
    await onProgress?.(readCount + failed, queue.length);
  }
  return { read: readCount, failed, left: queue.length - next };
}
