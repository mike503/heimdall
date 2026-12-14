//go:build unix

package run

import (
	"os"
	"os/exec"
	"syscall"
)

var forwardedSignals = []os.Signal{syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP}

const terminateSignal = syscall.SIGTERM

// ownGroup puts the child in its own process group so the whole tree can be
// signalled.
func ownGroup(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
}

func signalProc(p *os.Process, sig os.Signal, group bool) {
	s, ok := sig.(syscall.Signal)
	if !ok {
		return
	}
	if group {
		_ = syscall.Kill(-p.Pid, s)
		return
	}
	_ = p.Signal(s)
}

func killProc(p *os.Process, group bool) {
	signalProc(p, syscall.SIGKILL, group)
}

// exitStatus follows the shell convention of 128+signal.
func exitStatus(state *os.ProcessState) int {
	if ws, ok := state.Sys().(syscall.WaitStatus); ok && ws.Signaled() {
		return 128 + int(ws.Signal())
	}
	return state.ExitCode()
}
