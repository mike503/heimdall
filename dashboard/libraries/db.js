import Database from 'better-sqlite3';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

let db;

export function defaultDbPath() {
  return process.env.HEIMDALL_DB || join(root, 'data', 'heimdall.sqlite');
}

/** Apply the schema and in-place upgrades to an open database. */
export function migrate(database) {
  database.exec(readFileSync(join(root, 'schema.sql'), 'utf8'));
  const columns = database.prepare(`PRAGMA table_info(checks)`).all().map((c) => c.name);
  if (!columns.includes('next_due_at')) {
    database.exec(`ALTER TABLE checks ADD COLUMN next_due_at INTEGER`);
  }
  database.exec(`
    DELETE FROM flags WHERE id NOT IN (SELECT MIN(id) FROM flags GROUP BY host, nonce, kind);
    CREATE UNIQUE INDEX IF NOT EXISTS flags_run_kind ON flags(host, nonce, kind);
  `);
  return database;
}

/** Open (or reuse) the collator SQLite database. */
export function getDb(path = defaultDbPath()) {
  if (db) return db;
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}

export function closeDb() {
  if (db) {
    db.close();
    db = undefined;
  }
}

export function getMeta(database, key) {
  return database.prepare(`SELECT v FROM meta WHERE k = ?`).get(key)?.v;
}

export function setMeta(database, key, value) {
  database
    .prepare(`INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`)
    .run(key, String(value));
}
