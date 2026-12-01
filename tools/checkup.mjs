// System check-up (user, 2026-12-02: "check up the system ... we are gonna do this check up regularly"). Read-only.
// One report, both portals, Screened Tenders first: are the hourly jobs running, is the PS-PhilGEPS log-in alive, is
// OCR keeping up, are the readings current, and then the reading audit (tools/audit-readings.mjs).
//   On the live server (Coolify > the app > Terminal, in /app/frontend):  node ../tools/checkup.mjs
//   On a PC:  cd frontend && node --env-file=../.env ../tools/checkup.mjs [--readings]
// It reads the database the code uses (lib/db/index.mjs) and says which one. The reading audit runs by itself only on
// the private database; on Supabase (the old copy) only with --readings, as a full read costs egress.
// Never prints cookies, passwords or keys.
import { pathToFileURL, fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = process.cwd();
const { serverDb, closeServerDb, USES_PG } = await import(pathToFileURL(`${root}/src/lib/db/index.mjs`).href);
const { RULES_VERSION } = await import(pathToFileURL(`${root}/src/lib/psDocs.mjs`).href);
const { allRows } = await import(pathToFileURL(`${root}/src/lib/allRows.mjs`).href);
const db = serverDb();
if (!db) { console.log('No database settings (DATABASE_URL with DATA_BACKEND=pg, or SUPABASE_URL + SUPABASE_KEY).'); process.exit(1); }

const problems = [];
const warn = (text) => { problems.push(text); console.log(`   !! ${text}`); };
const manila = (t) => (t ? new Date(t).toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' }) : '-');
const minsAgo = (t) => (t ? Math.round((Date.now() - new Date(t)) / 60000) : Infinity);
const ago = (t) => { const m = minsAgo(t); return m === Infinity ? 'never' : m < 120 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
const hourManila = Number(new Date().toLocaleString('en-US', { timeZone: 'Asia/Manila', hour: 'numeric', hour12: false }));
const dayManila = new Date().toLocaleString('en-US', { timeZone: 'Asia/Manila', weekday: 'short' });
const workingHours = hourManila >= 7 && hourManila <= 18 && !['Sat', 'Sun'].includes(dayManila);
const ask = async (q) => { const { data, error } = await q; if (error) warn(`Query failed: ${error.message}`); return data; };

console.log(`System check-up, ${manila(new Date())} (Manila)`);
console.log(`Database read: ${USES_PG ? 'the private database (DATA_BACKEND=pg, the live system)' : process.env.DATA_BACKEND === 'dashboard' ? 'through the dashboard' : 'Supabase (the OLD copy since 2026-11-28, not the live system)'}`);

// 1. Hourly jobs (activity_log): last success and last failure of each kind in the past 3 days
console.log('\n1. Jobs (Report Log)');
const since = new Date(Date.now() - 3 * 86400000).toISOString();
const log = (await ask(db.from('activity_log').select('created_at, event, status, trigger, summary').gte('created_at', since).order('created_at', { ascending: false }).limit(1000))) || [];
const events = [...new Set(log.map((r) => r.event))].sort();
for (const ev of events) {
  const rows = log.filter((r) => r.event === ev);
  const ok = rows.find((r) => r.status === 'success');
  const bad = rows.filter((r) => r.status !== 'success');
  console.log(`   ${ev}: ${rows.length} runs in 3 days, last success ${ok ? `${manila(ok.created_at)} (${ago(ok.created_at)})` : 'none'}, failures ${bad.length}`);
  if (bad[0]) console.log(`      last failure ${manila(bad[0].created_at)}: ${String(bad[0].summary || '').slice(0, 160)}`);
}
const lastPsSync = log.find((r) => r.event === 'ps-sync' && r.status === 'success');
if (workingHours && minsAgo(lastPsSync?.created_at) > 100) warn(lastPsSync ? `No successful PS-PhilGEPS Sync for ${ago(lastPsSync.created_at)} during working hours (hourly schedule).` : 'No successful PS-PhilGEPS Sync in the last 3 days.');
const recentFails = log.filter((r) => r.status !== 'success' && minsAgo(r.created_at) < 24 * 60);
if (recentFails.length >= 3) warn(`${recentFails.length} failed jobs in the last 24 h.`);

// 2. The Sync's own status row (what the Sync button shows)
console.log('\n2. PS-PhilGEPS Sync and log-in');
const st = await ask(db.from('ps_sync_status').select('status, percent, stage, error, started_by, started_at, finished_at, connected_at').eq('id', 'latest').maybeSingle());
if (st) {
  console.log(`   last Sync: ${st.status} (${st.started_by || '-'}), started ${manila(st.started_at)}, finished ${manila(st.finished_at)}`);
  console.log(`   ${String(st.stage || '').slice(0, 300)}`);
  if (st.error) warn(`Sync error: ${String(st.error).slice(0, 200)}`);
  // ps_sync_status lock: a run not finished after 6 minutes is stale (lib/psAward.mjs, psSync)
  if (st.status === 'running' && minsAgo(st.started_at) > 15) warn(`A Sync has shown "running" for ${ago(st.started_at)}: stuck.`);
  if (/answered incompletely/i.test(st.stage || '')) console.log('   (note: the portal answered incompletely; the notices from the last full Sync were kept)');
}
const session = await ask(db.from('ps_philgeps_session').select('id, saved_at'));
for (const s of session || []) console.log(`   saved log-in "${s.id}": saved ${manila(s.saved_at)} (${ago(s.saved_at)})`);
if (st?.connected_at) console.log(`   last connected (captcha log-in): ${manila(st.connected_at)} (${ago(st.connected_at)})`);
if (/log.?in|session|sign.?in|unauthori[sz]ed|captcha/i.test(`${st?.error || ''}`)) warn('The PS-PhilGEPS log-in looks ended: connect again from the dashboard.');

// 3. OCR (scanned documents) and the reading budget
console.log('\n3. OCR and reading budget');
const ocr = (await ask(db.from('ocr_status').select('*'))) || [];
for (const o of ocr) {
  console.log(`   ${o.id}: waiting ${o.waiting}${o.oldest_waiting_since ? `, oldest since ${manila(o.oldest_waiting_since)}` : ''}; GitHub job ${manila(o.github_last_run_at)} "${String(o.github_last_result || '').slice(0, 80)}"; Vision ${o.vision_month || '-'}: ${o.vision_pages} pages`);
  if (o.waiting > 0 && minsAgo(o.oldest_waiting_since) > 24 * 60) warn(`${o.waiting} scanned documents waiting for OCR, the oldest for ${ago(o.oldest_waiting_since)}.`);
}
const month = new Date().toISOString().slice(0, 7);
const meter = await ask(db.from('usage_meter').select('month, read_bytes').eq('month', month).maybeSingle());
console.log(`   reading budget ${month}: ${meter ? `${(meter.read_bytes / 1e9).toFixed(2)} GB read` : 'nothing counted'}`);

// 4. Readings of the open PS-PhilGEPS tenders: present, current rules, not failed. Screened first.
console.log(`\n4. Readings (current rules ${RULES_VERSION})`);
const snap = await ask(db.from('ps_philgeps_snapshot').select('notices').eq('id', 'latest').maybeSingle());
const open = new Set(Object.keys(snap?.notices || {}));
const { data: readings } = await allRows(() => db.from('ps_tender_analysis').select('ref, status, model, error, analyzed_at').order('ref'));
const byRef = new Map((readings || []).map((r) => [r.ref, r]));
const screenedRows = (await ask(db.from('screened_tenders').select('source, ref'))) || [];
const screenedPs = screenedRows.filter((s) => s.source === 'ps').map((s) => s.ref);
const report = (label, refs) => {
  const none = refs.filter((r) => !byRef.has(r));
  const failed = refs.filter((r) => byRef.get(r)?.status === 'failed');
  const old = refs.filter((r) => byRef.get(r) && byRef.get(r).status !== 'failed' && byRef.get(r).model !== RULES_VERSION);
  console.log(`   ${label}: ${refs.length} tenders; not read ${none.length}, failed ${failed.length}, read with older rules ${old.length}`);
  for (const r of failed.slice(0, 15)) console.log(`      failed ${r}: ${String(byRef.get(r).error || '').slice(0, 140)}`);
  if (none.length) console.log(`      not read: ${none.slice(0, 20).join(', ')}${none.length > 20 ? ' ...' : ''}`);
  return { none, failed, old };
};
const scr = report('SCREENED PS-PhilGEPS', screenedPs);
const all = report('All open PS-PhilGEPS', [...open]);
if (scr.failed.length || scr.none.length) warn(`Screened PS-PhilGEPS tenders without a good reading: ${[...scr.failed, ...scr.none].join(', ')}`);
if (all.failed.length > 5) warn(`${all.failed.length} open PS-PhilGEPS tenders failed to read.`);
const screenedOld = screenedRows.filter((s) => s.source === 'philgeps').length;
console.log(`   SCREENED PhilGEPS (old portal, closing down): ${screenedOld} tenders (their lines are in the audit below)`);

// 5. The reading audit (partly empty tables, lines no longer ours, unusual readings)
console.log('\n5. Reading audit');
await closeServerDb();
if (USES_PG || process.argv.includes('--readings')) {
  const audit = fileURLToPath(new URL('./audit-readings.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [audit], { cwd: root, encoding: 'utf8', env: process.env, maxBuffer: 64 * 1024 * 1024 });
  console.log((run.stdout || '').split('\n').map((l) => `   ${l}`).join('\n'));
  if (run.status !== 0) warn(`The reading audit did not finish: ${(run.stderr || '').slice(0, 300)}`);
} else console.log('   skipped (old Supabase copy: add --readings to run it anyway)');

console.log(`\nSummary: ${problems.length ? `${problems.length} problem(s)` : 'no problems found by the checks'}`);
for (const p of problems) console.log(`   - ${p}`);
process.exit(0);
