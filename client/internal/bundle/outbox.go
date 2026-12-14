package bundle

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/mike503/heimdall/internal/config"
	"github.com/mike503/heimdall/internal/ping"
)

// The outbox holds encrypted bundles that could not be uploaded yet.
const (
	outboxMaxAge   = 14 * 24 * time.Hour
	outboxMaxBytes = 200 << 20
)

type queuedBundle struct {
	Check  string `json:"check"`
	SHA256 string `json:"sha256"`
}

func enqueue(dir, runID, check, digest string, ciphertext []byte) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	meta, err := json.Marshal(queuedBundle{Check: check, SHA256: digest})
	if err != nil {
		return err
	}
	base := filepath.Join(dir, runID)
	if err := os.WriteFile(base+".json", meta, 0o600); err != nil {
		return err
	}
	// The .age file appears last and atomically; it marks the entry complete.
	if err := os.WriteFile(base+".tmp", ciphertext, 0o600); err != nil {
		return err
	}
	return os.Rename(base+".tmp", base+".age")
}

type outboxEntry struct {
	runID string
	base  string
	size  int64
	at    time.Time
}

func (e outboxEntry) remove() {
	_ = os.Remove(e.base + ".age")
	_ = os.Remove(e.base + ".json")
}

// pending lists queued bundles oldest first, discarding ones past the age or
// size limits.
func pending(dir string) ([]outboxEntry, error) {
	files, err := os.ReadDir(dir)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var out []outboxEntry
	total := int64(0)
	for _, f := range files {
		runID, ok := strings.CutSuffix(f.Name(), ".age")
		if !ok {
			continue
		}
		info, err := f.Info()
		if err != nil {
			continue
		}
		out = append(out, outboxEntry{runID, filepath.Join(dir, runID), info.Size(), info.ModTime()})
		total += info.Size()
	}
	sort.Slice(out, func(i, j int) bool { return out[i].at.Before(out[j].at) })
	for len(out) > 0 && (total > outboxMaxBytes || time.Since(out[0].at) > outboxMaxAge) {
		fmt.Fprintf(os.Stderr, "heimdall: discarding old queued bundle %s\n", out[0].runID)
		out[0].remove()
		total -= out[0].size
		out = out[1:]
	}
	return out, nil
}

// FlushOutbox uploads queued bundles until one fails for a passing reason.
func FlushOutbox(cfg *config.Config, dir string) (sent, left int, err error) {
	entries, err := pending(dir)
	if err != nil {
		return 0, 0, err
	}
	for i, e := range entries {
		var meta queuedBundle
		raw, rerr := os.ReadFile(e.base + ".json")
		if rerr != nil || json.Unmarshal(raw, &meta) != nil {
			e.remove()
			continue
		}
		ct, rerr := os.ReadFile(e.base + ".age")
		if rerr != nil {
			continue
		}
		if uerr := Upload(cfg, e.runID, meta.Check, ct, meta.SHA256); uerr != nil {
			if !ping.IsPermanent(uerr) || ping.IsAuth(uerr) {
				return sent, len(entries) - i, nil
			}
			fmt.Fprintf(os.Stderr, "heimdall: queued bundle %s rejected: %v\n", e.runID, uerr)
		} else {
			sent++
		}
		e.remove()
	}
	return sent, 0, nil
}
