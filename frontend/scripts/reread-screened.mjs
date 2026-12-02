// Re-reads every Screened PS-PhilGEPS tender with the current rules and compares it with its stored reading, the
// reading playbook's before/after step (a rule that fixes one tender must not break another; user 2026-10-28: "When I
// want to fix one tender then it means to check all the tenders"). Uses lib/readNow.mjs, as "Read these tenders now":
// kept files are read, nothing is deleted, and a failed reading never replaces one that read files.
// Run from Coolify's Terminal (it opens in /app/frontend), after a Redeploy with the new rules:
//   node scripts/reread-screened.mjs            all Screened PS-PhilGEPS tenders
//   node scripts/reread-screened.mjs 153290 ... only these
// Prints, per tender, complete lines before -> after, and every line whose numbers changed or that was lost.
import { serverDb, closeServerDb } from '../src/lib/db/index.mjs';
import { allRows } from '../src/lib/allRows.mjs';
import { readTendersNow } from '../src/lib/readNow.mjs';

const db = serverDb();
if (!db) {
  console.log('No database settings.');
  process.exit(1);
}
const given = process.argv.slice(2).filter((a) => /^\d+$/.test(a));
const refs = given.length
  ? given
  : [...new Set(((await db.from('screened_tenders').select('ref').eq('source', 'ps')).data || []).map((s) => String(s.ref)))];
const complete = (i) => i.quantity != null && (i.unit_price != null || i.total != null);
const key = (i) => `${(i.our_products || i.products || []).join(',')}|${String(i.written || i.line || '').slice(0, 40).toLowerCase()}`;
const nums = (i) => [i.quantity, i.unit_price, i.total].join(' / ');

// Before: the stored readings
const { data: stored } = await allRows(() => db.from('ps_tender_analysis').select('ref, model, result').in('ref', refs).order('ref'));
const before = new Map((stored || []).map((r) => [r.ref, r.result?.items || []]));
console.log(`Screened PS-PhilGEPS tenders: ${refs.length}. Reading again with the current rules...`);

const worse = [];
let same = 0;
let better = 0;
for (let k = 0; k < refs.length; k += 5) {
  const part = refs.slice(k, k + 5);
  let read;
  try {
    read = await readTendersNow(part);
  } catch (e) {
    console.log(`  ${part.join(', ')}: not read (${e.message})`);
    continue;
  }
  for (const t of read) {
    const old = before.get(t.ref) || [];
    const now = t.lines || [];
    const was = old.filter(complete).length;
    const is = now.filter(complete).length;
    const nowByKey = new Map(now.map((i) => [key(i), i]));
    const changed = old.filter(complete).map((i) => ({ i, n: nowByKey.get(key(i)) })).filter(({ i, n }) => !n || nums(i) !== nums(n));
    const tag = is < was ? 'FEWER' : is > was ? 'more' : 'same';
    if (tag === 'same' && !changed.length) same++;
    else if (tag === 'more' && !changed.length) better++;
    if (tag !== 'same' || changed.length || t.status === 'failed') {
      console.log(`  ${t.ref}: complete lines ${was} -> ${is} (${tag})${t.status === 'failed' ? `, FAILED: ${t.error}` : ''}`);
      for (const { i, n } of changed.slice(0, 6)) console.log(`     ${n ? 'changed' : 'not found'}: "${String(i.written || i.line || '').slice(0, 80)}" ${nums(i)}${n ? ` -> ${nums(n)}` : ''}`);
      for (const n of now.filter(complete).filter((i) => !old.some((o) => key(o) === key(i))).slice(0, 6)) console.log(`     new: "${String(n.written).slice(0, 80)}" ${nums(n)}`);
      if (tag === 'FEWER' || changed.length || t.status === 'failed') worse.push(t.ref);
    }
  }
  console.log(`  ... ${Math.min(k + 5, refs.length)} of ${refs.length}`);
}
console.log(`\nUnchanged ${same}, more complete lines ${better}, to check by hand ${worse.length}${worse.length ? `: ${worse.join(', ')}` : ''}.`);
await closeServerDb();
process.exit(0);
