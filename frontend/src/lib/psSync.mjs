import path from 'node:path';
import { serverDb } from './db/index.mjs';
import { loadMatcher } from './products.mjs';
import { parse } from 'node-html-parser';
import { logActivity } from './activityLog.mjs';
import { analyzePending, rememberDownload, withBothAmounts } from './psDocs.mjs';
import { deadlineMs } from './readAgain.mjs';
import { removeScreenedLots } from './screenedLots.mjs';
import { allRows } from './allRows.mjs';
import { notifyPendingAwards } from './awardNotify.mjs';
import { triggerOcr } from './ocrTrigger.mjs';

// PS-PhilGEPS (philgeps.gov.ph) Sync without a browser, so it runs on the deployed dashboard's server.
// PhilGEPS's lists, notices and document lists are plain HTML; they are fetched with the log-in session
// a person made with `node ps-philgeps-session.js --connect` (table ps_philgeps_session). Same result as
// ps-philgeps-sync.js: Bid Match, My Opportunities and Award Notices lists, each Bid Match notice's
// products (table products) and documents. New documents go to the Storage bucket ps-documents, the
// result to ps_philgeps_snapshot, progress to ps_sync_status (read by every dashboard).
// Reads only: never opens Accept / Refuse / Feedback or anything that changes data on PhilGEPS (accepting or
// refusing an award is psAward.mjs, started only by a person).
// Plain .mjs (no Next imports) so it can also be run directly with node for testing.

const HOST = 'https://philgeps.gov.ph';
export const LISTS = [
  { key: 'bidMatch', label: 'Bid Match', url: `${HOST}/EventManagements/myBidMatch` },
  { key: 'opportunities', label: 'My Opportunities', url: `${HOST}/EventManagements/myOpportunities` },
  { key: 'awards', label: 'Award Notices', url: `${HOST}/EventManagements/myAwardNotices` },
];
const MAX_PAGES = 30;
// Notices read at the same time (each needs 3 requests: page, Schedule of activity, Document Preview). At 6
// PhilGEPS answered about half of them with near-empty pages (2026-10-24).
const NOTICES_AT_ONCE = 3;
// From the Sync's start, no new notice is started after this (the host stops the request at 300 s and the
// result must be saved); notices not reached keep what the last Sync read, and the next Sync reads them
const NOTICES_UNTIL_MS = 210 * 1000;
const BUCKET = 'ps-documents';
export const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36';
// A Sync "running" for longer than this was cut off (server time limit) and may be started again
export const STALE_RUN_MS = 6 * 60 * 1000;

export class PsSyncError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function admin() {
  const db = serverDb();
  if (!db) {
    throw new PsSyncError('NOT_CONFIGURED', 'The database settings (SUPABASE_URL + SUPABASE_KEY, or DATABASE_URL) are not set on this server.');
  }
  return db;
}

// ---------- session (cookies) ----------

// The session's cookies as name → value; PhilGEPS's Set-Cookie headers update them as pages are read
export class Session {
  constructor(cookies) {
    this.load(cookies);
  }
  load(cookies) {
    this.jar = new Map(cookies.map((c) => [c.name, c]));
  }
  // To tell whether the saved copy was changed by someone else
  fingerprint() {
    return this.header();
  }
  header() {
    return [...this.jar.values()].map((c) => `${c.name}=${c.value}`).join('; ');
  }
  update(res) {
    for (const line of res.headers.getSetCookie?.() || []) {
      const [pair, ...attrs] = line.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const old = this.jar.get(name) || { domain: 'philgeps.gov.ph', path: '/' };
      const deleted = attrs.some((a) => /max-age=0|expires=thu, 01 jan 1970/i.test(a.trim()));
      if (deleted) this.jar.delete(name);
      else this.jar.set(name, { ...old, name, value });
    }
  }
  cookies() {
    return [...this.jar.values()];
  }
}

// The website itself did not answer (user 2026-11-12: say so plainly, not "operation aborted due to timeout").
// ScrapeProgress shows "<portal> website is down" for messages that start this way.
function siteDownMessage(site, e) {
  const why = /timeout|aborted/i.test(e.message) ? 'it did not answer in 30 seconds, 3 tries' : `it could not be reached, 3 tries: ${e.message}`;
  return `The ${site} website is down right now (${why}). This is on ${site}'s side, not ours, and your log-in is kept. Press Sync again in 5–10 minutes.`;
}

async function get(session, url, { ajax = false } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          cookie: session.header(),
          'user-agent': USER_AGENT,
          // The Documents pop-up loads its list with jQuery; without this header PhilGEPS says "session expired"
          ...(ajax && { 'x-requested-with': 'XMLHttpRequest' }),
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(30000),
      });
      session.update(res);
      // An error page on the last try too is not a page to read: on 2026-11-12 the 500 pages were read as empty
      // lists and saved over the team's tenders (Bid Match emptied while the site was down). A list that fails so
      // stops the Sync (nothing saved); one notice that fails so keeps its last reading (keepPrevious).
      if (res.status >= 500) throw new PsSyncError('HTTP_ERROR', siteDownMessage('PS-PhilGEPS', new Error(`it answered with an error page, HTTP ${res.status}`)));
      return res;
    } catch (e) {
      if (attempt >= 3) throw e.code === 'HTTP_ERROR' ? e : new PsSyncError('SITE_DOWN', siteDownMessage('PS-PhilGEPS', e));
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

// One bid document's bytes, with the session (lib/sourceFetch.mjs: files fetched again from PS-PhilGEPS).
// The log-in page in place of the file means the session ended: NOT_CONNECTED, nothing to save.
export async function fetchFile(session, url) {
  const res = await get(session, url);
  // (5xx: get() already threw HTTP_ERROR, the site is down; this is one file the site doesn't give)
  if (!res.ok) throw new PsSyncError('FILE_MISSING', `PS-PhilGEPS answered HTTP ${res.status} for this file`);
  const body = Buffer.from(await res.arrayBuffer());
  if (/text\/html/i.test(res.headers.get('content-type') || '') && isLoginPage(res, body.toString('utf8', 0, 200_000))) {
    throw new PsSyncError('NOT_CONNECTED', 'PS-PhilGEPS answered with its log-in page instead of the file (session ended).');
  }
  return body;
}

// A members-only page that comes back as the log-in form means PhilGEPS ended the session
export function isLoginPage(res, html) {
  return /\/(Indexes|users)\/login/i.test(res.url) || /form[^>]+action="[^"]*users\/login/i.test(html) || /session has been expired/i.test(html);
}

export async function getPage(session, url, options) {
  const res = await get(session, url, options);
  const html = await res.text();
  if (isLoginPage(res, html)) throw new PsSyncError('NOT_CONNECTED', 'The PS-PhilGEPS session has ended. A person must connect again (captcha).');
  return html;
}

// ---------- reading pages ----------

const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
// "29-Oct-2026 10:30 AM" (Philippine time, as PS-PhilGEPS shows it) -> ISO instant; null when not a date
const MONTH_NO = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
export function psInstant(text) {
  const m = /(\d{1,2})-([A-Za-z]{3})-(\d{4})(?:\s+(\d{1,2}):(\d{2})\s*([AP]M))?/i.exec(String(text || ''));
  if (!m || !(m[2].toLowerCase() in MONTH_NO)) return null;
  const hour = m[4] ? (Number(m[4]) % 12) + (/p/i.test(m[6]) ? 12 : 0) : 0;
  return new Date(Date.UTC(Number(m[3]), MONTH_NO[m[2].toLowerCase()], Number(m[1]), hour - 8, Number(m[5] || 0))).toISOString();
}

const absolute = (href) => {
  try {
    return new URL(href, HOST).href;
  } catch {
    return null;
  }
};

// The page's main data table (the one with the most rows): header texts and, per row, cell texts + links
function readTable(root) {
  const table = root.querySelectorAll('table').sort((a, b) => b.querySelectorAll('tr').length - a.querySelectorAll('tr').length)[0];
  if (!table) return { headers: [], rows: [] };
  const headRow = table.querySelector('thead tr') || table.querySelector('tr');
  const headers = headRow.querySelectorAll('th, td').map((c) => clean(c.text));
  // Rows in a tbody, or straight in the table (Open Opportunities has no tbody)
  const bodyRows = table.querySelectorAll('tbody tr');
  const rows = (bodyRows.length ? bodyRows : table.querySelectorAll('tr'))
    .filter((tr) => tr !== headRow)
    .map((tr) => ({
      cells: tr.querySelectorAll('td').map((td) => clean(td.text)),
      links: tr
        .querySelectorAll('a[href]')
        .map((a) => ({ text: clean(a.text), href: absolute(a.getAttribute('href')) }))
        .filter((l) => l.href?.startsWith('http')),
    }))
    .filter((r) => r.cells.length > 1);
  return { headers, rows };
}

// CakePHP paginator "next" link, or null
function nextPageUrl(root, current) {
  const a =
    root.querySelector('a[rel="next"]') ||
    root.querySelector('.pagination .next a') ||
    root.querySelector('li.next a') ||
    root.querySelectorAll('.pagination a, .paging a').find((x) => /^(next|›|»|>)/i.test(clean(x.text)));
  const href = a && absolute(a.getAttribute('href'));
  return href && !href.startsWith('javascript') && href !== current ? href : null;
}

export async function readList(session, list, onPage = () => {}) {
  const result = { label: list.label, headers: [], rows: [], pages: 0 };
  const seen = new Set();
  let url = list.url;
  while (url && !seen.has(url) && result.pages < MAX_PAGES) {
    seen.add(url);
    const root = parse(await getPage(session, url));
    result.pages++;
    const { headers, rows } = readTable(root);
    // A list page always has its table header, even with no rows: without one the site sent something else
    // (error or maintenance page), so the Sync stops and the saved lists stay as they are
    if (result.pages === 1 && !headers.length) throw new PsSyncError('SITE_DOWN', `The PS-PhilGEPS website is down right now (${list.label} came back without its list). This is on PS-PhilGEPS's side, not ours, and your log-in is kept. The saved tenders stay on the dashboard. Press Sync again in 5–10 minutes.`);
    if (!result.headers.length) result.headers = headers;
    result.rows.push(...rows);
    // (awaited: the Sync's progress stops here when it was cancelled)
    await onPage(result.pages);
    url = nextPageUrl(root, url);
  }
  return result;
}

// ---------- Open Opportunities (every open notice, not only our Bid Match) ----------

// Bid Match lists only the notices PhilGEPS pairs with our account's criteria: on 2026-10-26 it had 62 of the
// 134 open medicine notices (Cagayan Valley Medical Center's lots, DOH Region X, ... were missing). The Bulletin
// Board's Open Opportunities lists every open notice: searched by title words here (read-only searches), the
// medicine notices not in Bid Match are added to it, so they are read and matched like the others.
const OPEN_OPPORTUNITIES_URL = `${HOST}/Indexes/index`;
const MEDICINE_TITLE_WORDS = ['medicine', 'drug', 'pharma', 'oncology', 'cancer', 'antibiotic', 'injectable', 'vaccine', 'insulin'];
// Not medicines although the title has one of the words ("Drug Testing Supplies", "Anti-Drug Abuse Office" meals,
// "College of Medicine Building", "HPV DNA Kit"...)
const NOT_MEDICINE = /\b(?:testing|test kits?|kits?|ict|equipment|machines?|subscription|vehicle|building|construction|completion|repair|renovation|furniture|meals|catering|training|seminar|janitorial|security services|command center|reporting system|advocates|abuse office)\b/i;

// The search answers with the newest 100 notices only, no next page: on 2026-10-28 "medicine" gave those published
// 20-28 Oct, so 101007 (published 15 Oct, open until 4 Nov) dropped out of Bid Match. Each word is therefore searched
// by publish date, and a range that comes back full is split in two until every part has room (searchByPublishDate).
const SEARCH_LIMIT = 100;
// How far back an open notice may have been published
const OPEN_SINCE_DAYS = 120;
const DAY_MS = 24 * 60 * 60 * 1000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// The form's dates: "15-Oct-2026" (days counted in Philippine time)
const psDate = (day) => {
  const d = new Date(day * DAY_MS);
  return `${String(d.getUTCDate()).padStart(2, '0')}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()}`;
};

// fields: other search fields of the form (searchPublishDateFrom / searchPublishDateTo, searchRefNo...)
export async function searchOpenOpportunities(session, word, fields = {}) {
  const page = parse(await getPage(session, OPEN_OPPORTUNITIES_URL));
  const form = page.querySelectorAll('form').find((f) => f.querySelector('[name=searchNoticeTitle]'));
  if (!form) throw new PsSyncError('LAYOUT', 'PS-PhilGEPS Open Opportunities has no search form (layout changed).');
  const body = new URLSearchParams();
  for (const field of form.querySelectorAll('input, select')) if (field.getAttribute('name')) body.set(field.getAttribute('name'), field.getAttribute('value') || '');
  body.set('searchNoticeTitle', word);
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(OPEN_OPPORTUNITIES_URL, {
        method: 'POST',
        body,
        redirect: 'manual',
        headers: { cookie: session.header(), 'user-agent': USER_AGENT, 'content-type': 'application/x-www-form-urlencoded', referer: OPEN_OPPORTUNITIES_URL, origin: HOST },
        signal: AbortSignal.timeout(30000),
      });
      session.update(res);
      const html = res.status >= 300 && res.status < 400 ? await getPage(session, absolute(res.headers.get('location'))) : await res.text();
      return readTable(parse(html));
    } catch (e) {
      if (e.code === 'NOT_CONNECTED' || attempt >= 3) throw e;
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

/** Every notice whose title has the word, published between the two days (day numbers, both included): one search
 * per range, a full one split in two. Returns [{ headers, rows }]. */
export async function searchByPublishDate(session, word, fromDay, toDay) {
  const result = await searchOpenOpportunities(session, word, { searchPublishDateFrom: psDate(fromDay), searchPublishDateTo: psDate(toDay) });
  // A single day with 100 or more notices keeps what the site gives
  if (result.rows.length < SEARCH_LIMIT || fromDay >= toDay) return [result];
  const mid = Math.floor((fromDay + toDay) / 2);
  return [...(await searchByPublishDate(session, word, fromDay, mid)), ...(await searchByPublishDate(session, word, mid + 1, toDay))];
}

// The whole 120 days were searched on every Sync (9 words, each range split while it comes back full). Once every new
// tender was posted on PS-PhilGEPS (PhilGEPS 1.5 closed, 2026-11) that took the Sync's whole time: on 2026-11-26 the
// Syncs read 0 to 50 of 672 notice pages each, so new files, bid bulletins and the notices' own fields came days late
// (user: "Let us just focus first on the fetching"). Now the notices found are kept from Sync to Sync until they close,
// and each Sync searches:
// - every word for the notices published in the last RECENT_DAYS (the new ones), then
// - as many slices of the older days as its time allows (a word x SWEEP_SLICE_DAYS days), in turn: a kept notice the
//   site no longer lists in its slice (cancelled, closed early) is dropped then.
// No search starts after `until`, so the notice pages keep most of the Sync's time.
const RECENT_DAYS = 3;
const SWEEP_SLICE_DAYS = 30;
// From the Sync's start, no new Open Opportunities search is started after this
const SEARCH_UNTIL_MS = 90 * 1000;
// [{ word, from, to }]: days back from today
const SWEEP_SLICES = MEDICINE_TITLE_WORDS.flatMap((word) => Array.from({ length: Math.ceil(OPEN_SINCE_DAYS / SWEEP_SLICE_DAYS) }, (_, k) => ({ word, from: (k + 1) * SWEEP_SLICE_DAYS, to: k * SWEEP_SLICE_DAYS })));
const manilaDay = (ms) => Math.floor((ms + 8 * 60 * 60 * 1000) / DAY_MS);

/** Open medicine notices from Open Opportunities, as rows in Bid Match's columns (headers), for refs not in it.
 * carried: the rows the last Sync had from here; sweep: where the older days' turn stands ({ next }); until: no
 * search starts after this time (ms). Returns { rows, sweep, swept, error }: on a failed search the rows kept and
 * found so far (never fewer than what is still open), with the error. search, now and clock: for the checks. */
export async function openMedicineNotices(session, headers, known, { carried = [], sweep = {}, until = Infinity, search = searchByPublishDate, now = Date.now(), clock = Date.now } = {}) {
  const today = manilaDay(now);
  const column = (name) => headers.findIndex((h) => h.toLowerCase() === name);
  const cellOf = (row, name) => row.cells?.[column(name)] || '';
  const byRef = new Map();
  // Kept from the last Sync while still open and not in Bid Match itself (the word that finds it: its title's)
  for (const row of carried) {
    const ref = refOf(row);
    const closes = deadlineMs(cellOf(row, 'closing date'));
    if (!ref || known.has(ref) || (closes != null && closes < now)) continue;
    byRef.set(ref, { ...row, word: row.word || MEDICINE_TITLE_WORDS.find((w) => cellOf(row, 'notice title').toLowerCase().includes(w)) || null });
  }
  // The rows of a search's answers, added; returns the refs the site listed (null when it listed none at all)
  const add = (word, results) => {
    const listed = new Set();
    for (const { headers: found, rows } of results) {
      const at = (name) => found.findIndex((h) => h.toLowerCase().startsWith(name));
      for (const row of rows) {
        const ref = row.cells[at('bid notice reference')] || row.cells[0];
        const title = row.cells[at('notice title')] || '';
        if (!/^\d+$/.test(ref)) continue;
        listed.add(ref);
        if (known.has(ref) || NOT_MEDICINE.test(title)) continue;
        const value = { 'notice reference number': ref, 'notice title': title, 'mode of procurement': row.cells[at('mode of procurement')], classification: row.cells[at('classification')], 'publish date': row.cells[at('publish date')], 'closing date': row.cells[at('closing date')], 'agency name': row.cells[at('agency name')], status: 'Active' };
        byRef.set(ref, {
          cells: headers.map((h) => value[h.toLowerCase()] ?? ''),
          links: [{ text: ref, href: `${HOST}/tenders/viewBidNotice/${ref}` }],
          from: 'open-opportunities',
          word: byRef.get(ref)?.word || word,
        });
      }
    }
    return listed.size ? listed : null;
  };
  let next = (Number(sweep.next) || 0) % SWEEP_SLICES.length;
  let swept = 0;
  let error = null;
  try {
    for (const word of MEDICINE_TITLE_WORDS) {
      if (clock() >= until) break;
      add(word, await search(session, word, today - RECENT_DAYS, today));
    }
    while (clock() < until && swept < SWEEP_SLICES.length) {
      const slice = SWEEP_SLICES[next];
      const [from, to] = [today - slice.from, today - slice.to];
      const listed = add(slice.word, await search(session, slice.word, from, to));
      // Kept rows of this word published in these days that the site no longer lists. An answer with no rows at all
      // drops nothing: it may be the site failing, and a kept notice goes at its closing date anyway
      if (listed) {
        for (const [ref, row] of byRef) {
          if (row.word !== slice.word || listed.has(ref)) continue;
          const published = deadlineMs(cellOf(row, 'publish date'));
          const day = published == null ? null : manilaDay(published);
          if (day != null && day >= from && day <= to) byRef.delete(ref);
        }
      }
      next = (next + 1) % SWEEP_SLICES.length;
      swept++;
    }
  } catch (e) {
    if (e.code === 'NOT_CONNECTED' || e.code === 'CANCELLED') throw e;
    error = e.message;
  }
  return { rows: [...byRef.values()], sweep: { next, at: new Date(now).toISOString() }, swept, error };
}

// Notice reference number of a list row: its link to the notice page, else a numeric first cell
export function refOf(row) {
  const link = row.links.find((l) => /viewBidNotice\/(\d+)/.test(l.href));
  if (link) return link.href.match(/viewBidNotice\/(\d+)/)[1];
  return /^\d+$/.test(row.cells[0]) ? row.cells[0] : null;
}

// ---------- our products ----------

// The matcher for our product list (table products, lib/products.mjs: the PRODUCT LIST plus Add Molecule)

// ---------- documents ----------

const TYPES = { '.pdf': 'application/pdf', '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.xls': 'application/vnd.ms-excel', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.zip': 'application/zip', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };
// Same Storage key rule as tools/ps-publish.js
const storageName = (name) => name.replace(/[^A-Za-z0-9._()-]/g, '_');

// Key dates from a notice page. The right-hand column has labelled fields ("Prebid Conference: Date: ...
// Venue: ...", "Closing Date: ...", "Date Last updated: ..."); the bid opening is usually only in the
// description ("BID OPENING : November 17, 2026", "Bid opening shall be on ..."), so it's taken from there.
// The page writes its line breaks as "</br>", which the HTML parser doesn't treat as breaks, so all the
// labels can come out on one line: values are read from the text right after each label, up to the next one.
const DATE = String.raw`(?:[A-Z][a-z]+\.? \d{1,2},? \d{4}|\d{1,2}[- ][A-Za-z]{3,9}[- ]\d{4})(?:[ ,(]+(?:at )?\d{1,2}:\d{2} ?(?:[AaPp]\.?[Mm]\.?)?)?`;
// PhilGEPS's own field format: "17-Nov-2026 09:30 AM"
const FIELD_DATE = String.raw`\d{1,2}-[A-Za-z]{3}-\d{4}(?: \d{1,2}:\d{2} ?[AaPp][Mm])?`;
const NEXT_LABEL = String.raw`(?=\s+(?:Closing Date|Date Last updated|Documents|Bid Form Fee|Bid Supplements|Published Date|Prebid Conference):|$)`;
function readSchedule(root) {
  const text = root.structuredText.split('\n').map(clean).filter(Boolean).join(' ');
  const field = (re) => text.match(new RegExp(re, 'i'))?.[1]?.trim() || null;
  const inText = (words) => text.match(new RegExp(`${words}[^.]{0,60}?(${DATE})`, 'i'))?.[1] || null;
  return {
    prebid: field(String.raw`Prebid Conference:\s*Date:\s*(${FIELD_DATE})`) || inText('pre-?bid conference'),
    prebidVenue: field(String.raw`Prebid Conference:\s*Date:\s*${FIELD_DATE}\s*Venue:\s*(.{1,200}?)${NEXT_LABEL}`),
    // "Opening of Bid Envelopes – ..." as PhilGEPS's Taguig notices write it (lib/schedule.mjs)
    bidOpening: inText('(?:bid opening|opening of bids|opening of (?:the )?bid (?:envelopes|proposals))'),
    closing: field(String.raw`Closing Date:\s*(${FIELD_DATE})`),
    lastUpdated: field(String.raw`Date Last updated:\s*(${FIELD_DATE})`),
  };
}

/** The notice's "Lot Type" field (left column: "Lot Type:" / "Single Lot"), as written; null when the page has none.
 * "Single Lot" = the whole contract goes to one bidder: not an opportunity (packageTender.js noticeOneLot; user
 * 2026-11-26, PS 166581 "Lot Type: Single Lot" with its items in the description) */
export function readLotType(text) {
  const lines = String(text || '').split('\n').map(clean).filter(Boolean);
  for (const [k, line] of lines.entries()) {
    const m = /\bLot Type:\s*(.*)$/i.exec(line);
    if (!m) continue;
    const value = (m[1] || lines[k + 1] || '').replace(/\s+(?:Approved Budget|Procurement Mode|Classification)\b.*$/i, '').trim();
    return value && !/:$/.test(value) ? value : null;
  }
  return null;
}

// The agency's address, centered under its name at the top of the notice: the lines between the name and the
// notice type ("Invitation to Bid", "Request for Quotation"), e.g. "DOH Adela Serra Ty Memorial Medical Center,
// Tandag, Surigao Del Sur, Caraga". null when the page doesn't give one.
const NOTICE_TYPE_LINE = /^(?:invitation|request|notice|expression|call|negotiated|small value|shopping)\b/i;
export function readAgencyAddress(root) {
  const lines = root.querySelectorAll('center.verdhana_twelvepx').map((c) => clean(c.text));
  const end = lines.findIndex((line, i) => i > 0 && NOTICE_TYPE_LINE.test(line));
  // A line may end in its own comma ("Carig,"): drop it so the parts don't read "Carig,, Tuguegarao City"
  return lines.slice(1, end < 0 ? 3 : end).map((line) => line.replace(/[\s,]+$/, '')).filter(Boolean).join(', ') || null;
}

// The notice's "View all activity" pop-up: PhilGEPS's own Schedule of activity, on every notice (pre-bid meeting
// date or "Not Required", venue, clarification deadline, submission deadline, bid opening). Label -> value.
async function readActivity(session, ref) {
  const root = parse(await getPage(session, `${HOST}/Tenders/tender_shedule/${ref}`, { ajax: true }));
  const rows = {};
  for (const row of root.querySelectorAll('.table-row')) {
    const [label, value] = row.querySelectorAll('.table-col-label, .table-col-value').map((c) => clean(c.text));
    if (label && value) rows[label.replace(/\s*:$/, '')] = value;
  }
  return rows;
}

// The schedule fields shown on the dashboard, from the Schedule of activity (preferred) and the notice page
function scheduleFrom(activity, page) {
  const pick = (re) => Object.entries(activity).find(([label]) => re.test(label))?.[1] || null;
  const prebidMeeting = pick(/^Pre-Bid Meeting$/i);
  return {
    ...page,
    prebid: /not required/i.test(prebidMeeting || '') ? 'Not required' : pick(/^Pre-Bid Meeting Start/i) || page.prebid,
    prebidVenue: pick(/^Pre-Bid Venue/i) || page.prebidVenue,
    clarification: pick(/clarification/i),
    deadline: pick(/Submission Deadline/i),
    bidOpening: pick(/^Bid Opening Start/i) || page.bidOpening,
    closing: page.closing || pick(/Submission Deadline/i),
    published: pick(/Published Date/i),
    activity,
  };
}

// A notice page PhilGEPS answered in full: it names its reference number and has its closing date or its
// Document Preview. A busy PhilGEPS sometimes sends the page frame without the notice.
const noticeIsComplete = (root, ref) => root.structuredText.includes(ref) && (/closing date/i.test(root.structuredText) || Boolean(root.querySelector('a[href_path*="tender_doc_view"]')));

// notKept: the files of this notice deleted after reading as not ours, by name (psDocs.mjs analyzePending): listed,
// not downloaded again
// The notice page's own "Line Item Details" table (Item No. | UNSPSC | Lot Name | Lot Description | Quantity | Unit of
// Measure | ABC(Estimated Budget)): its rows naming our products, the same fields as PhilGEPS's matched_items (lib/
// philgepsUpdate.mjs). Shown in the Molecule tracker and the Excel only for the products the documents give no line
// for (user 2026-11-21, PS 153359: 25 molecules matched on the notice page, but the only file was the bidding
// documents' template with no item list, so the tracker was empty). ABC/Unit is worked out: ABC ÷ Quantity.
const cellText = (td) => td.text.replace(/\s+/g, ' ').trim();
const amountOf = (text) => {
  const n = Number(String(text || '').replace(/[^\d.]/g, ''));
  return text && /\d/.test(text) && Number.isFinite(n) ? n : null;
};
export function readLineItems(root, matchMolecules) {
  const out = [];
  // (a table inside another is met twice: each row once)
  const seen = new Set();
  for (const table of root.querySelectorAll('table')) {
    // The header: the table's own header cells, or a row naming a Description and a Quantity column. A hospital's own
    // tables pasted in the notice's Description have plain cells for their header, and one per category ("Sr.No. | Item
    // Code | Lot Name | Lot Description | Quantity | Unit of Measure | Estimated Budget", PS 161025; user 2026-11-26:
    // the notice showed every line with its budget, the dashboard none)
    let columns = null;
    const columnsOf = (headers) => {
      const col = (re) => headers.findIndex((h) => re.test(h));
      const found = { width: headers.length, desc: col(/description/i), qty: col(/quantity|^qty\.?$/i), no: col(/item\s*no|sr\.?\s*no|^no\.?$/i), unit: col(/unit\s+of\s+measure|^uom$|^unit$/i), abc: col(/abc|budget/i) };
      return found.desc >= 0 && found.qty >= 0 ? found : null;
    };
    columns = columnsOf(table.querySelectorAll('th').map(cellText));
    for (const tr of table.querySelectorAll('tr')) {
      const cells = tr.querySelectorAll('td, th').map(cellText);
      // A header row (no figures in it) sets the columns for the rows below
      const header = cells.length >= 3 && !cells.some((c) => /\d[\d,]*\.\d{2}/.test(c)) && columnsOf(cells);
      if (header) {
        columns = header;
        continue;
      }
      if (!columns || cells.length < columns.width || !cells[columns.desc]) continue;
      const line = cells[columns.desc];
      const unitText = columns.unit >= 0 ? cells[columns.unit] : '';
      // The unit column counts for the form, as in a document's row (products.mjs)
      const products = matchMolecules.line(`${line} ${unitText}`.trim(), []);
      if (!products.length) continue;
      const quantity = amountOf(cells[columns.qty]);
      const total = columns.abc >= 0 ? amountOf(cells[columns.abc]) : null;
      const key = `${line}|${quantity}|${total}`;
      if (seen.has(key)) continue;
      seen.add(key);
      // ABC/Unit = ABC / Qty, except an amount that would make an injectable cost under ₱10 a unit: that is its unit
      // price (psDocs.mjs withBothAmounts)
      const row = withBothAmounts({ line, products, item_no: columns.no >= 0 ? cells[columns.no] : null, quantity, unit: unitText || null, total });
      out.push({ ...row, unit_price: row.unit_price ?? null, computed: row.computed || 'unit_price' });
    }
  }
  return out;
}

// (exported for lib/readNow.mjs: a tender named by hand gets its files downloaded again the same way)
export async function readNotice(session, supabase, ref, matchMolecules, notKept = new Map()) {
  let root;
  for (let attempt = 1; ; attempt++) {
    root = parse(await getPage(session, `${HOST}/tenders/viewBidNotice/${ref}`));
    if (noticeIsComplete(root, ref)) break;
    if (attempt >= 3) throw new PsSyncError('INCOMPLETE', 'PhilGEPS sent an incomplete notice page (asked 3 times).');
    await new Promise((r) => setTimeout(r, 3000 * attempt));
  }
  // Line by line: our molecule in one of our dosages (products.mjs)
  const matched = matchMolecules(root.structuredText);
  const activity = await readActivity(session, ref).catch((e) => {
    if (e.code === 'NOT_CONNECTED') throw e;
    return {};
  });
  const schedule = scheduleFrom(activity, readSchedule(root));
  const errors = [];

  // Documents "Preview" pop-up: its list is loaded from href_path. An empty answer is asked again once (PhilGEPS
  // sometimes answers empty while busy); still empty is noted, and the next Sync asks again.
  const links = new Set(root.querySelectorAll('a[href*="/portal_documents/"]').map((a) => absolute(a.getAttribute('href'))));
  for (const preview of root.querySelectorAll('a[href_path*="tender_doc_view"]')) {
    let found = [];
    for (let attempt = 1; attempt <= 2 && !found.length; attempt++) {
      if (attempt > 1) await new Promise((r) => setTimeout(r, 2000));
      const list = parse(await getPage(session, absolute(preview.getAttribute('href_path')), { ajax: true }));
      found = list.querySelectorAll('a[href*="/portal_documents/"]').map((a) => absolute(a.getAttribute('href')));
    }
    if (!found.length) errors.push('The Document Preview showed no files (asked twice); the next Sync asks again.');
    for (const url of found) links.add(url);
  }
  // Bid bulletins / supplements ("Bid Supplements: 2" -> tender_corr_details): their files are read with the rest;
  // a bulletin often replaces the Price Schedule (user, 2026-11-05: Davao Regional Medical Center's Bid Bulletin No. 1)
  // Each bulletin file's row ends with its "Supplement Publish Date" (29-Oct-2026 10:30 AM), shown on its card
  // (published_at, user 2026-11-11)
  const bulletinDates = new Map();
  for (const supplements of root.querySelectorAll('a[href*="tender_corr_details"]')) {
    if (!/[1-9]/.test(supplements.text)) continue;
    try {
      const list = parse(await getPage(session, absolute(supplements.getAttribute('href')), { ajax: true }));
      for (const a of list.querySelectorAll('a[href*="/portal_documents/"]')) {
        const url = absolute(a.getAttribute('href'));
        links.add(url);
        const cells = a.closest('tr')?.querySelectorAll('td') || [];
        const published = psInstant(cells[cells.length - 1]?.text);
        if (published) bulletinDates.set(url, published);
      }
    } catch (e) {
      errors.push(`Bid supplements not read (${e.message}); the next Sync asks again.`);
    }
  }

  const { data: stored } = await supabase.storage.from(BUCKET).list(ref, { limit: 1000 });
  const have = new Map((stored || []).map((f) => [f.name, f.metadata?.size]));
  const documents = [];
  // One entry per file: the same bulletin is linked from the Document Preview and the Bid Supplements list, at two
  // addresses (PS 112434's "Supplemental_Bid_Bulletin_No._2026_003.pdf" was listed and read twice)
  const named = new Set();
  const dated = (url) => (bulletinDates.has(url) ? { published_at: bulletinDates.get(url) } : {});
  for (const url of links) {
    const name = decodeURIComponent(new URL(url).pathname.split('/').pop()).replace(/[<>:"/\\|?*]/g, '_');
    const key = storageName(name);
    if (named.has(key)) continue;
    named.add(key);
    if (have.has(key)) {
      documents.push({ name, size: have.get(key), url, path: `${ref}/${key}`, ...dated(url) });
      continue;
    }
    if (notKept.has(name)) {
      documents.push({ ...notKept.get(name), url, removed: 'not ours', ...dated(url) });
      continue;
    }
    try {
      const res = await get(session, url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = Buffer.from(await res.arrayBuffer());
      const { error } = await supabase.storage.from(BUCKET).upload(`${ref}/${key}`, body, {
        contentType: TYPES[path.extname(name).toLowerCase()] || 'application/octet-stream',
        upsert: false,
      });
      if (error && !/exists/i.test(error.message)) throw new Error(error.message);
      // Read from memory by this Sync's reading, not downloaded back out of Storage (psDocs.mjs rememberDownload)
      rememberDownload(BUCKET, `${ref}/${key}`, body);
      documents.push({ name, size: body.length, url, path: `${ref}/${key}`, ...dated(url) });
    } catch (e) {
      errors.push(`${name}: ${e.message}`);
    }
  }
  return { matched, matched_items: readLineItems(root, matchMolecules), lot_type: readLotType(root.structuredText), schedule, address: readAgencyAddress(root), documents, errors };
}

async function inBatches(items, size, fn) {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(fn));
}

// ---------- status ----------

async function setStatus(supabase, fields) {
  const { error } = await supabase.from('ps_sync_status').update(fields).eq('id', 'latest');
  if (error) throw new PsSyncError('DB', `Saving the Sync status: ${error.message}`);
}

// Marks the Sync as started, unless one is already running. Returns false when one is running.
export async function claimSync(by) {
  const supabase = admin();
  const { data } = await supabase.from('ps_sync_status').select('status, started_at, connected_at').eq('id', 'latest').single();
  if (data?.status === 'running' && Date.now() - new Date(data.started_at).getTime() < STALE_RUN_MS) return { started: false };
  if (!data?.connected_at) return { started: false, notConnected: true };
  await setStatus(supabase, { status: 'running', percent: 0, stage: 'Starting', error: null, started_by: by, started_at: new Date().toISOString(), finished_at: null });
  return { started: true };
}

// ---------- cancel (the progress ring's Cancel button) ----------

// Saved as its own row (philgeps_sync_relay 'ps-cancel', like the PhilGEPS Sync's cancel), so the Sync's
// progress updates never overwrite it; it applies to the Sync running when it was asked for. The Sync stops
// before its next list page or notice and saves nothing (the last Sync's lists stay). PS-PhilGEPS stays connected:
// its session is kept (a new connection needs the captcha).
const CANCEL_ROW = 'ps-cancel';
const CANCEL_CHECK_MS = 3 * 1000;

export async function requestCancel(by) {
  const supabase = admin();
  const { data } = await supabase.from('ps_sync_status').select('status').eq('id', 'latest').maybeSingle();
  if (data?.status !== 'running') return { cancelling: false };
  const { error } = await supabase.from('philgeps_sync_relay').upsert({ id: CANCEL_ROW, requested_at: new Date().toISOString(), requested_by: by || null });
  if (error) throw new PsSyncError('DB', `Saving the cancel: ${error.message}`);
  await setStatus(supabase, { stage: 'Cancelling: stops before the next page' }).catch(() => {});
  return { cancelling: true };
}

// ---------- the Sync ----------

// Time from the Sync's start until it stops reading documents (the host stops a request at 300 s); tenders
// not read by then are read by the 5-minute keep-alive (/api/ps-keepalive)
const READ_UNTIL_MS = 260 * 1000;

export async function runSync() {
  const syncStarted = Date.now();
  const supabase = admin();
  // For the History page (activityLog.mjs)
  const { data: started } = await supabase.from('ps_sync_status').select('started_by, started_at').eq('id', 'latest').maybeSingle();
  const tookMs = () => (started?.started_at ? Date.now() - Date.parse(started.started_at) : null);
  // The Cancel button (requestCancel): looked for at most every CANCEL_CHECK_MS; throws CANCELLED
  let cancel = null;
  let cancelCheckedAt = 0;
  const stopIfCancelled = async () => {
    if (!cancel && Date.now() - cancelCheckedAt >= CANCEL_CHECK_MS) {
      cancelCheckedAt = Date.now();
      const { data } = await supabase.from('philgeps_sync_relay').select('requested_at, requested_by').eq('id', CANCEL_ROW).maybeSingle();
      if (data?.requested_at && started?.started_at && Date.parse(data.requested_at) >= Date.parse(started.started_at)) cancel = data;
    }
    if (cancel) throw new PsSyncError('CANCELLED', `Cancelled${cancel.requested_by ? ` by ${cancel.requested_by}` : ''}. Nothing was changed; the last Sync's lists stay, and PS-PhilGEPS stays connected.`);
  };
  const progress = async (percent, stage) => {
    await stopIfCancelled();
    await setStatus(supabase, { percent: Math.round(percent), stage }).catch(() => {});
  };
  try {
    const { data: saved } = await supabase.from('ps_philgeps_session').select('cookies').eq('id', 'current').maybeSingle();
    if (!saved?.cookies?.length) throw new PsSyncError('NOT_CONNECTED', 'PS-PhilGEPS is not connected. A person must connect (captcha).');
    const session = new Session(saved.cookies);
    const matchMolecules = await loadMatcher(admin());

    // The saved session is shared (keep-alive, other computers). Keep the saved copy up to date while
    // reading, and if PhilGEPS shows the log-in page, first check whether someone saved a newer copy
    // (then carry on with it) before calling the session ended.
    let savedPrint = new Session(saved.cookies).fingerprint();
    const saveCookies = async () => {
      if (session.fingerprint() === savedPrint) return;
      await supabase.from('ps_philgeps_session').update({ cookies: session.cookies() }).eq('id', 'current');
      savedPrint = session.fingerprint();
    };
    const withSession = async (fn) => {
      try {
        return await fn();
      } catch (e) {
        if (e.code !== 'NOT_CONNECTED') throw e;
        const { data: now } = await supabase.from('ps_philgeps_session').select('cookies').eq('id', 'current').maybeSingle();
        if (!now?.cookies?.length || new Session(now.cookies).fingerprint() === session.fingerprint()) throw e;
        session.load(now.cookies);
        savedPrint = session.fingerprint();
        return fn();
      }
    };

    const lists = {};
    for (const [i, list] of LISTS.entries()) {
      lists[list.key] = await withSession(() => readList(session, list, (n) => progress(3 + i * 8 + Math.min(n, 7), `Reading ${list.label} (page ${n})`)));
    }
    await saveCookies();

    // Open medicine notices Bid Match doesn't list (openMedicineNotices), added to it: the ones kept from the last
    // Sync, the new ones, and a turn of the older days. A failed search never stops the Sync nor loses the kept ones.
    const known = new Set(lists.bidMatch.rows.map(refOf).filter(Boolean));
    const { data: lastOpen } = await supabase.from('ps_philgeps_snapshot').select('rows:lists->bidMatch->rows, sweep:lists->bidMatch->openSweep').eq('id', 'latest').maybeSingle();
    const carried = (lastOpen?.rows || []).filter((row) => row?.from === 'open-opportunities');
    try {
      await progress(27, 'Searching Open Opportunities for medicine notices');
      const open = await withSession(() => openMedicineNotices(session, lists.bidMatch.headers, known, { carried, sweep: lastOpen?.sweep || {}, until: syncStarted + SEARCH_UNTIL_MS }));
      lists.bidMatch.rows.push(...open.rows);
      lists.bidMatch.fromOpenOpportunities = open.rows.length;
      lists.bidMatch.openSweep = open.sweep;
      if (open.error) lists.bidMatch.openOpportunitiesError = open.error;
    } catch (e) {
      if (e.code === 'NOT_CONNECTED' || e.code === 'CANCELLED') throw e;
      lists.bidMatch.rows.push(...carried.filter((row) => !known.has(refOf(row))));
      lists.bidMatch.openSweep = lastOpen?.sweep || null;
      lists.bidMatch.openOpportunitiesError = e.message;
    }
    await saveCookies();

    // A notice that can't be read this time (incomplete page, error, out of time) keeps what the last Sync read,
    // marked, instead of being emptied
    const { data: previous } = await supabase.from('ps_philgeps_snapshot').select('notices').eq('id', 'latest').maybeSingle();
    // Notices never read (or last read with an error) first, so new ones are read even when time runs out; then the
    // one read longest ago, so every notice gets its turn (in a fixed order the same ones at the end were never
    // reached, and their files never came back after the move to the new project, PS 119068, 2026-11-03)
    const readBefore = (ref) => previous?.notices?.[ref] && !previous.notices[ref].error;
    const readAt = (ref) => previous?.notices?.[ref]?.read_at || 0;
    const refs = [...new Set(lists.bidMatch.rows.map(refOf).filter(Boolean))].sort((a, b) => Number(readBefore(a)) - Number(readBefore(b)) || readAt(a) - readAt(b));
    // Files deleted after reading as not ours (lib/documentKeep.mjs): not downloaded again
    const { data: analyses } = await allRows(() => supabase.from('ps_tender_analysis').select('ref, result->files_removed').order('ref'));
    const notKept = new Map((analyses || []).filter((a) => a.files_removed?.length).map((a) => [a.ref, new Map(a.files_removed.map((f) => [f.name, f]))]));
    const notices = {};
    const keepPrevious = (ref, why) => {
      const last = previous?.notices?.[ref];
      notices[ref] = last && !last.error ? { ...last, errors: [...(last.errors || []).filter((e) => !/^Not read this time/.test(e)), `Not read this time (${why}); showing the last Sync.`] } : { error: why };
    };
    let done = 0;
    await inBatches(refs, NOTICES_AT_ONCE, async (ref) => {
      if (Date.now() - syncStarted > NOTICES_UNTIL_MS) keepPrevious(ref, 'out of time; the next Sync reads it');
      else
        try {
          notices[ref] = { ...(await withSession(() => readNotice(session, supabase, ref, matchMolecules, notKept.get(ref)))), read_at: Date.now() };
        } catch (e) {
          if (e.code === 'NOT_CONNECTED' || e.code === 'SITE_DOWN') throw e;
          keepPrevious(ref, e.message);
        }
      done++;
      if (done % 10 === 0) await saveCookies();
      await progress(28 + (55 * done) / Math.max(refs.length, 1), `Notices and documents (${done} of ${refs.length})`);
    });

    await progress(84, 'Saving');
    // Last check before the saved copy is replaced: an empty Bid Match after a full one is the site failing, not
    // every tender closing at once (the copy is what the team works from while PS-PhilGEPS is down)
    const before = Object.keys(previous?.notices || {}).length;
    if (!lists.bidMatch.rows.length && before >= 5) throw new PsSyncError('SITE_DOWN', `PS-PhilGEPS sent an empty Bid Match (the last Sync had ${before} tenders), so nothing was saved and the saved tenders stay on the dashboard. Press Sync again in 5–10 minutes.`);
    // When the dashboard first had each tender (user 2026-11-19: "Why some is popping out now?"; PhilGEPS has
    // created_at): kept from Sync to Sync. Tenders already listed before this was kept have none (shown as such).
    const firstSeen = new Date(syncStarted).toISOString();
    for (const ref of refs) if (notices[ref]) notices[ref].first_seen = previous?.notices?.[ref] ? previous.notices[ref].first_seen ?? null : firstSeen;
    const syncedAt = new Date().toISOString();
    const { error } = await supabase.from('ps_philgeps_snapshot').upsert({ id: 'latest', synced_at: syncedAt, lists, notices, updated_at: syncedAt });
    if (error) throw new PsSyncError('DB', `Saving the result: ${error.message}`);
    await saveCookies();

    const summarize = async (reading) => {
      // Only whether each reading has a line (its first item), not every reading whole (~1.5 MB, twice per Sync:
      // Supabase egress, 2026-11-19)
      const { data: analyses } = await supabase.from('ps_tender_analysis').select('ref, first_item:result->items->0').in('ref', refs);
      const inDocuments = new Set((analyses || []).filter((a) => a.first_item).map((a) => a.ref));
      const ours = refs.filter((ref) => notices[ref]?.matched?.length || inDocuments.has(ref));
      const onlyInDocuments = ours.filter((ref) => !notices[ref]?.matched?.length).length;
      const files = Object.values(notices).reduce((sum, n) => sum + (n.documents?.length || 0), 0);
      const notRead = Object.values(notices).filter((n) => (n.errors || []).some((e) => /^Not read this time/.test(e))).length;
      const leftToRead = reading === undefined ? ' (reading the documents)' : reading?.left ? ` (${reading.left} tenders' documents still being read)` : '';
      const stage =
        `Done: ${lists.bidMatch.rows.length} bid matches (${lists.bidMatch.fromOpenOpportunities ? `${lists.bidMatch.fromOpenOpportunities} added from Open Opportunities, ` : ''}${ours.length} with our products, ${onlyInDocuments} found only in the documents), ` +
        `${files} documents${leftToRead}, ${lists.opportunities.rows.length} opportunities, ${lists.awards.rows.length} award notices` +
        (notRead ? ` · ${notRead} notices kept from the last Sync (PhilGEPS answered incompletely)` : '');
      return { stage, details: { bid_matches: lists.bidMatch.rows.length, matching: ours.length, only_in_documents: onlyInDocuments, files, not_read: notRead, opportunities: lists.opportunities.rows.length, awards: lists.awards.rows.length } };
    };

    // The Sync is done once its lists and notices are saved: marked finished and in History now, so a slow
    // document (e.g. a long OCR) that runs into the host's time limit can't leave it "running"
    const first = await summarize(undefined);
    await setStatus(supabase, { status: 'success', percent: 100, stage: first.stage, finished_at: new Date().toISOString() });
    await logActivity({ event: 'ps-sync', status: 'success', by: started?.started_by, summary: first.stage, details: { duration_ms: tookMs(), ...first.details } });
    // Scanned documents already waiting: read them now on GitHub (ocrTrigger.mjs; never fails the Sync)
    await triggerOcr('ps-sync');

    // Awards waiting for our answer: email the hospital's representative, once per award (awardNotify.mjs)
    await notifyPendingAwards(supabase, lists.awards, (url) => withSession(() => getPage(session, url))).catch(() => {});
    await saveCookies().catch(() => {});

    // Our products are often only in the documents (a notice titled "Drugs and Medicines" lists its items in
    // the bid documents): read the new and changed documents now (psDocs.mjs), as time allows; the rest are read
    // by the 5-minute keep-alive
    const reading = await analyzePending({
      maxMs: Math.max(0, READ_UNTIL_MS - (Date.now() - syncStarted)),
      refs,
      // The notices just saved, not loaded back from Supabase
      notices,
      onProgress: (n, total) => setStatus(supabase, { stage: `${first.stage} · reading the documents for our products (${n} of ${total})` }).catch(() => {}),
    }).catch(() => null);
    // Screened tenders the notices or the documents now give as one lot leave Screened Tenders (lib/screenedLots.mjs);
    // a closed one's Lot Type is read from its notice page, signed in
    await removeScreenedLots(supabase, {
      lotTypeOf: async (ref) => readLotType(parse(await withSession(() => getPage(session, `${HOST}/tenders/viewBidNotice/${ref}`))).structuredText),
    });
    const { stage } = await summarize(reading);
    await setStatus(supabase, { stage }).catch(() => {});
    return stage;
  } catch (e) {
    // Cancelled: nothing saved, the session kept (still connected)
    if (e.code === 'CANCELLED') {
      await setStatus(supabase, { status: 'cancelled', stage: e.message, error: null, finished_at: new Date().toISOString() }).catch(() => {});
      await logActivity({ event: 'ps-sync', status: 'cancelled', by: started?.started_by, summary: e.message, details: { duration_ms: tookMs() } });
      return e.message;
    }
    const fields = { status: 'failed', error: e.message, finished_at: new Date().toISOString() };
    // Session gone: forget it, so every dashboard shows "not connected" until someone connects again
    if (e.code === 'NOT_CONNECTED') {
      fields.connected_at = null;
      await supabase.from('ps_philgeps_session').delete().eq('id', 'current');
    }
    await setStatus(supabase, fields).catch(() => {});
    await logActivity({ event: 'ps-sync', status: 'failed', by: started?.started_by, summary: e.message, details: { duration_ms: tookMs() } });
    throw e;
  }
}

// ---------- keep-alive ----------

// One members-only page with the saved session: keeps it from going idle and stores refreshed cookies.
// A session PhilGEPS already ended is forgotten (every dashboard then shows "not connected").
export async function keepAlive() {
  const supabase = admin();
  // A running Sync keeps the session busy itself; using the same session at the same time can end it
  const { data: status } = await supabase.from('ps_sync_status').select('status, started_at').eq('id', 'latest').single();
  if (status?.status === 'running' && Date.now() - new Date(status.started_at).getTime() < STALE_RUN_MS) return { skipped: 'sync running' };
  const { data: saved } = await supabase.from('ps_philgeps_session').select('cookies').eq('id', 'current').maybeSingle();
  if (!saved?.cookies?.length) return { connected: false };
  const session = new Session(saved.cookies);
  try {
    await getPage(session, LISTS[0].url);
  } catch (e) {
    if (e.code !== 'NOT_CONNECTED') throw e;
    await supabase.from('ps_philgeps_session').delete().eq('id', 'current');
    await setStatus(supabase, { connected_at: null });
    return { connected: false, ended: true };
  }
  await supabase.from('ps_philgeps_session').update({ cookies: session.cookies() }).eq('id', 'current');
  return { connected: true };
}
