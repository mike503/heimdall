import { createHash, randomBytes } from 'crypto';
import { mkdirSync, writeFileSync, readFileSync, unlinkSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

/** Decrypt age ciphertext with a private key file (age CLI; file I/O — stdin hangs under execFile). */
export async function ageDecrypt(ciphertext, keyPath) {
  const id = randomBytes(8).toString('hex');
  const inPath = join(tmpdir(), `heimdall-in-${id}.age`);
  const outPath = join(tmpdir(), `heimdall-out-${id}.bin`);
  try {
    writeFileSync(inPath, ciphertext, { mode: 0o600 });
    await execFileAsync('age', ['-d', '-i', keyPath, '-o', outPath, inPath], {
      maxBuffer: 64 * 1024 * 1024,
      timeout: 60_000,
    });
    return readFileSync(outPath);
  } finally {
    try {
      unlinkSync(inPath);
    } catch {
      /* ignore */
    }
    try {
      unlinkSync(outPath);
    } catch {
      /* ignore */
    }
  }
}

/** Extract gzipped tar buffer into destDir via system tar. */
export async function extractTarGz(buf, destDir) {
  mkdirSync(destDir, { recursive: true });
  const id = randomBytes(8).toString('hex');
  const tarPath = join(tmpdir(), `heimdall-tar-${id}.tar.gz`);
  try {
    writeFileSync(tarPath, buf, { mode: 0o600 });
    await execFileAsync('tar', ['-xzf', tarPath, '-C', destDir], {
      maxBuffer: 64 * 1024 * 1024,
      timeout: 60_000,
    });
  } finally {
    try {
      unlinkSync(tarPath);
    } catch {
      /* ignore */
    }
  }
}

/**
 * Verify sha256, decrypt, extract under storageRoot/<host>/<check>/<yyyy>/<mm>/<ts>-<nonce>/.
 * Returns the storage path. Throws on verify/decrypt failure (caller must NOT delete remote).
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
}) {
  const got = sha256Hex(ciphertext);
  if (expectedSha256 && got !== expectedSha256.toLowerCase()) {
    throw new Error(`sha256 mismatch: got ${got} want ${expectedSha256}`);
  }
  const plain = await ageDecrypt(ciphertext, keyPath);

  const ts = uploadedAt ? new Date(uploadedAt * 1000) : new Date();
  const yyyy = String(ts.getUTCFullYear());
  const mm = String(ts.getUTCMonth() + 1).padStart(2, '0');
  const stamp = ts.toISOString().replace(/[:.]/g, '-');
  const slug = checkSlug || '_unknown';
  const dest = join(storageRoot, host, slug, yyyy, mm, `${stamp}-${nonce}`);
  mkdirSync(dest, { recursive: true });

  writeFileSync(join(dest, 'bundle.age'), ciphertext, { mode: 0o600 });
  await extractTarGz(plain, dest);
  return dest;
}
