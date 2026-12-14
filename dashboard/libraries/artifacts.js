/**
 * Read files out of a stored run directory. Bundle contents come from job hosts,
 * so only regular files are ever opened: never symlinks, devices or pipes.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';

const DEFAULT_MAX_BYTES = 64 * 1024;

/**
 * @returns {{ text: string, truncated: boolean } | null}
 *   With `tail`, a large file yields its last `maxBytes` rather than its first.
 */
export function readArtifact(storagePath, name, { maxBytes = DEFAULT_MAX_BYTES, tail = false } = {}) {
  if (!storagePath) return null;
  const path = join(storagePath, name);
  let fd;
  try {
    if (!lstatSync(path).isFile()) return null;
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const { size } = fstatSync(fd);
    const length = Math.min(size, maxBytes);
    const buf = Buffer.alloc(length);
    const read = readSync(fd, buf, 0, length, tail ? size - length : 0);
    return { text: buf.toString('utf8', 0, read), truncated: size > maxBytes };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
