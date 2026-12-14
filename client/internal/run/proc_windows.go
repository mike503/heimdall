//go:build windows

package run

import (
	"os"
	"os/exec"
)

var forwardedSignals = []os.Signal{os.Interrupt}

var terminateSignal os.Signal = os.Kill

// Windows has no process groups in this sense; only the child is signalled.
func ownGroup(*exec.Cmd) {}

func signalProc(p *os.Process, sig os.Signal, _ bool) {
	if sig == os.Kill {
		_ = p.Kill()
	}
}

func killProc(p *os.Process, _ bool) {
	_ = p.Kill()
}

func exitStatus(state *os.ProcessState) int {
	return state.ExitCode()
}
