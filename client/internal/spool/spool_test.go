package spool

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/mike503/heimdall/internal/ping"
)

func TestEnqueueAndFlush(t *testing.T) {
	dir := t.TempDir()
	ev := ping.Event{
		Check: "smoke", Host: "laptop", Nonce: "01a25edb-1711-7a21-8ba8-e60d15018bf9",
		Phase: "start", Timestamp: time.Now().UnixMicro(),
	}
	if err := Enqueue(dir, ev); err != nil {
		t.Fatal(err)
	}
	ents, err := list(dir)
	if err != nil || len(ents) != 1 {
		t.Fatalf("list: %v len=%d", err, len(ents))
	}

	var got int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got++
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "id": 1, "check": "smoke", "host": "laptop", "nonce": ev.Nonce})
	}))
	defer srv.Close()

	client := &ping.Client{Endpoint: srv.URL, Token: "t", HTTPClient: srv.Client()}
	fr, err := Flush(client, dir, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	if fr.Sent != 1 || fr.Left != 0 || got != 1 {
		t.Fatalf("flush=%+v got=%d", fr, got)
	}
}

func queueOld(t *testing.T, dir string) {
	t.Helper()
	ent := Entry{
		EnqueuedAt: time.Now().Add(-25 * time.Hour).UTC(),
		Event:      ping.Event{Check: "x", Host: "h", Nonce: "01a25edb-1711-7a21-8ba8-e60d15018bf9", Phase: "start"},
	}
	raw, _ := json.Marshal(ent)
	if err := os.WriteFile(filepath.Join(dir, "old.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}
}

func rejecting(t *testing.T, status int) *ping.Client {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(status)
	}))
	t.Cleanup(srv.Close)
	return &ping.Client{Endpoint: srv.URL, Token: "t", HTTPClient: srv.Client()}
}

func TestFlushKeepsBacklogOnAuthFailureAndReportsStale(t *testing.T) {
	for _, status := range []int{401, 403, 429, 503} {
		dir := t.TempDir()
		queueOld(t, dir)
		fr, err := Flush(rejecting(t, status), dir, time.Minute)
		if err != nil || fr.Left != 1 || !fr.Stale {
			t.Fatalf("status %d: %+v %v", status, fr, err)
		}
	}
}

func TestFlushDropsWhatCanNeverBeAccepted(t *testing.T) {
	dir := t.TempDir()
	queueOld(t, dir)
	fr, err := Flush(rejecting(t, 404), dir, time.Minute)
	if err != nil || fr.Dropped != 1 || fr.Left != 0 {
		t.Fatalf("%+v %v", fr, err)
	}
}
