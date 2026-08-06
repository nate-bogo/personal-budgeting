import Database from 'better-sqlite3';
import { readFileSync, readdirSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { seedCategories } from './seed-categories.mjs';
import { seedPayDates }   from './seed-pay-dates.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(__dirname, '../data');
const DB_PATH  = join(DATA_DIR, 'finplan.sqlite');

mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 5000');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS _migrations (
    id         INTEGER PRIMARY KEY,
    filename   TEXT NOT NULL UNIQUE,
    appliedAt  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  )
`);

const applied = new Set(
  db.prepare('SELECT filename FROM _migrations').all().map(r => r.filename)
);

const migrDir = join(__dirname, 'migrations');
const files   = readdirSync(migrDir).filter(f => f.endsWith('.sql')).sort();

for (const file of files) {
  if (applied.has(file)) { console.log(`skip: ${file}`); continue; }
  db.exec(readFileSync(join(migrDir, file), 'utf8'));
  db.prepare('INSERT INTO _migrations (filename) VALUES (?)').run(file);
  console.log(`applied: ${file}`);
}

seedCategories(db);
seedPayDates(db);
db.close();
console.log('Migrations complete.');
