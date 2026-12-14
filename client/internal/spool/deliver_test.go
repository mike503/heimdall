package spool

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/mike503/heimdall/internal/ping"
)

func TestDeliverSpoolsOnFailure(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(503)
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "down"})
	}))
	defer srv.Close()
	dir := t.TempDir()
	c := &ping.Client{
		Endpoint:   srv.URL,
		Token:      "tok",
		HTTPClient: srv.Client(),
		Sleep:      func(time.Duration) {},
	}
	dr, err := Deliver(c, ping.Event{Check: "c", Host: "h", Nonce: "01a25edb-1711-7a21-8ba8-e60d15018bf9", Phase: "start"}, dir)
	if err == nil || !dr.Spooled {
		t.Fatalf("want spooled err, got %+v %v", dr, err)
	}
}
