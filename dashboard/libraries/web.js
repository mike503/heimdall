/** Express helpers. */

/** Express 4 ignores rejected promises; without this they end the process. */
export function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

export function securityHeaders(_req, res, next) {
  res.set({
    'Content-Security-Policy':
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
      "base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
  });
  next();
}

/**
 * Refuse cross-site changes. The dashboard relies on a proxy for login, so a
 * signed-in browser must not be steerable by another site.
 */
export function sameOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const site = req.get('sec-fetch-site');
  const origin = req.get('origin');
  let allowed = true;
  if (site) {
    allowed = site === 'same-origin' || site === 'none';
  } else if (origin) {
    allowed = URL.canParse(origin) && new URL(origin).host === req.get('host');
  }
  if (allowed) return next();
  res.status(403).json({ ok: false, error: 'cross_site_request' });
}
