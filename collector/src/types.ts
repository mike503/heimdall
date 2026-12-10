export type Phase = 'start' | 'end';
export type Outcome = 'success' | 'warn' | 'error';
export type CheckStatus = 'new' | 'up' | 'started' | 'down' | 'paused';

/** POST /ping JSON body (schema version 1). */
export interface PingRequest {
  version: number;
  check: string;
  host: string;
  timestamp: number; // unix microseconds (client clock for this ping)
  nonce: string; // UUID v7, frozen for the whole run
  phase: Phase;
  outcome?: Outcome;
  result?: number;
  summary?: string;
  meta?: Record<string, string | number | boolean | null>;
}

export function runKey(host: string, nonce: string): string {
  return `${host}-${nonce}`;
}
