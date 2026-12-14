# Heimdall client

Static Go binary: wrap a command, `POST /ping` JSON events, upload `age`-encrypted run logs.

## Build

```bash
make build          # bin/heimdall
make smoke          # version + help
make dist-all       # dist/heimdall-client-<ver>-<os>-<arch>[.exe]
```

## Configure

```bash
cp config.example.env ~/.config/heimdall/config.env
chmod 600 ~/.config/heimdall/config.env
# set HEIMDALL_ENDPOINT and HEIMDALL_TOKEN
# HEIMDALL_HOST is optional (auto-detected); override with --host
```

Or export the same variables. Host label order: `--host` → `HEIMDALL_HOST` → detected hostname.

If the Worker token is bound to a host (e.g. `laptop`), send that same label or mint a token for your real hostname.

## Commands

Host-only — no admin. Checks and tokens are managed in the **home dashboard**.

```
heimdall run --check <slug> [--warn-codes 1,24] [--timeout 6h] -- <command>...
heimdall ping start --check <slug>
heimdall ping end --check <slug> --nonce <v7> --outcome success|warn|error [--result N]
heimdall doctor
heimdall bundle --dir <run-dir> --check <slug> --nonce <v7>
```

`ping start` prints the generated UUID v7 nonce on stdout — reuse it for `end`.

### How `run` behaves

- **Your command starts immediately.** The `start` ping is sent alongside it.
- **Monitoring never blocks the job.** With a broken config or unwritable state directory it warns
  and runs the command anyway; the exit code is always the command's own.
- **One at a time:** a second `run` of the same check on the same host exits 1.
- **Timeouts and signals** reach the whole process tree (on Unix, when not attached to a terminal):
  `SIGTERM`, then `SIGKILL`. A timeout exits 124, a signal `128+n`.
- **Offline:** undelivered pings queue under `~/.local/state/heimdall/spool`
  (`$HEIMDALL_SPOOL`, `$HEIMDALL_STATE`) and go out later.

### Run logs

With `HEIMDALL_AGE_RECIPIENT` set, output is captured, encrypted and uploaded after the `end` ping
(`--bundle never` to skip). Very long output keeps the first 4 MiB and last 16 MiB. A failed upload
is queued **encrypted** and retried later; the plaintext is always removed.

Jobs can add files to their bundle by writing into `$HEIMDALL_RUN_DIR`:

```bash
heimdall run --check backup -- sh -c 'backup.sh && cp stats.json "$HEIMDALL_RUN_DIR/"'
```

## Examples

### Wrap one command (or a small script)

`run` generates the nonce, sends `start`, runs the process, then sends `end` from the exit code (`0` → success, codes in `--warn-codes` → warn, else error):

```bash
heimdall run --check dummy1 -- ls

heimdall run --check nightly-backup --warn-codes 1 -- /usr/local/bin/backup.sh

heimdall run --check dummy1 -- sh -c '
  step_one
  step_two
'
```

### Manual start / end around a block of commands

Use this when the shell session (or cron script) *is* the unit of work:

```bash
NONCE=$(heimdall ping start --check dummy1) || exit 1

set +e
step_one
step_two
rc=$?
set -e

if [ "$rc" -eq 0 ]; then
  outcome=success
elif [ "$rc" -eq 1 ]; then
  outcome=warn    # only if exit 1 means "warnings" for this job
else
  outcome=error
fi

heimdall ping end --check dummy1 --nonce "$NONCE" \
  --outcome "$outcome" --result "$rc" --summary "finished"
exit "$rc"
```

Wire format: [docs/protocol.md](../docs/protocol.md). More copy-paste recipes: [docs/examples.md](../docs/examples.md).
