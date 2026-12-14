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

// FlushResult summarizes a flush attempt.
type FlushResult struct {
	Sent    int
	Dropped int // rejected for good by the collector
	Left    int
	Stale   bool // something older than 24h was queued
}

// Flush sends queued pings oldest first until the backlog is empty, the budget
// runs out or a send fails. Entries the collector can never accept are dropped;
// auth failures keep them.
func Flush(client *ping.Client, dir string, budget time.Duration) (FlushResult, error) {
	var out FlushResult
	ents, err := list(dir)
	if err != nil {
		return out, err
	}
	cutoff := time.Now().Add(-staleAfter)
	deadline := time.Now().Add(budget)
	out.Left = len(ents)
	for _, e := range ents {
		if e.EnqueuedAt.Before(cutoff) {
			out.Stale = true
			ping.SetMeta(&e.Event, "spool", "stale")
		}
		if time.Now().After(deadline) {
			break
		}
		if _, err := client.Send(e.Event); err != nil {
			if !ping.IsPermanent(err) || ping.IsAuth(err) {
				break
			}
			fmt.Fprintf(os.Stderr, "heimdall: dropping queued %s ping for %s: %v\n", e.Event.Phase, e.Event.Check, err)
			out.Dropped++
		} else {
			out.Sent++
		}
		_ = os.Remove(e.path)
		out.Left--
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
			_ = os.Rename(path, path+".bad") // keep for inspection, stop re-reading it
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
