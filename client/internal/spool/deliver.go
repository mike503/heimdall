package spool

import (
	"fmt"
	"time"

	"github.com/mike503/heimdall/internal/ping"
)

// flushBudget bounds how long a live ping waits behind the backlog.
const flushBudget = 30 * time.Second

// DeliverResult describes a send attempt.
type DeliverResult struct {
	Response *ping.Response
	Spooled  bool
	Flushed  int
	Dropped  int
}

// Deliver flushes the backlog, then sends ev with about a minute of retries.
// Transient and auth failures are spooled; other rejections are returned.
func Deliver(client *ping.Client, ev ping.Event, spoolDir string) (DeliverResult, error) {
	var out DeliverResult
	stamp(&ev)
	if spoolDir != "" {
		// A backlog problem must not stop the live ping.
		fr, _ := Flush(client, spoolDir, flushBudget)
		out.Flushed, out.Dropped = fr.Sent, fr.Dropped
		if fr.Stale {
			ping.SetMeta(&ev, "spool", "stale")
		}
	}
	res, err := client.SendWithRetry(ev)
	return finish(out, res, err, ev, spoolDir)
}

// DeliverOnce makes a single attempt, spooling on failure. It is for pings that
// must not hold anything up.
func DeliverOnce(client *ping.Client, ev ping.Event, spoolDir string) (DeliverResult, error) {
	stamp(&ev)
	res, err := client.Send(ev)
	return finish(DeliverResult{}, res, err, ev, spoolDir)
}

// stamp fixes the event time now, so a spooled ping keeps the time it happened.
func stamp(ev *ping.Event) {
	if ev.Timestamp == 0 {
		ev.Timestamp = time.Now().UnixMicro()
	}
}

func finish(out DeliverResult, res *ping.Response, err error, ev ping.Event, spoolDir string) (DeliverResult, error) {
	if err == nil {
		out.Response = res
		return out, nil
	}
	if spoolDir == "" || (ping.IsPermanent(err) && !ping.IsAuth(err)) {
		return out, err
	}
	if qerr := Enqueue(spoolDir, ev); qerr != nil {
		return out, fmt.Errorf("%w (also failed to spool: %v)", err, qerr)
	}
	out.Spooled = true
	return out, fmt.Errorf("spooled for later: %w", err)
}
