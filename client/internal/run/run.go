// Package run wraps a subprocess with start/end pings.
//
// The job comes first: monitoring problems are reported on stderr but never stop
// the command from running or change its exit code.
package run

import (
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/mike503/heimdall/internal/bundle"
	"github.com/mike503/heimdall/internal/config"
	"github.com/mike503/heimdall/internal/lock"
	"github.com/mike503/heimdall/internal/nonce"
	"github.com/mike503/heimdall/internal/paths"
	"github.com/mike503/heimdall/internal/ping"
	"github.com/mike503/heimdall/internal/spool"
)

// DefaultTimeout applies when --timeout is not given.
const DefaultTimeout = 6 * time.Hour

// startTimeout bounds the start ping, which is sent while the job runs.
const startTimeout = 10 * time.Second

// Options for a wrapped run.
type Options struct {
	Check     string
	WarnCodes map[int]struct{}
	Timeout   time.Duration
	Summary   string
	Args      []string
	Verbose   bool
	Bundle    string // "auto" (bundle when a recipient is set) or "never"
}

func warn(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "heimdall: "+format+"\n", args...)
}

// Passthrough runs the command with no monitoring, for when heimdall itself
// cannot be configured.
func Passthrough(args []string, timeout time.Duration) int {
	res := runCmd(args, timeout, "")
	if res.err != nil {
		warn("%v", res.err)
	}
	return res.code
}

// Execute sends start, runs the command, then sends end with the outcome and
// uploads the run log.
func Execute(cfg *config.Config, opts Options) int {
	stateDir, err := paths.StateDir()
	if err != nil {
		warn("no state dir, running without lock or log capture: %v", err)
	} else {
		hold, err := lock.TryAcquire(lock.Path(stateDir, cfg.Host, opts.Check))
		switch {
		case errors.Is(err, lock.ErrHeld):
			warn("%v", err)
			return 1
		case err != nil:
			warn("running without overlap lock: %v", err)
		default:
			defer hold.Release()
		}
	}

	n, err := nonce.New()
	if err != nil {
		warn("nonce: %v (running unmonitored)", err)
		return Passthrough(opts.Args, opts.Timeout)
	}
	spoolDir, err := paths.SpoolDir(cfg.SpoolDir)
	if err != nil {
		warn("no spool: %v", err)
	}

	var runDir string
	if shouldBundle(opts.Bundle, cfg.AgeRecipient) && stateDir != "" {
		runDir = filepath.Join(stateDir, "runs", cfg.Host, opts.Check, n)
		if err := os.MkdirAll(runDir, 0o700); err != nil {
			warn("run dir: %v", err)
			runDir = ""
		} else {
			defer os.RemoveAll(runDir) // also covers early returns
		}
	}

	client := &ping.Client{Endpoint: cfg.Endpoint, Token: cfg.Token}
	starter := *client
	starter.HTTPClient = &http.Client{Timeout: startTimeout}
	startEv := ping.Event{
		Check: opts.Check, Host: cfg.Host, Nonce: n, Phase: "start",
		Timestamp: time.Now().UnixMicro(),
	}
	started := make(chan error, 1)
	go func() {
		_, err := spool.DeliverOnce(&starter, startEv, spoolDir)
		started <- err
	}()

	startedAt := startEv.Timestamp
	res := runCmd(opts.Args, opts.Timeout, runDir)
	endedAt := time.Now().UnixMicro()

	if err := <-started; err != nil {
		warn("start ping: %v (host=%s)", err, cfg.Host)
	}

	outcome := outcomeFor(res, opts.WarnCodes)
	summary := opts.Summary
	if res.err != nil && summary == "" {
		summary = res.err.Error()
	}
	code := res.code
	var outbox string
	if runDir != "" {
		b := bundle.Options{
			Dir: runDir, Check: opts.Check, Host: cfg.Host, Nonce: n,
			StartedAt: startedAt, EndedAt: endedAt,
			Outcome: outcome, Result: &code, Summary: summary,
		}
		outbox = sealLog(cfg, b, spoolDir)
		if err := os.RemoveAll(runDir); err != nil {
			warn("removing run dir: %v", err)
		}
	}

	endEv := ping.Event{
		Check: opts.Check, Host: cfg.Host, Nonce: n, Phase: "end",
		Outcome: outcome, Result: &code, Summary: summary, Timestamp: endedAt,
	}
	// When being stopped there is no time to retry: try once, then spool.
	deliver := spool.Deliver
	if res.interrupted {
		deliver = spool.DeliverOnce
	}
	if dr, err := deliver(client, endEv, spoolDir); err != nil {
		warn("end ping: %v (host=%s)", err, cfg.Host)
	} else if opts.Verbose && dr.Flushed > 0 {
		warn("flushed %d spooled ping(s)", dr.Flushed)
	}

	if outbox != "" && !res.interrupted {
		sent, left, err := bundle.FlushOutbox(cfg, outbox)
		switch {
		case err != nil:
			warn("bundle outbox: %v", err)
		case left > 0:
			warn("%d bundle(s) queued for a later run", left)
		case opts.Verbose:
			warn("uploaded %d bundle(s)", sent)
		}
	}
	return res.code
}

// sealLog encrypts the run into the outbox and returns it. Without a spool
// directory it uploads at once and returns "".
func sealLog(cfg *config.Config, b bundle.Options, spoolDir string) string {
	if spoolDir == "" {
		if _, err := bundle.PackAndUpload(cfg, b); err != nil {
			warn("bundle upload: %v", err)
		}
		return ""
	}
	outbox := filepath.Join(spoolDir, "bundles")
	if err := bundle.Stage(cfg, b, outbox); err != nil {
		warn("bundle: %v", err)
		return ""
	}
	return outbox
}

func outcomeFor(res result, warnCodes map[int]struct{}) string {
	if _, ok := warnCodes[res.code]; ok && res.err == nil {
		return "warn"
	}
	if res.code != 0 || res.err != nil {
		return "error"
	}
	return "success"
}

func shouldBundle(mode, recipient string) bool {
	return mode != "never" && recipient != ""
}

// ParseWarnCodes parses "1,24" into a set.
func ParseWarnCodes(s string) (map[int]struct{}, error) {
	out := map[int]struct{}{}
	for _, p := range strings.Split(s, ",") {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		n, err := strconv.Atoi(p)
		if err != nil {
			return nil, fmt.Errorf("bad exit code %q", p)
		}
		out[n] = struct{}{}
	}
	return out, nil
}

// ParseTimeout parses durations like 6h, 30m.
func ParseTimeout(s string) (time.Duration, error) {
	if s == "" {
		return DefaultTimeout, nil
	}
	return time.ParseDuration(s)
}
