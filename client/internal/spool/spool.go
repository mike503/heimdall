// Package spool stores offline pings and flushes them when the collector is reachable.
package spool

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/mike503/heimdall/internal/ping"
)

const staleAfter = 24 * time.Hour

// Entry is one queued ping on disk.
type Entry struct {
	EnqueuedAt time.Time  `json:"enqueued_at"`
	Event      ping.Event `json:"event"`
}

// Dir resolves the spool directory (explicit, env, or default state dir).
func Dir(explicit string) (string, error) {
	if explicit != "" {
		return explicit, nil
	}
	if v := os.Getenv("HEIMDALL_SPOOL"); v != "" {
		return v, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	// Prefer XDG state on Unix; LocalAppData on Windows when set.
	if state := os.Getenv("XDG_STATE_HOME"); state != "" {
		return filepath.Join(state, "heimdall", "spool"), nil
	}
	if local := os.Getenv("LOCALAPPDATA"); local != "" {
		return filepath.Join(local, "heimdall", "spool"), nil
	}
	return filepath.Join(home, ".local", "state", "heimdall", "spool"), nil
}

// Enqueue writes a ping that could not be delivered.
func Enqueue(dir string, ev ping.Event) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	ent := Entry{EnqueuedAt: time.Now().UTC(), Event: ev}
	raw, err := json.MarshalIndent(ent, "", "  ")
	if err != nil {
		return err
	}
	name := fmt.Sprintf("%d-%s-%s.json", ent.EnqueuedAt.UnixNano(), sanitize(ev.Phase), sanitize(ev.Nonce))
	tmp := filepath.Join(dir, "."+name+".tmp")
	path := filepath.Join(dir, name)
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// HasStale reports whether any spooled entry is older than 24h.
func HasStale(dir string) (bool, error) {
	ents, err := list(dir)
	if err != nil {
		return false, err
	}
	cutoff := time.Now().Add(-staleAfter)
	for _, e := range ents {
		if e.EnqueuedAt.Before(cutoff) {
			return true, nil
		}
	}
	return false, nil
}

// FlushResult summarizes a flush attempt.
type FlushResult struct {
	Sent   int
	Failed int
	Left   int
	Stale  bool
}

// Flush sends queued pings oldest-first. Permanent errors drop the entry;
// transient failures leave it for later. Stale means something older than 24h
// was present (sent or still queued).
func Flush(client *ping.Client, dir string) (FlushResult, error) {
	var out FlushResult
	ents, err := list(dir)
	if err != nil {
		return out, err
	}
	cutoff := time.Now().Add(-staleAfter)
	for _, e := range ents {
		if e.EnqueuedAt.Before(cutoff) {
			out.Stale = true
			if e.Event.Meta == nil {
				e.Event.Meta = map[string]interface{}{}
			}
			e.Event.Meta["spool"] = "stale"
		}
		if _, err := client.Send(e.Event); err != nil {
			if ping.IsPermanent(err) {
				_ = os.Remove(e.path)
				out.Failed++
				continue
			}
			out.Left++
			// Stop on first transient failure to preserve order loosely.
			remaining, _ := list(dir)
			out.Left = len(remaining)
			return out, nil
		}
		_ = os.Remove(e.path)
		out.Sent++
	}
	remaining, _ := list(dir)
	out.Left = len(remaining)
	if out.Left > 0 {
		stale, _ := HasStale(dir)
		out.Stale = out.Stale || stale
	}
	return out, nil
}

type diskEntry struct {
	Entry
	path string
}

func list(dir string) ([]diskEntry, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	var out []diskEntry
	for _, de := range entries {
		if de.IsDir() || !strings.HasSuffix(de.Name(), ".json") || strings.HasPrefix(de.Name(), ".") {
			continue
		}
		path := filepath.Join(dir, de.Name())
		raw, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		var e Entry
		if err := json.Unmarshal(raw, &e); err != nil {
			continue
		}
		out = append(out, diskEntry{Entry: e, path: path})
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].EnqueuedAt.Before(out[j].EnqueuedAt)
	})
	return out, nil
}

func sanitize(s string) string {
	s = strings.Map(func(r rune) rune {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '-':
			return r
		default:
			return '-'
		}
	}, s)
	if len(s) > 36 {
		return s[:36]
	}
	if s == "" {
		return "x"
	}
	return s
}
