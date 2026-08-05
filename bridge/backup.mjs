// Nightly DB backup, called from run-nightly.cmd before ingest.
//
// Replaces the old `copy /y data\finplan.sqlite ...` file copy. In WAL mode, committed data can
// live in the -wal sidecar file rather than the main .sqlite file until a checkpoint happens; a
// plain file copy of just the .sqlite file can silently miss recent commits, and issues no
// checkpoint itself. better-sqlite3's db.backup() uses SQLite's own online backup API, which
// reads a transactionally consistent snapshot (main file + WAL) regardless of checkpoint state —
// safe to run against a live, open database.
//
// Also prunes old backups (data/backups/ was previously unbounded — see TECH_DEBT.md).
import Database from 'better-sqlite3';
import { readdirSync, statSync, unlinkSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname  = dirname(fileURLToPath(import.meta.url));
const DB_PATH    = join(__dirname, '../data/finplan.sqlite');
const BACKUP_DIR = join(__dirname, '../data/backups');
const RETAIN     = 30; // keep the most recent N backups; one per nightly run ≈ a month of history

function todayStamp() {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

export async function runBackup() {
  mkdirSync(BACKUP_DIR, { recursive: true });
  const dest = join(BACKUP_DIR, `finplan-${todayStamp()}.sqlite`);

  const db = new Database(DB_PATH, { readonly: true });
  try {
    await db.backup(dest);
  } finally {
    db.close();
  }

  pruneOldBackups();
  return dest;
}

function pruneOldBackups() {
  const files = readdirSync(BACKUP_DIR)
    .filter(f => f.endsWith('.sqlite'))
    .map(f => ({ name: f, path: join(BACKUP_DIR, f), mtime: statSync(join(BACKUP_DIR, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime); // newest first

  for (const f of files.slice(RETAIN)) {
    unlinkSync(f.path);
  }
}

// Allow `node bridge/backup.mjs` to run standalone (used by run-nightly.cmd). Compare resolved
// filesystem paths rather than raw URLs — import.meta.url percent-encodes spaces (common in this
// project's path) while process.argv[1] doesn't, so a naive string/URL comparison never matches.
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const dest = await runBackup();
  console.log(`Backup written: ${dest}`);
}
