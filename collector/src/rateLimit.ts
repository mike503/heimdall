import type { Env } from './env';

const DEFAULT_LIMIT = 5;
const WINDOW_US = 60_000_000; // 1 minute in microseconds

/** Returns true if the check is over the ping rate limit (default 5/min). */
export async function isRateLimited(
  env: Env,
  checkId: string,
  nowUs: number,
  limit = DEFAULT_LIMIT,
): Promise<boolean> {
  const since = nowUs - WINDOW_US;
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM pings WHERE check_id = ? AND received_at > ?`,
  )
    .bind(checkId, since)
    .first<{ n: number }>();
  return (row?.n ?? 0) >= limit;
}

export { DEFAULT_LIMIT, WINDOW_US };
