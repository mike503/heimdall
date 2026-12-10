package cli

import "testing"

func TestSplitArgsRunWithDashDash(t *testing.T) {
	cmd, flags, args := splitArgs([]string{"--verbose", "run", "--check", "x", "--", "false", "-x"})
	if cmd != "run" {
		t.Fatalf("cmd=%q", cmd)
	}
	if len(flags) != 1 || flags[0] != "--verbose" {
		t.Fatalf("flags=%v", flags)
	}
	if len(args) != 4 || args[0] != "--check" || args[3] != "-x" {
		t.Fatalf("args=%v", args)
	}
}

func TestRunHelp(t *testing.T) {
	if code := Run([]string{"help"}); code != 0 {
		t.Fatalf("help exit %d", code)
	}
	if code := Run([]string{"version"}); code != 0 {
		t.Fatalf("version exit %d", code)
	}
}
