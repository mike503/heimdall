package spool

import (
	"fmt"

	"github.com/mike503/heimdall/internal/ping"
)

// DeliverResult describes a reliable send attempt.
type DeliverResult struct {
	Response *ping.Response
	Spooled  bool
	Flushed  int
	Stale    bool
}

// Deliver flushes the offline spool, retries the live ping (~1m), and spools on
// transient failure. Permanent API errors are returned without spooling.
// When the spool was stale (>24h), meta.spool=stale is attached to the live ping.
func Deliver(client *ping.Client, ev ping.Event, spoolDir string) (DeliverResult, error) {
	var out DeliverResult
	if spoolDir != "" {
		fr, err := Flush(client, spoolDir)
		if err != nil {
			return out, fmt.Errorf("spool flush: %w", err)
		}
		out.Flushed = fr.Sent
		out.Stale = fr.Stale
		if fr.Stale {
			ping.SetMeta(&ev, "spool", "stale")
		}
	}

	res, err := client.SendWithRetry(ev)
	if err == nil {
		out.Response = res
		return out, nil
	}
	if ping.IsPermanent(err) {
		return out, err
	}
	if spoolDir == "" {
		return out, err
	}
	if qerr := Enqueue(spoolDir, ev); qerr != nil {
		return out, fmt.Errorf("%w (also failed to spool: %v)", err, qerr)
	}
	out.Spooled = true
	return out, fmt.Errorf("spooled after send failure: %w", err)
}
