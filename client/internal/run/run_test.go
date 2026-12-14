package run

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"filippo.io/age"

	"github.com/mike503/heimdall/internal/config"
	"github.com/mike503/heimdall/internal/ping"
)

func TestParseWarnCodes(t *testing.T) {
	m, err := ParseWarnCodes("1, 24,")
	if err != nil || len(m) != 2 {
		t.Fatalf("%v %v", m, err)
	}
	if _, err := ParseWarnCodes("1,x"); err == nil {
		t.Fatal("want error for a non-number")
	}
}

func TestParseTimeout(t *testing.T) {
	d, err := ParseTimeout("30m")
	if err != nil || d.Minutes() != 30 {
		t.Fatalf("%v %v", d, err)
	}
}

func TestCapLogKeepsHeadAndTail(t *testing.T) {
	var out bytes.Buffer
	log := newCapLog(&out, 4, 4)
	for _, s := range []string{"head", "0123456789", "abcdefghij", "tail"} {
		_, _ = log.Write([]byte(s))
	}
	if err := log.Flush(); err != nil {
		t.Fatal(err)
	}
	if got := out.String(); got != "head\n[heimdall: 20 bytes omitted]\ntail" {
		t.Fatalf("%q", got)
	}
}

func TestExecuteReportsAndCleansUpWhenBundleUploadFails(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("needs sh")
	}
	state := t.TempDir()
	t.Setenv("HEIMDALL_STATE", state)

	var mu sync.Mutex
	var seen []string
	uploadStatus := http.StatusServiceUnavailable
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.Method == http.MethodPut {
			seen = append(seen, "bundle")
			w.WriteHeader(uploadStatus)
			return
		}
		var ev ping.Event
		body, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(body, &ev)
		seen = append(seen, strings.TrimSpace(ev.Phase+" "+ev.Outcome))
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()

	id, err := age.GenerateX25519Identity()
	if err != nil {
		t.Fatal(err)
	}
	cfg := &config.Config{Endpoint: srv.URL, Token: "t", Host: "h", AgeRecipient: id.Recipient().String()}
	opts := Options{Check: "job", Timeout: time.Minute, Args: []string{"sh", "-c", "echo hi; exit 1"},
		WarnCodes: map[int]struct{}{1: {}}}

	if code := Execute(cfg, opts); code != 1 {
		t.Fatalf("exit %d", code)
	}
	if got := strings.Join(seen, ","); got != "start,end warn,bundle" {
		t.Fatalf("requests: %s", got)
	}
	queued, _ := filepath.Glob(filepath.Join(state, "spool", "bundles", "*.age"))
	if len(queued) != 1 {
		t.Fatalf("queued bundles: %v", queued)
	}
	if plain, _ := filepath.Glob(filepath.Join(state, "runs", "h", "job", "*")); len(plain) != 0 {
		t.Fatalf("plaintext left behind: %v", plain)
	}

	// Once uploads work again the next run sends the backlog.
	uploadStatus = http.StatusOK
	Execute(cfg, opts)
	if left, _ := filepath.Glob(filepath.Join(state, "spool", "bundles", "*")); len(left) != 0 {
		t.Fatalf("outbox not drained: %v", left)
	}
}

func TestExecuteDoesNotDelayTheJobWhenTheCollectorHangs(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("needs sh")
	}
	t.Setenv("HEIMDALL_STATE", t.TempDir())
	release := make(chan struct{})
	ran := filepath.Join(t.TempDir(), "ran")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if strings.Contains(string(body), `"phase":"start"`) {
			<-release // hold the start ping until the job has run
		}
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()
	go func() {
		for i := 0; i < 500; i++ {
			if _, err := os.Stat(ran); err == nil {
				break
			}
			time.Sleep(10 * time.Millisecond)
		}
		close(release)
	}()
	start := time.Now()
	cfg := &config.Config{Endpoint: srv.URL, Token: "t", Host: "h"}
	Execute(cfg, Options{Check: "job", Timeout: time.Minute, Args: []string{"touch", ran}})
	if took := time.Since(start); took > 3*time.Second {
		t.Fatalf("took %s", took)
	}
}
