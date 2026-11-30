// Copies every bid document still in Supabase Storage (both buckets, OCR caches included) onto this server's disk
// (DOCUMENTS_DIR, lib/db/diskStorage.mjs), so nothing is fetched from Supabase any more. Files already on the disk with
// the same size are skipped, so it can be run again and continues where it stopped. Each copy is checked by size.
// Supabase is only read. Run from Coolify's Terminal (it opens in /app/frontend):
//   node scripts/copy-old-documents.mjs              how many files and MB are missing; nothing copied
//   node scripts/copy-old-documents.mjs --apply      copy them (stops after --max-gb, default 3, of downloads)
// Long runs: nohup node scripts/copy-old-documents.mjs --apply > /tmp/copy.log 2>&1 &   then   tail -f /tmp/copy.log
import fs from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';
import { createDiskStorage, filePath } from '../src/lib/db/diskStorage.mjs';

const BUCKETS = ['ps-documents', 'philgeps-documents'];
const apply = process.argv.includes('--apply');
const maxAt = process.argv.indexOf('--max-gb');
const maxBytes = (maxAt >= 0 ? Number(process.argv[maxAt + 1]) : 3) * 1024 ** 3;
const PARALLEL = 2;

const root = process.env.DOCUMENTS_DIR;
const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
if (!root || !url || !process.env.SUPABASE_KEY || !process.env.SUPABASE_DB_URL) {
  console.log('Needs DOCUMENTS_DIR (the documents folder), SUPABASE_URL + SUPABASE_KEY and SUPABASE_DB_URL (where the old files are).');
  process.exit(1);
}
const supabase = createClient(url, process.env.SUPABASE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const disk = createDiskStorage(root);
const mb = (b) => `${(b / 1024 / 1024).toFixed(1)} MB`;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// Every file in a bucket: [{ key, size }], in one query on Supabase's own list of stored files (storage.objects);
// asking the Storage API folder by folder takes minutes and runs into its connection limit
async function listAll(bucket) {
  const u = new URL(process.env.SUPABASE_DB_URL);
  u.searchParams.delete('sslmode');
  const db = new pg.Client({ connectionString: u.toString(), ssl: { rejectUnauthorized: false } });
  await db.connect();
  try {
    const { rows } = await db.query(
      "SELECT name AS key, (metadata->>'size')::bigint AS size FROM storage.objects WHERE bucket_id = $1 AND name NOT LIKE '%.emptyFolderPlaceholder' ORDER BY name",
      [bucket],
    );
    return rows.map((r) => ({ key: r.key, size: r.size == null ? null : Number(r.size) }));
  } finally {
    await db.end();
  }
}

const onDisk = (bucket, key, size) => {
  const file = filePath(root, bucket, key);
  if (!file) return true; // a name the disk can't hold safely: left out
  try {
    return size == null || fs.statSync(file).size === size;
  } catch {
    return false;
  }
};

let totalFiles = 0;
let totalBytes = 0;
const todo = [];
for (const bucket of BUCKETS) {
  const files = await listAll(bucket);
  const missing = files.filter((f) => !onDisk(bucket, f.key, f.size));
  const bytes = missing.reduce((n, f) => n + (f.size || 0), 0);
  console.log(`${bucket}: ${files.length} files in Supabase, ${files.length - missing.length} already on this disk, ${missing.length} to copy (${mb(bytes)})`);
  totalFiles += missing.length;
  totalBytes += bytes;
  todo.push(...missing.map((f) => ({ bucket, ...f })));
}
console.log(`\nTo copy: ${totalFiles} files, ${mb(totalBytes)}.`);
if (!apply) {
  console.log('Nothing copied. Add --apply to copy them.');
  process.exit(0);
}

let copied = 0;
let failed = 0;
let bytes = 0;
let next = 0;
let stopped = null;
const errors = [];
async function worker() {
  while (next < todo.length && !stopped) {
    if (bytes >= maxBytes) {
      stopped = `${mb(maxBytes)} copied (--max-gb); run it again to continue`;
      break;
    }
    const { bucket, key, size } = todo[next++];
    try {
      let data;
      let error;
      // Supabase busy (too many connections, a network hiccup): wait and try again, 3 times
      for (let attempt = 1; attempt <= 4; attempt++) {
        ({ data, error } = await supabase.storage.from(bucket).download(key));
        if (!error || !/too many connections|fetch failed|timed? ?out|ECONN|502|503|504/i.test(error.message || '') || attempt === 4) break;
        await new Promise((r) => setTimeout(r, 3000 * attempt));
      }
      if (error || !data) throw new Error(error?.message || 'no data');
      const body = Buffer.from(await data.arrayBuffer());
      if (size != null && body.length !== size) throw new Error(`got ${body.length} bytes, expected ${size}`);
      const saved = await disk.from(bucket).upload(key, body, { upsert: true });
      if (saved.error) throw new Error(`saving: ${saved.error.message}`);
      copied++;
      bytes += body.length;
      if (copied % 25 === 0 || copied === todo.length) log(`${copied} of ${todo.length} copied (${mb(bytes)})`);
    } catch (e) {
      failed++;
      errors.push(`${bucket}/${key}: ${e.message}`);
      log(`not copied ${bucket}/${key}: ${e.message}`);
      // Supabase refusing every download (limit reached): stop instead of failing each file
      if (/exceed|quota|limit|restricted|429|402/i.test(e.message)) stopped = `Supabase refused: ${e.message}`;
    }
  }
}
await Promise.all(Array.from({ length: PARALLEL }, worker));
console.log(`\nCopied ${copied} files (${mb(bytes)}), failed ${failed}, left ${todo.length - copied}.${stopped ? ` Stopped: ${stopped}.` : ''}`);
for (const e of errors.slice(0, 10)) console.log(`  ${e}`);
if (!stopped && copied + failed === todo.length && !failed) console.log('All files from Supabase Storage are on this disk now.');
process.exit(failed && !copied ? 1 : 0);
