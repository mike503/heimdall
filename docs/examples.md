# Usage examples

Client binary: build with `cd client && make build` (or install to `PATH`).  
Config: `HEIMDALL_ENDPOINT` + `HEIMDALL_TOKEN` (see `client/config.example.env`). Host auto-detects unless `HEIMDALL_HOST` / `--host` is set.

## `heimdall run` — wrap a command

```bash
heimdall run --check dummy1 -- ls

heimdall run --check nightly-backup --warn-codes 1 --timeout 6h -- \
  /usr/local/bin/backup.sh

# several steps as one run
heimdall run --check dummy1 -- sh -c '
  step_one
  step_two
'
```

Outcome mapping: exit `0` → `success`; exit codes listed in `--warn-codes` → `warn`; anything else → `error`.

## Manual `ping start` / `ping end`

`start` prints a UUID v7 nonce on stdout. Reuse it for `end` so both pings share the same run thread `(host, nonce)`.

```bash
NONCE=$(heimdall ping start --check dummy1) || exit 1

set +e
# … your commands …
step_one
step_two
rc=$?
set -e

if [ "$rc" -eq 0 ]; then
  outcome=success
elif [ "$rc" -eq 1 ]; then
  outcome=warn
else
  outcome=error
fi

heimdall ping end --check dummy1 --nonce "$NONCE" \
  --outcome "$outcome" --result "$rc" --summary "finished"
exit "$rc"
```

Minimal happy path:

```bash
NONCE=$(heimdall ping start --check dummy1)
# … work …
heimdall ping end --check dummy1 --nonce "$NONCE" --outcome success --result 0
```

## curl (same protocol)

```bash
BASE=https://ping.example.com   # Cloudflare collector
TOKEN=…   # host bearer
NONCE=$(uuidgen | tr '[:upper:]' '[:lower:]')   # prefer UUID v7 from the Go client
HOST=$(hostname -s | tr '[:upper:]' '[:lower:]')
TS=$(date +%s)000000

curl -fsS "$BASE/ping" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"version\":1,\"check\":\"dummy1\",\"host\":\"$HOST\",\"timestamp\":$TS,\"nonce\":\"$NONCE\",\"phase\":\"start\"}"

# … work …

TS=$(date +%s)000000
curl -fsS "$BASE/ping" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"version\":1,\"check\":\"dummy1\",\"host\":\"$HOST\",\"timestamp\":$TS,\"nonce\":\"$NONCE\",\"phase\":\"end\",\"outcome\":\"success\",\"result\":0}"
```

See [protocol.md](./protocol.md) for the full JSON schema.
