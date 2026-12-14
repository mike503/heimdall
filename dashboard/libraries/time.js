/** Coerce heimdall timestamps (unix s, ms, or µs) to a Date. */
export function toDate(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n > 1e14) return new Date(n / 1000); // µs → ms
  if (n > 1e11) return new Date(n); // ms
  return new Date(n * 1000); // s
}

/** Summary tables: UTC to the minute (`2026-12-12 06:49Z`). */
export function fmtMinute(v) {
  const d = toDate(v);
  if (!d || Number.isNaN(d.getTime())) return '—';
  return `${d.toISOString().slice(0, 16).replace('T', ' ')}Z`;
}

/** Detail pages: full ISO UTC. */
export function fmtExact(v) {
  const d = toDate(v);
  if (!d || Number.isNaN(d.getTime())) return '—';
  return d.toISOString();
}
