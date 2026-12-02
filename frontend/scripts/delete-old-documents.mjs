// Frees Supabase Storage (the old copy) once every bid document is on this server's disk (user, 2026-12-02: the free
// plan's 1 GB storage was exceeded, 1.85 GB, and the old project is to be paused). A file is deleted from Supabase ONLY
// when the same file is on the disk (DOCUMENTS_DIR) with exactly the same size; every other file is kept and listed.
// Supabase files are never downloaded (no egress). Run from Coolify's Terminal (it opens in /app/frontend):
//   node scripts/delete-old-documents.mjs            what would be deleted and what is kept; nothing deleted
//   node scripts/delete-old-documents.mjs --apply    delete the files that are safely on the disk
// Run node scripts/copy-old-documents.mjs first: it must say "0 to copy".
import fs from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';
import { filePath } from '../src/lib/db/diskStorage.mjs';

const BUCKETS = ['ps-documents', 'philgeps-documents'];
const apply = process.argv.includes('--apply');
const root = process.env.DOCUMENTS_DIR;
const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
if (!root || !url || !process.env.SUPABASE_KEY || !process.env.SUPABASE_DB_URL) {
  console.log('Needs DOCUMENTS_DIR (the documents folder), SUPABASE_URL + SUPABASE_KEY and SUPABASE_DB_URL (where the old files are).');
  process.exit(1);
}
const supabase = createClient(url, process.env.SUPABASE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const mb = (b) => `${(b / 1024 / 1024).toFixed(1)} MB`;

// Supabase's own list of stored files (storage.objects), every bucket, so nothing is missed
const u = new URL(process.env.SUPABASE_DB_URL);
u.searchParams.delete('sslmode');
const sdb = new pg.Client({ connectionString: u.toString(), ssl: { rejectUnauthorized: false } });
await sdb.connect();
const { rows } = await sdb.query(
  "SELECT bucket_id AS bucket, name AS key, (metadata->>'size')::bigint AS size FROM storage.objects WHERE name NOT LIKE '%.emptyFolderPlaceholder' ORDER BY bucket_id, name",
);
await sdb.end();

// On the disk with the same size: safe to delete. Anything unsure (unknown size, a name the disk can't hold, another
// bucket) is kept.
const safe = (f) => {
  if (!BUCKETS.includes(f.bucket) || f.size == null) return false;
  const file = filePath(root, f.bucket, f.key);
  if (!file) return false;
  try {
    return fs.statSync(file).size === Number(f.size);
  } catch {
    return false;
  }
};
const del = [];
const keep = [];
for (const f of rows) (safe(f) ? del : keep).push(f);
const sum = (list) => list.reduce((n, f) => n + Number(f.size || 0), 0);
const buckets = [...new Set(rows.map((f) => f.bucket))];
for (const b of buckets) {
  const d = del.filter((f) => f.bucket === b);
  const k = keep.filter((f) => f.bucket === b);
  console.log(`${b}: ${d.length + k.length} files in Supabase; on the disk (can delete) ${d.length} (${mb(sum(d))}); kept ${k.length} (${mb(sum(k))})`);
}
console.log(`\nCan delete: ${del.length} files, ${mb(sum(del))}. Kept: ${keep.length} files, ${mb(sum(keep))}.`);
for (const f of keep.slice(0, 20)) console.log(`  kept ${f.bucket}/${f.key} (${f.size == null ? 'size unknown' : mb(Number(f.size))})`);
if (keep.length > 20) console.log(`  ... and ${keep.length - 20} more`);
if (!apply) {
  console.log('\nNothing deleted. Add --apply to delete the files that are on the disk.');
  process.exit(0);
}

let deleted = 0;
const errors = [];
for (const b of BUCKETS) {
  const keys = del.filter((f) => f.bucket === b).map((f) => f.key);
  for (let i = 0; i < keys.length; i += 100) {
    const part = keys.slice(i, i + 100);
    const { data, error } = await supabase.storage.from(b).remove(part);
    if (error) errors.push(`${b} (${part.length} files): ${error.message}`);
    else deleted += (data || []).length;
  }
  console.log(`${b}: deleted so far ${deleted}`);
}
console.log(`\nDeleted ${deleted} of ${del.length} files from Supabase Storage. Kept ${keep.length}.`);
for (const e of errors.slice(0, 10)) console.log(`  not deleted: ${e}`);
process.exit(errors.length ? 1 : 0);
