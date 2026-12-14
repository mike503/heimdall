/** Cloudflare bindings and secrets for the Heimdall worker. */
export interface Env {
  DB: D1Database;
  BUNDLES: R2Bucket;

  ADMIN_TOKEN?: string;
  /** Resend API key for email alerts. */
  ALERT_EMAIL_API_KEY?: string;
  ALERT_EMAIL_FROM?: string;
  ALERT_EMAIL_TO?: string;
  /** ntfy (or compatible) POST URL for push alerts. */
  ALERT_PUSH_URL?: string;
  /** Optional link included in alert bodies. */
  DASHBOARD_URL?: string;
  /** Optional external watchdog (Healthchecks-compatible). Empty = disabled. */
  HEARTBEAT_URL?: string;
  BUNDLE_MAX_BYTES?: string;
}
