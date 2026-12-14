import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { migrate } from '../libraries/db.js';

export const memoryDb = () => migrate(new Database(':memory:'));

export function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'heimdall-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Build a .tar.gz from { name: contents } files and { name: target } symlinks. */
export function makeTarGz(dir, files, links = {}) {
  const src = join(dir, 'src');
  mkdirSync(src, { recursive: true });
  for (const [name, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(src, name)), { recursive: true });
    writeFileSync(join(src, name), contents);
  }
  for (const [name, target] of Object.entries(links)) symlinkSync(target, join(src, name));
  const out = join(dir, 'bundle.tar.gz');
  execFileSync('tar', ['-czf', out, '-C', src, '.']);
  return readFileSync(out);
}
