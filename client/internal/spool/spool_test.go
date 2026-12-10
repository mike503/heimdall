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
	fr, err := Flush(client, dir)
	if err != nil {
		t.Fatal(err)
	}
	if fr.Sent != 1 || fr.Left != 0 || got != 1 {
		t.Fatalf("flush=%+v got=%d", fr, got)
	}
}

func TestHasStale(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "old.json")
	ent := Entry{
		EnqueuedAt: time.Now().Add(-25 * time.Hour).UTC(),
		Event:      ping.Event{Check: "x", Host: "h", Nonce: "01a25edb-1711-7a21-8ba8-e60d15018bf9", Phase: "end", Outcome: "success"},
	}
	raw, _ := json.Marshal(ent)
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	stale, err := HasStale(dir)
	if err != nil || !stale {
		t.Fatalf("stale=%v err=%v", stale, err)
	}
}
