package run

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"time"

	"golang.org/x/term"
)

const (
	// timeoutGrace is how long a timed-out job gets between SIGTERM and SIGKILL.
	timeoutGrace = 10 * time.Second
	// signalGrace applies after a forwarded SIGTERM or SIGHUP.
	signalGrace = 30 * time.Second
	// outputDelay bounds the wait for background processes holding the output open.
	outputDelay = 5 * time.Second
)

type result struct {
	code        int
	err         error // why the run failed, beyond its exit code
	interrupted bool
}

// runCmd runs args, forwarding signals and enforcing timeout. With runDir set,
// output is also captured to run.log and the job sees HEIMDALL_RUN_DIR.
func runCmd(args []string, timeout time.Duration, runDir string) result {
	if len(args) == 0 {
		return result{code: 1, err: fmt.Errorf("no command")}
	}
	cmd := exec.Command(args[0], args[1:]...)
	cmd.Stdin = os.Stdin
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	cmd.WaitDelay = outputDelay

	if runDir != "" {
		f, err := os.OpenFile(filepath.Join(runDir, "run.log"), os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
		if err != nil {
			fmt.Fprintf(os.Stderr, "heimdall: not capturing output: %v\n", err)
		} else {
			defer f.Close()
			log := newCapLog(f, headLimit, tailLimit)
			defer func() {
				if err := log.Flush(); err != nil {
					fmt.Fprintf(os.Stderr, "heimdall: run.log: %v\n", err)
				}
			}()
			cmd.Stdout = io.MultiWriter(os.Stdout, log)
			cmd.Stderr = io.MultiWriter(os.Stderr, log)
			cmd.Env = append(os.Environ(), "HEIMDALL_RUN_DIR="+runDir)
		}
	}

	// An interactive job must stay in the terminal's foreground group, where
	// Ctrl-C already reaches it.
	group := !term.IsTerminal(int(os.Stdin.Fd()))
	if group {
		ownGroup(cmd)
	}

	signals := make(chan os.Signal, 4)
	signal.Notify(signals, forwardedSignals...)
	defer signal.Stop(signals)

	if err := cmd.Start(); err != nil {
		return result{code: 127, err: err}
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()

	if timeout <= 0 {
		timeout = DefaultTimeout
	}
	deadline := time.After(timeout)
	var kill <-chan time.Time
	var timedOut bool
	var received os.Signal

	for {
		select {
		case err := <-done:
			if timedOut {
				killProc(cmd.Process, group) // anything that ignored SIGTERM
				return result{code: 124, err: fmt.Errorf("timeout after %s", timeout)}
			}
			res := result{code: 1, interrupted: received != nil}
			if cmd.ProcessState != nil {
				res.code = exitStatus(cmd.ProcessState)
			}
			var exit *exec.ExitError
			if received != nil {
				res.err = fmt.Errorf("interrupted by %s", received)
			} else if err != nil && !errors.As(err, &exit) && !errors.Is(err, exec.ErrWaitDelay) {
				res.err = err
			}
			return res
		case sig := <-signals:
			received = sig
			if group || sig != os.Interrupt {
				signalProc(cmd.Process, sig, group)
			}
			if sig != os.Interrupt && kill == nil {
				kill = time.After(signalGrace)
			}
		case <-deadline:
			timedOut = true
			signalProc(cmd.Process, terminateSignal, group)
			kill = time.After(timeoutGrace)
		case <-kill:
			killProc(cmd.Process, group)
			kill = nil
		}
	}
}
