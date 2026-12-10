import Database from 'better-sqlite3';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');

let db;

/** Open (or reuse) the collator SQLite database and apply schema. */
export function getDb(path = process.env.HEIMDALL_DB || join(root, 'data', 'heimdall.sqlite')) {
  if (db) return db;
  db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  const schema = readFileSync(join(root, 'schema.sql'), 'utf8');
  db.exec(schema);
  // Dedupe flags before unique index (older DBs may have repeats).
  try {
    db.exec(`
      DELETE FROM flags WHERE id NOT IN (
        SELECT MIN(id) FROM flags GROUP BY host, nonce, kind
      );
    `);
    db.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS flags_run_kind ON flags(host, nonce, kind)`,
    );
  } catch {
    // ignore if flags table absent mid-migrate
  }
  return db;
}

export function closeDb() {
  if (db) {
    db.close();
    db = undefined;
  }
}
