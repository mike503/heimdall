package cli

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestRunHelpAndVersion(t *testing.T) {
	for _, args := range [][]string{{"help"}, {"version"}, {"-h"}, {"run", "--help"}} {
		if code := Run(args); code != 0 {
			t.Fatalf("%v exit %d", args, code)
		}
	}
}

func TestUsageErrors(t *testing.T) {
	for _, args := range [][]string{
		{}, {"nope"}, {"checks"}, {"run", "--check", "x"},
		{"run", "--check", "x", "--warn-codes", "a", "--", "true"},
		{"ping", "middle"},
	} {
		if code := Run(args); code != 2 {
			t.Fatalf("%v exit %d", args, code)
		}
	}
}

func TestMisconfigurationStillRunsTheJob(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("needs sh")
	}
	t.Setenv("HEIMDALL_ENDPOINT", "")
	t.Setenv("HEIMDALL_TOKEN", "")
	marker := filepath.Join(t.TempDir(), "ran")
	code := Run([]string{"--config", filepath.Join(t.TempDir(), "none"),
		"run", "--check", "x", "-v", "--", "sh", "-c", `touch "$0"; exit 7`, marker})
	if _, err := os.Stat(marker); err != nil || code != 7 {
		t.Fatalf("code=%d err=%v", code, err)
	}
}
