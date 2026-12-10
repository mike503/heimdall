// Package bundle packs a run directory, age-encrypts it, and uploads to the collector.
package bundle

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"filippo.io/age"

	"github.com/mike503/heimdall/internal/config"
)

// Manifest is written into every bundle as manifest.json.
type Manifest struct {
	Check     string                 `json:"check"`
	Host      string                 `json:"host"`
	Nonce     string                 `json:"nonce"`
	RunID     string                 `json:"run_id"`
	StartedAt int64                  `json:"started_at,omitempty"`
	EndedAt   int64                  `json:"ended_at,omitempty"`
	Outcome   string                 `json:"outcome,omitempty"`
	Result    *int                   `json:"result,omitempty"`
	Summary   string                 `json:"summary,omitempty"`
	Meta      map[string]interface{} `json:"meta,omitempty"`
	Version   int                    `json:"version"`
}

// Options for packing and uploading a run directory.
type Options struct {
	Dir     string
	Check   string
	Host    string
	Nonce   string
	Outcome string
	Result  *int
	Summary string
	Meta    map[string]interface{}
}

// RunID returns host-nonce.
func RunID(host, nonce string) string {
	return host + "-" + nonce
}

// PackEncrypt reads dir (or creates a minimal tree), returns age ciphertext + sha256.
func PackEncrypt(recipient string, opts Options) (ciphertext []byte, digest string, err error) {
	if recipient == "" {
		return nil, "", fmt.Errorf("age recipient required")
	}
	r, err := age.ParseX25519Recipient(recipient)
	if err != nil {
		return nil, "", fmt.Errorf("age recipient: %w", err)
	}

	manifest := Manifest{
		Check:   opts.Check,
		Host:    opts.Host,
		Nonce:   opts.Nonce,
		RunID:   RunID(opts.Host, opts.Nonce),
		Outcome: opts.Outcome,
		Result:  opts.Result,
		Summary: opts.Summary,
		Meta:    opts.Meta,
		Version: 1,
	}
	if opts.Dir != "" {
		if raw, err := os.ReadFile(filepath.Join(opts.Dir, "manifest.json")); err == nil {
			_ = json.Unmarshal(raw, &manifest)
			// Prefer explicit CLI fields when set.
			if opts.Check != "" {
				manifest.Check = opts.Check
			}
			if opts.Host != "" {
				manifest.Host = opts.Host
			}
			if opts.Nonce != "" {
				manifest.Nonce = opts.Nonce
				manifest.RunID = RunID(opts.Host, opts.Nonce)
			}
		}
	}

	plain, err := tarGzipDir(opts.Dir, manifest)
	if err != nil {
		return nil, "", err
	}

	var out bytes.Buffer
	w, err := age.Encrypt(&out, r)
	if err != nil {
		return nil, "", err
	}
	if _, err := w.Write(plain); err != nil {
		return nil, "", err
	}
	if err := w.Close(); err != nil {
		return nil, "", err
	}
	sum := sha256.Sum256(out.Bytes())
	return out.Bytes(), hex.EncodeToString(sum[:]), nil
}

func tarGzipDir(dir string, manifest Manifest) ([]byte, error) {
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)

	manRaw, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return nil, err
	}
	if err := writeTarFile(tw, "manifest.json", manRaw); err != nil {
		return nil, err
	}

	if dir != "" {
		err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if d.IsDir() {
				return nil
			}
			rel, err := filepath.Rel(dir, path)
			if err != nil {
				return err
			}
			rel = filepath.ToSlash(rel)
			if rel == "manifest.json" {
				return nil // already written from struct
			}
			data, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			return writeTarFile(tw, rel, data)
		})
		if err != nil {
			return nil, err
		}
	} else {
		// Minimal empty run.log so decrypt always has the two required names.
		if err := writeTarFile(tw, "run.log", []byte{}); err != nil {
			return nil, err
		}
	}

	if err := tw.Close(); err != nil {
		return nil, err
	}
	if err := gz.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func writeTarFile(tw *tar.Writer, name string, data []byte) error {
	hdr := &tar.Header{
		Name:    name,
		Mode:    0o644,
		Size:    int64(len(data)),
		ModTime: time.Now(),
	}
	if err := tw.WriteHeader(hdr); err != nil {
		return err
	}
	_, err := tw.Write(data)
	return err
}

// Upload PUTs ciphertext to /v1/bundles/<run_id>.
func Upload(cfg *config.Config, opts Options, ciphertext []byte, digest string) error {
	runID := RunID(opts.Host, opts.Nonce)
	url := strings.TrimRight(cfg.Endpoint, "/") + "/v1/bundles/" + runID
	req, err := http.NewRequest(http.MethodPut, url, bytes.NewReader(ciphertext))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+cfg.Token)
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("Content-Length", fmt.Sprintf("%d", len(ciphertext)))
	req.Header.Set("X-Content-SHA256", digest)
	if opts.Check != "" {
		req.Header.Set("X-Heimdall-Check", opts.Check)
	}
	client := &http.Client{Timeout: 5 * time.Minute}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if res.StatusCode >= 300 {
		return fmt.Errorf("upload HTTP %d: %s", res.StatusCode, truncate(string(body), 200))
	}
	return nil
}

// PackAndUpload encrypts dir and uploads it.
func PackAndUpload(cfg *config.Config, opts Options) (digest string, err error) {
	if cfg.AgeRecipient == "" {
		return "", fmt.Errorf("HEIMDALL_AGE_RECIPIENT required")
	}
	if opts.Host == "" {
		opts.Host = cfg.Host
	}
	ct, digest, err := PackEncrypt(cfg.AgeRecipient, opts)
	if err != nil {
		return "", err
	}
	if err := Upload(cfg, opts, ct, digest); err != nil {
		return digest, err
	}
	return digest, nil
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}
