import { createWorker } from 'tesseract.js';
import { getResolvedPDFJS, renderPageAsImage } from 'unpdf';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// OCR for scanned bid documents: a PDF page with no text layer is a picture of the page (a JPEG or a fax-style
// 1-bit image). That picture is taken out of the PDF (no browser or canvas needed) and read with tesseract.js
// (WebAssembly, so the same code runs on the deployed server and on a team computer). The English model
// ships with the app (@tesseract.js-data/eng); it is only downloaded when that copy can't be found.
// psDocs.mjs readDocuments calls ocrPdfPages for the pages that have too little text.

// ocr-5: a table read column by column (every name, then every strength, every quantity ...) is put back into its
//        rows by where each line stands on the page (rowsAcross).
// ocr-4: an item table's Quantity column read on its own and paired with the rows (quantityColumn).
// ocr-3: pages straightened and table rules taken out before reading (rows of an item table came out mixed).
// ocr-2: pages without one big scanned picture (vector-outline text, small scans) are drawn and read
export const OCR_VERSION = 'ocr-5';
// A page's text that lists a table column by column: a run of lines that are each one amount or one whole number and
// nothing else (a page read across never has that many in a row). Only such pages are read again by ocr-5.
const CELL_ALONE = /^\W{0,2}(?:[\d,]*\d[.,]\d{2}|\d{1,3}(?:,\d{3})+|\d{1,6})\W{0,2}$/;
const CELLS_IN_A_ROW = 8;
export function readByColumns(text) {
  let run = 0;
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    run = CELL_ALONE.test(line.trim()) ? run + 1 : 0;
    if (run >= CELLS_IN_A_ROW) return true;
  }
  return false;
}
// An older version's page still as good as this one's: ocr-3 read the same apart from the Quantity column, and ocr-4
// apart from the pages read column by column
export const OCR_STILL_GOOD = { 'ocr-3': (text) => !/quantity/i.test(text) && !readByColumns(text), 'ocr-4': (text) => !readByColumns(text) };
const LANG_DIR = '4.0.0_best_int';
const MIN_IMAGE_SIDE = 1000; // smaller pictures are logos or stamps, not a scanned page
const INK_THRESHOLD = 150; // lighter grey is paper, or text showing through from the back of the sheet
const PSM_SINGLE_COLUMN = '4';

// The model in frontend/node_modules (the server's working folder is frontend/, here and when deployed; the
// next.config.mjs tracing includes it). Not require.resolve: the bundler replaces that with a module id.
function localLangPath() {
  const dir = path.join(process.cwd(), 'node_modules', '@tesseract.js-data', 'eng', LANG_DIR);
  return existsSync(path.join(dir, 'eng.traineddata.gz')) ? dir : null;
}

async function startWorker() {
  const local = localLangPath();
  let worker;
  if (local) {
    try {
      worker = await createWorker('eng', 1, { langPath: local, cacheMethod: 'none' });
    } catch {
      // fall back to the download below
    }
  }
  worker ||= await createWorker('eng', 1, { cachePath: tmpdir() });
  // Lines read across the whole page width: keeps an item table's row (item no. ... description ... qty) on
  // one line, where tesseract's default layout analysis splits the columns into separate blocks
  await worker.setParameters({ tessedit_pageseg_mode: PSM_SINGLE_COLUMN });
  return worker;
}

// The biggest picture drawn on the page, or null when there is none big enough to be the scanned page
async function pageImage(pdf, pageNumber) {
  const { OPS } = await getResolvedPDFJS();
  const page = await pdf.getPage(pageNumber);
  const ops = await page.getOperatorList();
  let best = null;
  for (let i = 0; i < ops.fnArray.length; i++) {
    let image;
    if (ops.fnArray[i] === OPS.paintImageXObject) {
      const key = ops.argsArray[i][0];
      image = await new Promise((resolve) => (key.startsWith('g_') ? page.commonObjs : page.objs).get(key, resolve));
    } else if (ops.fnArray[i] === OPS.paintInlineImageXObject) {
      image = ops.argsArray[i][0];
    }
    if (!image?.data || !image.width || !image.height) continue;
    if (!best || image.width * image.height > best.width * best.height) best = image;
  }
  return best && Math.max(best.width, best.height) >= MIN_IMAGE_SIDE ? best : null;
}

// Straightening: a page fed into the scanner a little crooked puts each table row on a slant, so tesseract mixes
// rows and columns. The angle (within ±MAX_SKEW) at which the ink lines up in the most distinct rows, measured on
// a sample of the ink (every SKEW_STEP-th pixel).
const MAX_SKEW = 4;
const SKEW_STEP = 4;
function skewAngle(gray, width, height) {
  const points = [];
  for (let y = 0; y < height; y += SKEW_STEP) for (let x = 0; x < width; x += SKEW_STEP) if (gray[y * width + x] < 128) points.push(x, y);
  const sharpness = (deg) => {
    const sin = Math.sin((deg * Math.PI) / 180);
    const cos = Math.cos((deg * Math.PI) / 180);
    const rows = new Map();
    for (let i = 0; i < points.length; i += 2) {
      const row = Math.round((points[i + 1] * cos - points[i] * sin) / SKEW_STEP);
      rows.set(row, (rows.get(row) || 0) + 1);
    }
    let sum = 0;
    for (const n of rows.values()) sum += n * n;
    return sum;
  };
  let best = 0;
  let bestSharpness = sharpness(0);
  const tryAngle = (deg) => {
    const s = sharpness(deg);
    if (s > bestSharpness) [best, bestSharpness] = [deg, s];
  };
  for (let deg = -MAX_SKEW; deg <= MAX_SKEW; deg += 0.5) tryAngle(deg);
  const coarse = best;
  for (let deg = coarse - 0.4; deg <= coarse + 0.41; deg += 0.1) tryAngle(Math.round(deg * 10) / 10);
  return best;
}

// The page turned by `deg` around its centre (paper fills the corners)
function rotate(gray, width, height, deg) {
  if (!deg) return gray;
  const sin = Math.sin((deg * Math.PI) / 180);
  const cos = Math.cos((deg * Math.PI) / 180);
  const cx = width / 2;
  const cy = height / 2;
  const out = new Uint8Array(width * height).fill(255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // where this pixel of the straightened page was on the scan
      const sx = cos * (x - cx) - sin * (y - cy) + cx;
      const sy = sin * (x - cx) + cos * (y - cy) + cy;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      if (x0 < 0 || y0 < 0 || x0 >= width - 1 || y0 >= height - 1) continue;
      const ax = sx - x0;
      const ay = sy - y0;
      const i = y0 * width + x0;
      out[y * width + x] = (gray[i] * (1 - ax) + gray[i + 1] * ax) * (1 - ay) + (gray[i + width] * (1 - ax) + gray[i + width + 1] * ax) * ay;
    }
  }
  return out;
}

// Table rules (the grid of an item table): straight runs of ink longer than RULE_MIN of the page width, with gaps
// up to RULE_GAP px and at least RULE_FILL of them ink, are turned into paper with RULE_MARGIN px on each side.
// Left in, tesseract reads them as "|", "[", "]" and runs the cells together ("propofol fomgmizom" for
// "Propofol 10mg/ml,20ml"). A line of small text on a low-resolution scan also gives long runs with small gaps,
// but far less ink in them: it stays.
const RULE_MIN = 0.04;
const RULE_GAP = 3;
const RULE_FILL = 0.85;
const RULE_MARGIN = 2;
const RULE_INK = 160;
function removeRules(gray, width, height) {
  const out = gray.slice();
  const min = Math.round(width * RULE_MIN);
  // Every row (then every column) of pixels: at(line, pos) is the pixel index of position pos on that line
  const sweep = (lines, length, at) => {
    for (let line = 0; line < lines; line++) {
      let start = -1;
      let last = -1;
      let inked = 0;
      for (let pos = 0; pos <= length; pos++) {
        const ink = pos < length && gray[at(line, pos)] < RULE_INK;
        if (ink) {
          if (start < 0) [start, inked] = [pos, 0];
          last = pos;
          inked++;
        } else if (start >= 0 && pos - last > RULE_GAP) {
          if (last - start >= min && inked >= (last - start + 1) * RULE_FILL) {
            for (let k = start; k <= last; k++) {
              for (let d = -RULE_MARGIN; d <= RULE_MARGIN; d++) if (line + d >= 0 && line + d < lines) out[at(line + d, k)] = 255;
            }
          }
          start = -1;
        }
      }
    }
  };
  sweep(height, width, (y, x) => y * width + x);
  sweep(width, height, (x, y) => y * width + x);
  return out;
}

// The picture as greyscale (0 = ink, 255 = paper) at a size tesseract reads well, as a PGM file:
// - 1-bit scans (fax-style, ~200 dpi): lone specks removed, then doubled in size,
// - colour or grey scans: anything lighter than INK_THRESHOLD becomes paper (darker greys stay, keeping the
//   letters' edges),
// then straightened and the table rules taken out.
function toPgm({ data, width, height }) {
  let gray = new Uint8Array(width * height);
  const rowBytes = Math.ceil(width / 8);
  // (also a 1-bit scan a row or so short of its size: "BDS_273.pdf", 4958 x 8258, came a row short, was taken for a
  // grey picture and read as noise: no text at all on any page, PS 164901; user 2026-11-26)
  const oneBit = data.length === rowBytes * height || (data.length < width * height && Math.abs(data.length - rowBytes * height) <= rowBytes * 2);
  if (oneBit) {
    let set = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const bit = ((data[y * rowBytes + (x >> 3)] ?? 255) >> (7 - (x & 7))) & 1;
      gray[y * width + x] = bit ? 255 : 0;
      set += bit;
    }
    // Mostly "ink" means the bits are the other way round
    if (set < gray.length / 2) for (let i = 0; i < gray.length; i++) gray[i] = 255 - gray[i];
    const cleaned = gray.slice();
    for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      if (gray[i] || gray[i - 1] === 0 || gray[i + 1] === 0) continue;
      let neighbours = 0;
      for (const j of [i - width - 1, i - width, i - width + 1, i + width - 1, i + width, i + width + 1]) if (gray[j] === 0) neighbours++;
      if (!neighbours) cleaned[i] = 255;
    }
    gray = cleaned;
  } else {
    const channels = Math.round(data.length / (width * height)) || 1;
    for (let i = 0; i < gray.length; i++) {
      const p = i * channels;
      const v = channels >= 3 ? data[p] * 0.299 + data[p + 1] * 0.587 + data[p + 2] * 0.114 : data[p];
      gray[i] = v < INK_THRESHOLD ? v : 255;
    }
  }
  gray = removeRules(rotate(gray, width, height, skewAngle(gray, width, height)), width, height);
  const scale = width < 2000 ? 2 : width > 4000 ? 0.5 : 1;
  const W = Math.round(width * scale);
  const H = Math.round(height * scale);
  let out = gray;
  if (scale !== 1) {
    out = new Uint8Array(W * H);
    for (let Y = 0; Y < H; Y++) {
      const fy = Math.min(Y / scale, height - 1.001);
      const y0 = fy | 0;
      const ay = fy - y0;
      for (let X = 0; X < W; X++) {
        const fx = Math.min(X / scale, width - 1.001);
        const x0 = fx | 0;
        const ax = fx - x0;
        const i = y0 * width + x0;
        out[Y * W + X] = (gray[i] * (1 - ax) + gray[i + 1] * ax) * (1 - ay) + (gray[i + width] * (1 - ax) + gray[i + width + 1] * ax) * ay;
      }
    }
  }
  return Buffer.concat([Buffer.from(`P5\n${W} ${H}\n255\n`), out]);
}

// Common OCR slips, so lib/products.mjs can read the names and dosages:
// - "50mgimL" / "50mg/mt" -> "50mg/mL", "Smg/5ml" -> "5mg/5ml" (an S before a unit is a 5),
// - "C etirizine" -> "Cetirizine" (a capital split from its word; not A or I, which are words),
// - "jAmiodarene" -> "Amiodarene" (a table rule read as j, l or | stuck to the name).
const fixDosages = (text) =>
  text
    .replace(/(\d\s*(?:mg|mcg|g|iu|units?))\s*[il1|]\s*m[lLt1I]\b/gi, '$1/mL')
    .replace(/(\d\s*(?:mg|mcg|g|iu|units?)\s*\/\s*)m[t1I]\b/gi, '$1mL')
    .replace(/(?<![A-Za-z\d])S(?=\s?(?:mg|mcg|ml)\b)/g, '5')
    .replace(/(?<![A-Za-z])([B-HJ-Z]) (?=[a-z]{4,})/g, '$1')
    .replace(/(?<![A-Za-z])[jl|]([A-Z][a-z]{3,})/g, '$1');

// The whole page drawn as a picture (PNG), for pages whose text is neither a text layer nor one big scanned
// picture: letters drawn as vector outlines ("print to PDF" as curves), or a scan smaller than MIN_IMAGE_SIDE.
// Needs @napi-rs/canvas, installed only where OCR runs (the GitHub OCR job, a team computer; not the deployed
// server, which doesn't OCR); null without it.
const RENDER_SCALE = 3; // ~216 dpi for an A4 / letter page
async function renderedPage(pdf, pageNumber) {
  let canvas;
  try {
    const name = '@napi-rs/canvas';
    canvas = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ name);
  } catch {
    return null;
  }
  // From the file's bytes: a document opened without a canvas can't be drawn ("not available in this environment")
  return Buffer.from(await renderPageAsImage(await pdf.getData(), pageNumber, { canvasImport: async () => canvas, scale: RENDER_SCALE }));
}

const letterCount = (text) => (text || '').replace(/\s/g, '').length;
const FEW_LETTERS = 40; // a page read from its picture with fewer letters than this is drawn and read again

// Reads the given pages (1-based) of a PDF (a pdf.js document) until `until` (a time in ms).
// Returns { texts: { [page]: text }, done: pages finished }. A page with nothing readable gives ''.
// An item table's Quantity column read on its own, paired with the rows in order. Some forms print the column
// shifted half a row or more against the rows (PS 111619 Biñan City Hospital: a tall "Quantity" header pushes
// every value down; row 60 Cefoxitin's 500 sits beside "Purpose", under the table), so a value can't be given
// to the row it sits beside. Read alone, the column gives one value per row, top to bottom, and the Item No.
// column gives the rows. Only when the values are exactly one per row (most Item Nos. read, the last one
// fixing the range) is the page marked, as a last line "@@quantity-column <first row> <value> <value> ...",
// which psDocs.mjs readDocuments uses for the rows' quantities. Else null (the rows keep their own reading).
export const QUANTITY_COLUMN_MARK = '@@quantity-column';
const COLUMN_PAD = 80; // px beside a column's header word that still belong to the column
const ITEM_ROWS_READ = 0.7; // share of the rows whose Item No. must be read for the range to be trusted
async function quantityColumn(worker, pgm, blocks) {
  const words = blocks.flatMap((b) => (b.paragraphs || []).flatMap((p) => (p.lines || []).flatMap((l) => l.words || [])));
  const head = words.find((w) => /^quantity$/i.test(w.text));
  if (!head) return null;
  // The Item No. column: under "Item", or else everything left of "Unit" (OCR may miss the "Item No." words)
  const itemHead = words.find((w) => /^item$/i.test(w.text) && w.bbox.x1 < head.bbox.x0);
  const unitHead = words.find((w) => /^unit$/i.test(w.text) && w.bbox.x1 < head.bbox.x0 && Math.abs(w.bbox.y0 - head.bbox.y0) < 150);
  const itemSpan = itemHead ? [itemHead.bbox.x0 - COLUMN_PAD, itemHead.bbox.x1 + COLUMN_PAD] : unitHead ? [0, unitHead.bbox.x0 - 10] : null;
  if (!itemSpan) return null;
  const end = words.find((w) => /^(purpose|total|requested|prepared)/i.test(w.text) && w.bbox.y0 > head.bbox.y1);
  const header = /^P5\n(\d+) (\d+)\n255\n/.exec(pgm.subarray(0, 40).toString('latin1'));
  const W = Number(header[1]);
  const H = Number(header[2]);
  const pixels = pgm.subarray(header[0].length);
  const top = head.bbox.y1 + 5;
  const bottom = Math.min(H, (end ? end.bbox.y1 : H) + 40);
  // The numbers of one column, top to bottom (only digits and commas are read)
  const column = async (x0, x1) => {
    const left = Math.max(0, Math.round(x0));
    const width = Math.min(W, Math.round(x1)) - left;
    const height = bottom - top;
    if (width < 10 || height < 10) return [];
    const crop = Buffer.alloc(width * height);
    for (let y = 0; y < height; y++) pixels.copy(crop, y * width, (top + y) * W + left, (top + y) * W + left + width);
    const { data } = await worker.recognize(Buffer.concat([Buffer.from(`P5\n${width} ${height}\n255\n`), crop]), {}, { blocks: true });
    return (data.blocks || [])
      .flatMap((b) => (b.paragraphs || []).flatMap((p) => p.lines || []))
      .map((l) => l.text.trim())
      .filter((t) => /^\d[\d,]*$/.test(t))
      .map((t) => Number(t.replace(/,/g, '')));
  };
  await worker.setParameters({ tessedit_pageseg_mode: '6', tessedit_char_whitelist: '0123456789,' });
  let values;
  let items;
  try {
    values = await column(head.bbox.x0 - COLUMN_PAD, head.bbox.x1 + COLUMN_PAD);
    items = await column(...itemSpan);
  } finally {
    await worker.setParameters({ tessedit_pageseg_mode: PSM_SINGLE_COLUMN, tessedit_char_whitelist: '' });
  }
  if (values.length < 3) return null;
  // The rows: the last Item No. whose range (as many rows as values, ending there) holds the most Item Nos. read
  const found = new Set(items);
  let best = null;
  for (const last of found) {
    const start = last - values.length + 1;
    if (start < 1) continue;
    let read = 0;
    for (let k = start; k <= last; k++) if (found.has(k)) read++;
    if (!best || read > best.read) best = { start, read };
  }
  if (!best || best.read < values.length * ITEM_ROWS_READ) return null;
  return { start: best.start, values };
}

/** A table read column by column. With its rules taken out, a table whose columns stand far apart is seen by tesseract
 * as separate blocks of text, one per column (or per run of cells), and the page's text then lists every name, then
 * every strength, every quantity, every unit cost and every total: no row is left to read ("Cefepime" ... "1g Vial"
 * ... "2,100" ... "62.48" ... "131,208.00", 64 blocks, PS 151988 page 12, Lung Center; user 2026-12-02 "We might miss
 * important and valuable offers"). Each line's place on the page is known, so the rows are put back:
 * 1. lines standing side by side (sharing SIDE_BY_SIDE of the shorter one's height, in different columns) are one
 *    row, read left to right;
 * 2. a row holds a cell of the table's last column (its Total); a line without one, just above or below such a row,
 *    is a cell of that row going on over lines ("Atorvastatin" / "40 mg Tablet 80,000 7.00 560,000.00" / "Calcium")
 *    and joins it, each column's lines top to bottom: "Atorvastatin Calcium 40 mg Tablet 80,000 7.00 560,000.00";
 * 3. the rows top to bottom, a blank line where the page leaves a gap.
 * Returns the page's text in rows, or null when the page was not read by columns (fewer than SPLIT_ROWS rows put
 * together from different blocks with a number cell among them): such a page keeps tesseract's own text, unchanged,
 * so a page read well and a page of two columns of plain text are never touched. */
const SIDE_BY_SIDE = 0.3;
const SPLIT_ROWS = 5;
const ROWS_BACK = 6; // how many rows up a line may still belong to (cells of several lines overlap their neighbours)
const CELL_REACH = 2.2; // a cell's further line is at most this many line heights from its row
const CELL_REACH_OUTSIDE = 1.4; // ... above the table's first row or below its last (a title or a form is not a cell)
export function rowsAcross(blocks) {
  const lines = [];
  (blocks || []).forEach((b, block) => {
    for (const p of b.paragraphs || []) {
      for (const l of p.lines || []) {
        const text = String(l.text || '').replace(/\s+/g, ' ').trim();
        if (text && l.bbox && l.bbox.y1 > l.bbox.y0) lines.push({ text, block, x0: l.bbox.x0, x1: l.bbox.x1, y0: l.bbox.y0, y1: l.bbox.y1 });
      }
    }
  });
  if (lines.length < SPLIT_ROWS * 2) return null;
  const middle = (l) => (l.y0 + l.y1) / 2;
  lines.sort((a, b) => middle(a) - middle(b) || a.x0 - b.x0);
  const sameColumn = (a, b) => Math.min(a.x1, b.x1) > Math.max(a.x0, b.x0);
  let rows = [];
  for (const line of lines) {
    let home = null;
    for (let k = rows.length - 1; k >= 0 && k >= rows.length - ROWS_BACK && !home; k--) {
      // (the row's first line gives its place: a row never grows down its cells' further lines)
      const first = rows[k].lines[0];
      const shared = Math.min(first.y1, line.y1) - Math.max(first.y0, line.y0);
      if (shared < SIDE_BY_SIDE * Math.min(first.y1 - first.y0, line.y1 - line.y0)) continue;
      // Two lines of one column are never one row
      if (rows[k].lines.some((o) => sameColumn(o, line))) continue;
      home = rows[k];
    }
    if (home) home.lines.push(line);
    else rows.push({ lines: [line] });
  }
  const split = rows.filter((r) => new Set(r.lines.map((l) => l.block)).size >= 2 && r.lines.some((l) => CELL_ALONE.test(l.text)));
  if (split.length < SPLIT_ROWS) return null;
  const sorted = (values) => [...values].sort((a, b) => a - b);
  const median = (values) => sorted(values)[values.length >> 1];
  const height = median(lines.map((l) => l.y1 - l.y0));
  // The table's last column: where the rows put together end (their rightmost cells start about there)
  const lastStart = median(split.map((r) => Math.max(...r.lines.map((l) => l.x0)))) - 3 * height;
  for (const row of rows) {
    row.at = middle(row.lines[0]);
    row.whole = row.lines.some((l) => l.x0 >= lastStart);
  }
  const whole = rows.filter((r) => r.whole);
  for (const row of rows) {
    if (row.whole) continue;
    const above = whole.findLast((r) => r.at <= row.at);
    const below = whole.find((r) => r.at > row.at);
    const up = above ? row.at - above.at : Infinity;
    const down = below ? below.at - row.at : Infinity;
    // The nearer row; when it stands as near to both, the one above (a cell's text goes on downwards)
    const to = up <= down + height * 0.25 ? above : below;
    const reach = (above && below ? CELL_REACH : CELL_REACH_OUTSIDE) * height;
    if (!to || Math.min(up, down) > reach) continue;
    // Not a row of its own that lost its Total: two number cells of one column are two rows
    const number = (l) => CELL_ALONE.test(l.text);
    if (row.lines.some((l) => number(l) && to.lines.some((o) => number(o) && sameColumn(o, l)))) continue;
    to.lines.push(...row.lines);
    row.lines = [];
  }
  rows = rows.filter((r) => r.lines.length);
  // A row's cells left to right, the lines of one cell top to bottom
  const acrossRow = (row) => {
    const cells = [];
    for (const line of [...row.lines].sort((a, b) => a.x0 - b.x0)) {
      const cell = cells.find((c) => c.some((o) => sameColumn(o, line)));
      if (cell) cell.push(line);
      else cells.push([line]);
    }
    return cells.map((c) => c.sort((a, b) => middle(a) - middle(b)).map((l) => l.text).join(' ')).join(' ');
  };
  const out = [];
  let bottom = null;
  for (const row of rows) {
    const top = Math.min(...row.lines.map((l) => l.y0));
    if (bottom != null && top - bottom > height * 1.2) out.push('');
    out.push(acrossRow(row));
    bottom = Math.max(bottom ?? 0, ...row.lines.map((l) => l.y1));
  }
  return out.join('\n');
}

/** A page fed into the scanner upside down reads as letters with no words ("ADVINEVHA NHY AO SIT TddNS ANIDIAHN" for
 * "MEDICINE SUPPLIES OF RHU PHARMACY", PS 163223: four pages, no row found; user 2026-11-26). A page tesseract is
 * unsure of (its confidence under UNSURE) is read again turned round, and the surer reading kept. Returns { pgm, data }:
 * the picture the right way up and its reading. */
const UNSURE = 75;
const SURER_BY = 8;
const turnedRound = (pgm) => {
  // (the PGM's header ends with its "255" line; the picture's bytes follow)
  const head = pgm.indexOf('\n255\n') + 5;
  return Buffer.concat([pgm.subarray(0, head), Buffer.from(pgm.subarray(head)).reverse()]);
};
async function readUpright(worker, pgm) {
  const { data } = await worker.recognize(pgm, {}, { blocks: true });
  if (!(data.confidence < UNSURE) || letterCount(data.text || '') < FEW_LETTERS) return { pgm, data };
  const turned = turnedRound(pgm);
  const again = (await worker.recognize(turned, {}, { blocks: true }).catch(() => null))?.data;
  return again && again.confidence >= data.confidence + SURER_BY ? { pgm: turned, data: again } : { pgm, data };
}

// Each page: its biggest scanned picture first; when there is none (or it gives almost no text), the whole
// page drawn as a picture.
export async function ocrPdfPages(pdf, pageNumbers, { until = Infinity, onPage } = {}) {
  const texts = {};
  let worker;
  try {
    for (const n of pageNumbers) {
      if (Date.now() >= until) break;
      // A page whose picture pdf.js can't decode counts as having none
      const image = await pageImage(pdf, n).catch(() => null);
      let text = '';
      if (image) {
        worker ||= await startWorker();
        const { pgm, data } = await readUpright(worker, toPgm(image));
        // (a table read column by column is put back into its rows: rowsAcross)
        text = rowsAcross(data.blocks) ?? (data.text || '');
        if (/quantity/i.test(text)) {
          const column = await quantityColumn(worker, pgm, data.blocks || []).catch(() => null);
          if (column) text += `\n${QUANTITY_COLUMN_MARK} ${column.start} ${column.values.join(' ')}`;
        }
      }
      if (letterCount(text) < FEW_LETTERS) {
        const drawn = await renderedPage(pdf, n).catch(() => null);
        if (drawn) {
          worker ||= await startWorker();
          const again = (await worker.recognize(drawn)).data.text || '';
          if (letterCount(again) > letterCount(text)) text = again;
        }
      }
      texts[n] = fixDosages(text);
      await onPage?.(n, texts[n]);
    }
  } finally {
    await worker?.terminate();
  }
  return { texts, done: Object.keys(texts).length };
}

/** A photo of a document posted as the tender's file (.jpg, .png: "DRUGS_2026.jpg", PS 166581; a Purchase Request
 * photographed, PS 159580; user 2026-11-26), read the way a scanned page is. Returns its readings, each as a page:
 * - the picture straightened, its table rules taken out, a small one enlarged (toPgm; decoded by sharp, installed
 *   with Next.js), with the page's Quantity column read on its own like a scan's, and
 * - the file as it is.
 * Each reads some rows the other garbles (159580's "1 200 box Finasteride 5mg tab ... 875.00 175,000.00" only the
 * first way, 166581's "21 1,000 piece Cetirizine 10 mg Tablet 33.60 33,600.00" only the second), so both are kept: a
 * row found in either is read, the same row read both ways counts once (psDocs.mjs keepBestReading). */
export async function ocrImage(bytes) {
  let worker;
  try {
    worker = await startWorker();
    let cleaned = '';
    try {
      const sharp = (await import('sharp')).default;
      // (rotate(): the way up the camera recorded)
      const { data, info } = await sharp(Buffer.from(bytes)).rotate().removeAlpha().raw().toBuffer({ resolveWithObject: true });
      const { pgm, data: readData } = await readUpright(worker, toPgm({ data, width: info.width, height: info.height }));
      const read = { data: readData };
      cleaned = rowsAcross(read.data.blocks) ?? (read.data.text || '');
      if (/quantity/i.test(cleaned)) {
        const column = await quantityColumn(worker, pgm, read.data.blocks || []).catch(() => null);
        if (column) cleaned += `\n${QUANTITY_COLUMN_MARK} ${column.start} ${column.values.join(' ')}`;
      }
    } catch {
      // not decoded: only the file as it is
    }
    const plain = (await worker.recognize(Buffer.from(bytes)).catch(() => null))?.data?.text || '';
    return [...new Set([cleaned, plain].map(fixDosages).filter((text) => letterCount(text) >= FEW_LETTERS))];
  } finally {
    await worker?.terminate();
  }
}
