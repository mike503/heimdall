package ping

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestSendOK(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer tok" {
			t.Fatalf("auth %q", r.Header.Get("Authorization"))
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "id": 9, "check": "c", "host": "h", "nonce": "n"})
	}))
	defer srv.Close()
	c := &Client{Endpoint: srv.URL, Token: "tok", HTTPClient: srv.Client()}
	res, err := c.Send(Event{Check: "c", Host: "h", Nonce: "01a25edb-1711-7a21-8ba8-e60d15018bf9", Phase: "start"})
	if err != nil || res.ID != 9 {
		t.Fatalf("res=%v err=%v", res, err)
	}
}

func TestSendPermanent(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(403)
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "host_mismatch"})
	}))
	defer srv.Close()
	c := &Client{Endpoint: srv.URL, Token: "tok", HTTPClient: srv.Client()}
	_, err := c.Send(Event{Check: "c", Host: "h", Nonce: "01a25edb-1711-7a21-8ba8-e60d15018bf9", Phase: "start"})
	if !IsPermanent(err) {
		t.Fatalf("want permanent, got %v", err)
	}
}

func TestSendWithRetryThenOK(t *testing.T) {
	var n atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if n.Add(1) < 3 {
			w.WriteHeader(503)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "busy"})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "id": 1, "check": "c", "host": "h", "nonce": "n"})
	}))
	defer srv.Close()
	c := &Client{
		Endpoint:   srv.URL,
		Token:      "tok",
		HTTPClient: srv.Client(),
		Sleep:      func(time.Duration) {},
	}
	res, err := c.SendWithRetry(Event{Check: "c", Host: "h", Nonce: "01a25edb-1711-7a21-8ba8-e60d15018bf9", Phase: "start"})
	if err != nil || res == nil {
		t.Fatalf("err=%v", err)
	}
	if n.Load() != 3 {
		t.Fatalf("attempts=%d", n.Load())
	}
}
