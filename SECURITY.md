# Security

## Reporting

Please report vulnerabilities privately through GitHub's **Report a vulnerability** button on the
Security tab, not in a public issue.

## Trust boundaries

| Component | Holds | Compromise means |
|-----------|-------|------------------|
| Job host | Host token, `age` public key | Fake or missing pings and logs for that host. Cannot read other logs. |
| Collector | Hashed tokens, ciphertext, admin secret | Monitoring can be altered. Logs stay encrypted. |
| Dashboard | Collector/admin tokens, `age` private key, plaintext logs | Full compromise. Protect it accordingly. |

## Deployment requirements

- The dashboard has no authentication. Do not expose it without an authenticating proxy.
- Keep the `age` private key off job hosts and back it up offline.
- Give each host its own token, and the puller a `collector` token rather than the admin secret.
