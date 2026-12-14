/** Minimal D1 stand-in over node:sqlite, with the real migrations applied. */
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import worker from '../src/index';
import type { Env } from '../src/env';

const migrations = new URL('../migrations/', import.meta.url);
export const ADMIN = 'test-admin-token';

function statement(db: DatabaseSync, sql: string, args: SQLInputValue[] = []) {
  const exec = () => {
    const prepared = db.prepare(sql);
    if (/^\s*(select|with)/i.test(sql)) return { results: prepared.all(...args), meta: { changes: 0 } };
    const r = prepared.run(...args);
    return { results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  };
  return {
    exec,
    bind: (...next: SQLInputValue[]) => statement(db, sql, next),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => exec(),
    run: async () => exec(),
  };
}

export function makeEnv(extra: Partial<Env> = {}) {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(migrations).sort()) db.exec(readFileSync(new URL(f, migrations), 'utf8'));
  const objects = new Map<string, ArrayBuffer>();
  const env = {
    ADMIN_TOKEN: ADMIN,
    DB: {
      prepare: (sql: string) => statement(db, sql),
      batch: async (list: { exec: () => unknown }[]) => {
        db.exec('BEGIN');
        try {
          const out = list.map((s) => s.exec());
          db.exec('COMMIT');
          return out;
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
      },
    },
    BUNDLES: {
      put: async (k: string, v: ArrayBuffer) => void objects.set(k, v),
      get: async (k: string) => (objects.has(k) ? { body: objects.get(k) } : null),
      delete: async (k: string) => void objects.delete(k),
    },
    ...extra,
  } as unknown as Env;
  const rows = <T = Record<string, unknown>>(sql: string) => db.prepare(sql).all() as T[];
  return { env, db, rows, objects };
}

export async function call(
  env: Env,
  method: string,
  path: string,
  { token = ADMIN, body, headers = {} }: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
) {
  const res = await worker.fetch(
    new Request(`https://collector.test${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    }),
    env,
  );
  return { status: res.status, json: (await res.json()) as any };
}
