// Package run wraps a subprocess with start/end pings.
package run

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/mike503/heimdall/internal/bundle"
	"github.com/mike503/heimdall/internal/config"
	"github.com/mike503/heimdall/internal/lock"
	"github.com/mike503/heimdall/internal/nonce"
	"github.com/mike503/heimdall/internal/ping"
	"github.com/mike503/heimdall/internal/spool"
)

// Options for a wrapped run.
type Options struct {
	Check     string
	WarnCodes map[int]struct{}
	Timeout   time.Duration
	Summary   string
	Args      []string
	Verbose   bool
	// Bundle forces / skips age upload (empty = auto when AgeRecipient set).
	Bundle string // "auto" | "always" | "never"
}

// Execute sends start, runs the command, then sends end with outcome.
func Execute(cfg *config.Config, opts Options) int {
	stateDir, err := lock.StateDir()
	if err != nil {
		fmt.Fprintf(os.Stderr, "heimdall: state dir: %v\n", err)
		return 1
	}
	hold, err := lock.TryAcquire(lock.Path(stateDir, cfg.Host, opts.Check))
	if err != nil {
		fmt.Fprintf(os.Stderr, "heimdall: %v\n", err)
		return 1
	}
	defer hold.Release()

	n, err := nonce.New()
	if err != nil {
		fmt.Fprintf(os.Stderr, "heimdall: nonce: %v\n", err)
		return 1
	}

	spoolDir, err := spool.Dir(cfg.SpoolDir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "heimdall: spool: %v\n", err)
		return 1
	}
	client := &ping.Client{Endpoint: cfg.Endpoint, Token: cfg.Token}

	wantBundle := shouldBundle(opts.Bundle, cfg.AgeRecipient)
	var runDir string
	if wantBundle {
		runDir = filepath.Join(stateDir, "runs", cfg.Host, opts.Check, n)
		if err := os.MkdirAll(runDir, 0o700); err != nil {
			fmt.Fprintf(os.Stderr, "heimdall: run dir: %v\n", err)
			wantBundle = false
		}
	}

	startEv := ping.Event{
		Check: opts.Check,
		Host:  cfg.Host,
		Nonce: n,
		Phase: "start",
	}
	if dr, err := spool.Deliver(client, startEv, spoolDir); err != nil {
		if dr.Spooled {
			fmt.Fprintf(os.Stderr, "heimdall: start ping spooled: %v (host=%s)\n", err, cfg.Host)
		} else {
			fmt.Fprintf(os.Stderr, "heimdall: start ping: %v (host=%s)\n", err, cfg.Host)
		}
	} else if opts.Verbose && dr.Flushed > 0 {
		fmt.Fprintf(os.Stderr, "heimdall: flushed %d spooled ping(s)\n", dr.Flushed)
	}

	startedAt := time.Now().UnixMicro()
	exitCode, runErr := runCmd(opts.Args, opts.Timeout, runDir)
	endedAt := time.Now().UnixMicro()

	outcome := "success"
	if _, warn := opts.WarnCodes[exitCode]; warn {
		outcome = "warn"
	} else if exitCode != 0 || runErr != nil {
		outcome = "error"
	}
	summary := opts.Summary
	if runErr != nil && summary == "" {
		summary = runErr.Error()
	}

	uploadStatus := "skipped"
	if wantBundle && runDir != "" {
		uploadStatus = uploadBundle(cfg, opts, runDir, n, outcome, exitCode, summary, startedAt, endedAt)
	}

	res := exitCode
	endEv := ping.Event{
		Check:   opts.Check,
		Host:    cfg.Host,
		Nonce:   n,
		Phase:   "end",
		Outcome: outcome,
		Result:  &res,
		Summary: summary,
	}
	if uploadStatus != "skipped" {
		ping.SetMeta(&endEv, "upload", uploadStatus)
	}
	if dr, err := spool.Deliver(client, endEv, spoolDir); err != nil {
		if dr.Spooled {
			fmt.Fprintf(os.Stderr, "heimdall: end ping spooled: %v (host=%s)\n", err, cfg.Host)
		} else {
			fmt.Fprintf(os.Stderr, "heimdall: end ping: %v (host=%s)\n", err, cfg.Host)
		}
	}
	return exitCode
}

func shouldBundle(mode, recipient string) bool {
	switch strings.ToLower(strings.TrimSpace(mode)) {
	case "never", "no", "0", "false":
		return false
	case "always", "yes", "1", "true":
		return recipient != ""
	default: // auto
		return recipient != ""
	}
}

func uploadBundle(
	cfg *config.Config,
	opts Options,
	runDir, n, outcome string,
	exitCode int,
	summary string,
	startedAt, endedAt int64,
) string {
	res := exitCode
	man := bundle.Manifest{
		Check:     opts.Check,
		Host:      cfg.Host,
		Nonce:     n,
		RunID:     bundle.RunID(cfg.Host, n),
		StartedAt: startedAt,
		EndedAt:   endedAt,
		Outcome:   outcome,
		Result:    &res,
		Summary:   summary,
		Version:   1,
	}
	raw, _ := json.MarshalIndent(man, "", "  ")
	_ = os.WriteFile(filepath.Join(runDir, "manifest.json"), raw, 0o600)

	digest, err := bundle.PackAndUpload(cfg, bundle.Options{
		Dir:     runDir,
		Check:   opts.Check,
		Host:    cfg.Host,
		Nonce:   n,
		Outcome: outcome,
		Result:  &res,
		Summary: summary,
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "heimdall: bundle upload: %v\n", err)
		return "failed"
	}
	if opts.Verbose {
		fmt.Fprintf(os.Stderr, "heimdall: bundle uploaded sha256=%s\n", digest)
	}
	// Best-effort cleanup of local plaintext run dir after successful upload.
	_ = os.RemoveAll(runDir)
	return "ok"
}

func runCmd(args []string, timeout time.Duration, runDir string) (int, error) {
	if len(args) == 0 {
		return 1, fmt.Errorf("no command")
	}
	cmd := exec.Command(args[0], args[1:]...)
	cmd.Stdin = os.Stdin

	if runDir != "" {
		f, err := os.OpenFile(filepath.Join(runDir, "run.log"), os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
		if err != nil {
			return 1, err
		}
		defer f.Close()
		cmd.Stdout = io.MultiWriter(os.Stdout, f)
		cmd.Stderr = io.MultiWriter(os.Stderr, f)
	} else {
		cmd.Stdout = os.Stdout
		cmd.Stderr = os.Stderr
	}

	if err := cmd.Start(); err != nil {
		return 127, err
	}

	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()

	if timeout <= 0 {
		timeout = 6 * time.Hour
	}
	select {
	case err := <-done:
		return exitCode(err), errIfNonExit(err)
	case <-time.After(timeout):
		_ = cmd.Process.Kill()
		<-done
		return 124, fmt.Errorf("timeout after %s", timeout)
	}
}

func exitCode(err error) int {
	if err == nil {
		return 0
	}
	if ee, ok := err.(*exec.ExitError); ok {
		if status, ok := ee.Sys().(syscall.WaitStatus); ok {
			return status.ExitStatus()
		}
		return ee.ExitCode()
	}
	return 1
}

func errIfNonExit(err error) error {
	if err == nil {
		return nil
	}
	if _, ok := err.(*exec.ExitError); ok {
		return nil
	}
	return err
}

// ParseWarnCodes parses "1,24" into a set.
func ParseWarnCodes(s string) map[int]struct{} {
	out := map[int]struct{}{}
	for _, p := range strings.Split(s, ",") {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		n, err := strconv.Atoi(p)
		if err == nil {
			out[n] = struct{}{}
		}
	}
	return out
}

// ParseTimeout parses durations like 6h, 30m.
func ParseTimeout(s string) (time.Duration, error) {
	if s == "" {
		return 6 * time.Hour, nil
	}
	return time.ParseDuration(s)
}
