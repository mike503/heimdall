import type { Env } from './env';

/** Per check and host; high enough to drain an offline spool quickly. */
export const DEFAULT_LIMIT = 30;
export const WINDOW_US = 60_000_000; // 1 minute in microseconds

export async function isRateLimited(
  env: Env,
  checkId: string,
  host: string,
  nowUs: number,
  limit = DEFAULT_LIMIT,
): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM pings WHERE check_id = ? AND received_at > ? AND host = ?`,
  )
    .bind(checkId, nowUs - WINDOW_US, host)
    .first<{ n: number }>();
  return (row?.n ?? 0) >= limit;
}
