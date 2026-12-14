// Package paths locates the client's per-user state.
package paths

import (
	"os"
	"path/filepath"
)

// StateDir is $HEIMDALL_STATE, else the XDG / LocalAppData state directory.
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

// SpoolDir is the explicit directory if set, else <state>/spool.
func SpoolDir(explicit string) (string, error) {
	if explicit != "" {
		return explicit, nil
	}
	state, err := StateDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(state, "spool"), nil
}
