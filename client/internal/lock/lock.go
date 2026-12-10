// Package lock provides a per-check overlap lock for heimdall run.
package lock

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// Path returns the lock file path for host+check under the state dir.
func Path(stateDir, host, check string) string {
	safe := func(s string) string {
		return strings.Map(func(r rune) rune {
			switch {
			case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '-', r == '_', r == '.':
				return r
			default:
				return '-'
			}
		}, s)
	}
	return filepath.Join(stateDir, "locks", safe(host)+"__"+safe(check)+".lock")
}

// StateDir resolves ~/.local/state/heimdall (or XDG / LocalAppData).
func StateDir() (string, error) {
	if v := os.Getenv("HEIMDALL_STATE"); v != "" {
		return v, nil
	}
	if state := os.Getenv("XDG_STATE_HOME"); state != "" {
		return filepath.Join(state, "heimdall"), nil
	}
	if local := os.Getenv("LOCALAPPDATA"); local != "" {
		return filepath.Join(local, "heimdall"), nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".local", "state", "heimdall"), nil
}

// Hold is an acquired exclusive lock.
type Hold struct {
	file *os.File
	path string
}

// TryAcquire opens path and takes an exclusive non-blocking lock.
func TryAcquire(path string) (*Hold, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := lockExclusive(f); err != nil {
		_ = f.Close()
		return nil, fmt.Errorf("another heimdall run holds the lock for this check (%w)", err)
	}
	_, _ = f.Seek(0, 0)
	_ = f.Truncate(0)
	_, _ = fmt.Fprintf(f, "%d\n", os.Getpid())
	return &Hold{file: f, path: path}, nil
}

// Release unlocks and closes the lock file.
func (h *Hold) Release() error {
	if h == nil || h.file == nil {
		return nil
	}
	_ = unlock(h.file)
	err := h.file.Close()
	h.file = nil
	return err
}
