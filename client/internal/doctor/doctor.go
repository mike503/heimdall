// Package doctor verifies endpoint reachability, token auth, clock skew, and age recipient.
package doctor

import (
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"filippo.io/age"

	"github.com/mike503/heimdall/internal/bundle"
	"github.com/mike503/heimdall/internal/config"
	"github.com/mike503/heimdall/internal/paths"
	"github.com/mike503/heimdall/internal/ping"
	"github.com/mike503/heimdall/internal/spool"
)

const skewWarn = 30 * time.Second

// Result is one doctor check line.
type Result struct {
	Name    string
	OK      bool
	Message string
}

// Run probes config, connectivity, auth, clock skew, spool, and age recipient.
// Returns process exit code (0 all ok, 1 problems).
func Run(cfg *config.Config, verbose bool) int {
	results := []Result{}

	results = append(results, checkConfig(cfg))
	results = append(results, checkEndpoint(cfg)...)
	results = append(results, checkSpool(cfg))
	results = append(results, checkAge(cfg))

	failed := 0
	for _, r := range results {
		mark := "ok"
		if !r.OK {
			mark = "FAIL"
			failed++
		}
		fmt.Printf("%-14s %-4s %s\n", r.Name, mark, r.Message)
	}
	if failed > 0 {
		fmt.Fprintf(os.Stderr, "heimdall doctor: %d check(s) failed\n", failed)
		return 1
	}
	if verbose {
		fmt.Fprintf(os.Stderr, "heimdall doctor: all checks passed (host=%s)\n", cfg.Host)
	}
	return 0
}

func checkConfig(cfg *config.Config) Result {
	if cfg.Endpoint == "" || cfg.Token == "" || cfg.Host == "" {
		return Result{"config", false, "missing endpoint, token, or host"}
	}
	return Result{"config", true, fmt.Sprintf("host=%s endpoint=%s", cfg.Host, cfg.Endpoint)}
}

func checkEndpoint(cfg *config.Config) []Result {
	client := &http.Client{Timeout: 15 * time.Second}
	base := strings.TrimRight(cfg.Endpoint, "/")

	req, err := http.NewRequest(http.MethodGet, base+"/", nil)
	if err != nil {
		return []Result{{"connect", false, err.Error()}}
	}
	res, err := client.Do(req)
	if err != nil {
		return []Result{{"connect", false, err.Error()}}
	}
	body, _ := io.ReadAll(io.LimitReader(res.Body, 64))
	_ = res.Body.Close()
	if res.StatusCode != 200 || !strings.Contains(string(body), "heimdall") {
		return []Result{{"connect", false, fmt.Sprintf("unexpected root response HTTP %d", res.StatusCode)}}
	}

	skew := Result{"clock", true, "skew unknown (no Date header)"}
	if dh := res.Header.Get("Date"); dh != "" {
		if t, err := http.ParseTime(dh); err == nil {
			delta := time.Since(t)
			if delta < 0 {
				delta = -delta
			}
			if delta > skewWarn {
				skew = Result{"clock", false, fmt.Sprintf("skew %s (limit %s)", delta.Round(time.Second), skewWarn)}
			} else {
				skew = Result{"clock", true, fmt.Sprintf("skew %s", delta.Round(time.Millisecond))}
			}
		}
	}

	// Auth probe: invalid nonce should yield 400 invalid_nonce if the host token is accepted.
	pc := &ping.Client{Endpoint: cfg.Endpoint, Token: cfg.Token, HTTPClient: client}
	_, err = pc.Send(ping.Event{
		Check: "doctor-probe",
		Host:  cfg.Host,
		Nonce: "not-a-valid-uuid-v7-000000000000",
		Phase: "start",
	})
	auth := Result{"auth", false, "unexpected response"}
	if err != nil {
		msg := err.Error()
		switch {
		case strings.Contains(msg, "invalid_nonce") || strings.Contains(msg, "invalid_check") || strings.Contains(msg, "unknown_check"):
			auth = Result{"auth", true, "host token accepted"}
		case strings.Contains(msg, "unauthorized") || strings.Contains(msg, "forbidden") || strings.Contains(msg, "HTTP 401") || strings.Contains(msg, "HTTP 403"):
			auth = Result{"auth", false, "token rejected"}
		case strings.Contains(msg, "host_mismatch"):
			auth = Result{"auth", false, fmt.Sprintf("host_mismatch for host=%s (token bound to another host)", cfg.Host)}
		default:
			auth = Result{"auth", false, msg}
		}
	} else {
		auth = Result{"auth", false, "probe unexpectedly succeeded"}
	}

	return []Result{
		{"connect", true, "GET / ok"},
		skew,
		auth,
	}
}

func checkSpool(cfg *config.Config) Result {
	dir, err := paths.SpoolDir(cfg.SpoolDir)
	if err != nil {
		return Result{"spool", false, err.Error()}
	}
	client := &ping.Client{Endpoint: cfg.Endpoint, Token: cfg.Token}
	fr, err := spool.Flush(client, dir, time.Minute)
	if err != nil {
		return Result{"spool", false, err.Error()}
	}
	sent, waiting, err := bundle.FlushOutbox(cfg, filepath.Join(dir, "bundles"))
	if err != nil {
		return Result{"spool", false, err.Error()}
	}
	msg := fmt.Sprintf("dir=%s pings: sent=%d left=%d dropped=%d; bundles: sent=%d left=%d",
		dir, fr.Sent, fr.Left, fr.Dropped, sent, waiting)
	if fr.Stale {
		return Result{"spool", false, msg + " (had pings older than 24h)"}
	}
	return Result{"spool", fr.Left == 0 && fr.Dropped == 0 && waiting == 0, msg}
}

func checkAge(cfg *config.Config) Result {
	r := strings.TrimSpace(cfg.AgeRecipient)
	if r == "" {
		return Result{"age", true, "HEIMDALL_AGE_RECIPIENT unset (bundles disabled)"}
	}
	if _, err := age.ParseX25519Recipient(r); err != nil {
		return Result{"age", false, err.Error()}
	}
	return Result{"age", true, "recipient ok"}
}
