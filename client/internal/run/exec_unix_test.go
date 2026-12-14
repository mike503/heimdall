//go:build unix

package run

import (
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

// within fails the test if the command takes longer than limit.
func within(t *testing.T, limit time.Duration, fn func() result) result {
	t.Helper()
	start := time.Now()
	res := fn()
	if took := time.Since(start); took > limit {
		t.Fatalf("took %s, want under %s", took, limit)
	}
	return res
}

func TestTimeoutKillsTheWholeTreeWhileCapturing(t *testing.T) {
	dir := t.TempDir()
	res := within(t, 8*time.Second, func() result {
		return runCmd([]string{"sh", "-c", "sleep 60; true"}, time.Second, dir)
	})
	if res.code != 124 || res.err == nil {
		t.Fatalf("%+v", res)
	}
}

func TestBackgroundChildDoesNotHangTheRun(t *testing.T) {
	dir := t.TempDir()
	res := within(t, 20*time.Second, func() result {
		return runCmd([]string{"sh", "-c", "sleep 30 & echo done"}, time.Minute, dir)
	})
	if res.code != 0 || res.err != nil {
		t.Fatalf("%+v", res)
	}
}

func TestForwardsSignals(t *testing.T) {
	dir := t.TempDir()
	ready := filepath.Join(dir, "ready")
	go func() {
		for {
			if _, err := os.Stat(ready); err == nil {
				_ = syscall.Kill(os.Getpid(), syscall.SIGTERM)
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
	}()
	res := within(t, 10*time.Second, func() result {
		return runCmd([]string{"sh", "-c", `touch "$HEIMDALL_RUN_DIR/ready"; sleep 60`}, time.Minute, dir)
	})
	if !res.interrupted || res.code != 128+int(syscall.SIGTERM) {
		t.Fatalf("%+v", res)
	}
}

func TestCapturesOutputAndExitCode(t *testing.T) {
	dir := t.TempDir()
	res := runCmd([]string{"sh", "-c", "echo out; echo err >&2; exit 3"}, time.Minute, dir)
	raw, err := os.ReadFile(filepath.Join(dir, "run.log"))
	if err != nil {
		t.Fatal(err)
	}
	if res.code != 3 || res.err != nil || !strings.Contains(string(raw), "out") || !strings.Contains(string(raw), "err") {
		t.Fatalf("%+v log=%q", res, raw)
	}
}
