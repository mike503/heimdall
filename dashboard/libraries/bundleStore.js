import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import * as tar from 'tar';

const execFileAsync = promisify(execFile);

const MAX_ENTRIES = 1000;
const MAX_UNPACKED_BYTES = 256 * 1024 * 1024;
const PLAIN_TYPES = new Set(['File', 'OldFile', 'Directory']);
const SAFE_NAME = /^[a-z0-9_][a-z0-9._-]*$/i;

export function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

/** Decrypt with the age CLI (file I/O: stdin hangs under execFile). */
export async function ageDecrypt(ciphertext, keyPath) {
  const id = randomBytes(8).toString('hex');
  const inPath = join(tmpdir(), `heimdall-in-${id}.age`);
  const outPath = join(tmpdir(), `heimdall-out-${id}.bin`);
  try {
    writeFileSync(inPath, ciphertext, { mode: 0o600 });
    await execFileAsync('age', ['-d', '-i', keyPath, '-o', outPath, inPath], { timeout: 60_000 });
    return readFileSync(outPath);
  } finally {
    rmSync(inPath, { force: true });
    rmSync(outPath, { force: true });
  }
}

function unsafeReason(entry) {
  if (!PLAIN_TYPES.has(entry.type)) return `${entry.type} entry ${entry.path}`;
  const parts = entry.path.split(/[/\\]/);
  if (entry.path.startsWith('/') || parts.includes('..')) return `unsafe path ${entry.path}`;
  return null;
}

/**
 * Extract a gzipped tar from an untrusted host. The whole archive is rejected if
 * it holds anything but regular files and directories, escapes its folder, or is
 * unreasonably large.
 */
export async function extractTarGz(buf, destDir) {
  const tarPath = join(tmpdir(), `heimdall-tar-${randomBytes(8).toString('hex')}.tar.gz`);
  try {
    writeFileSync(tarPath, buf, { mode: 0o600 });
    let entries = 0;
    let bytes = 0;
    let problem = null;
    await tar.t({
      file: tarPath,
      strict: true,
      onReadEntry(entry) {
        entries += 1;
        bytes += entry.size || 0;
        problem ??= unsafeReason(entry);
      },
    });
    if (entries > MAX_ENTRIES) problem ??= `more than ${MAX_ENTRIES} entries`;
    if (bytes > MAX_UNPACKED_BYTES) problem ??= 'unpacked size over limit';
    if (problem) throw new Error(`rejected bundle: ${problem}`);

    mkdirSync(destDir, { recursive: true });
    await tar.x({
      file: tarPath,
      cwd: destDir,
      strict: true,
      preserveOwner: false,
      filter: (_path, entry) => !unsafeReason(entry),
    });
  } finally {
    rmSync(tarPath, { force: true });
  }
}

/**
 * Verify sha256, decrypt and extract into
 * storageRoot/<host>/<check>/<yyyy>/<mm>/<timestamp>-<nonce>/.
 * The directory appears only once complete. Throws on any failure, in which case
 * the caller must NOT delete the remote copy.
 */
export async function storeBundle({
  ciphertext,
  expectedSha256,
  keyPath,
  storageRoot,
  host,
  nonce,
  checkSlug,
  uploadedAt,
  decrypt = ageDecrypt,
}) {
  const got = sha256Hex(ciphertext);
  if (expectedSha256 && got !== expectedSha256.toLowerCase()) {
    throw new Error(`sha256 mismatch: got ${got} want ${expectedSha256}`);
  }
  const slug = checkSlug || '_unknown';
  for (const part of [host, slug, nonce]) {
    if (!SAFE_NAME.test(part)) throw new Error(`unsafe name in bundle listing: ${JSON.stringify(part)}`);
  }
  const plain = await decrypt(ciphertext, keyPath);

  const ts = uploadedAt ? new Date(uploadedAt * 1000) : new Date();
  const yyyy = String(ts.getUTCFullYear());
  const mm = String(ts.getUTCMonth() + 1).padStart(2, '0');
  const stamp = ts.toISOString().replace(/[:.]/g, '-');
  const dest = join(storageRoot, host, slug, yyyy, mm, `${stamp}-${nonce}`);
  const staging = `${dest}.partial`;

  rmSync(staging, { recursive: true, force: true });
  try {
    await extractTarGz(plain, staging);
    writeFileSync(join(staging, 'bundle.age'), ciphertext, { mode: 0o600 });
    rmSync(dest, { recursive: true, force: true });
    renameSync(staging, dest);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  return dest;
}
