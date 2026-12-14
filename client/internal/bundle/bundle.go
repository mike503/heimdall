// Package bundle packs a run directory, age-encrypts it, and uploads it.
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
	"github.com/mike503/heimdall/internal/ping"
)

// maxPlainBytes bounds what is read into memory for one bundle.
const maxPlainBytes = 100 << 20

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
	Dir       string
	Check     string
	Host      string
	Nonce     string
	StartedAt int64
	EndedAt   int64
	Outcome   string
	Result    *int
	Summary   string
}

// RunID returns host-nonce.
func RunID(host, nonce string) string {
	return host + "-" + nonce
}

// manifest starts from any manifest.json in the directory; set options win.
func manifest(opts Options) Manifest {
	var m Manifest
	if opts.Dir != "" {
		if raw, err := os.ReadFile(filepath.Join(opts.Dir, "manifest.json")); err == nil {
			_ = json.Unmarshal(raw, &m)
		}
	}
	set := func(dst *string, v string) {
		if v != "" {
			*dst = v
		}
	}
	set(&m.Check, opts.Check)
	set(&m.Host, opts.Host)
	set(&m.Nonce, opts.Nonce)
	set(&m.Outcome, opts.Outcome)
	set(&m.Summary, opts.Summary)
	if opts.StartedAt != 0 {
		m.StartedAt = opts.StartedAt
	}
	if opts.EndedAt != 0 {
		m.EndedAt = opts.EndedAt
	}
	if opts.Result != nil {
		m.Result = opts.Result
	}
	m.RunID = RunID(m.Host, m.Nonce)
	m.Version = 1
	return m
}

// PackEncrypt returns the age ciphertext of the gzipped run directory and its sha256.
func PackEncrypt(recipient string, opts Options) (ciphertext []byte, digest string, err error) {
	r, err := age.ParseX25519Recipient(recipient)
	if err != nil {
		return nil, "", fmt.Errorf("age recipient: %w", err)
	}

	var out bytes.Buffer
	w, err := age.Encrypt(&out, r)
	if err != nil {
		return nil, "", err
	}
	if err := tarGzipDir(w, opts.Dir, manifest(opts)); err != nil {
		return nil, "", err
	}
	if err := w.Close(); err != nil {
		return nil, "", err
	}
	sum := sha256.Sum256(out.Bytes())
	return out.Bytes(), hex.EncodeToString(sum[:]), nil
}

// tarGzipDir writes manifest.json plus every regular file under dir. Symlinks
// and special files are skipped.
func tarGzipDir(dst io.Writer, dir string, m Manifest) error {
	gz := gzip.NewWriter(dst)
	tw := tar.NewWriter(gz)

	raw, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	if err := writeTarFile(tw, "manifest.json", raw); err != nil {
		return err
	}

	hasLog := false
	total := int64(0)
	if dir != "" {
		err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if !d.Type().IsRegular() {
				return nil
			}
			rel, err := filepath.Rel(dir, path)
			if err != nil {
				return err
			}
			rel = filepath.ToSlash(rel)
			if rel == "manifest.json" {
				return nil // already written from the struct
			}
			info, err := d.Info()
			if err != nil {
				return err
			}
			if total += info.Size(); total > maxPlainBytes {
				return fmt.Errorf("run directory is larger than %d MiB", maxPlainBytes>>20)
			}
			data, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			hasLog = hasLog || rel == "run.log"
			return writeTarFile(tw, rel, data)
		})
		if err != nil {
			return err
		}
	}
	if !hasLog {
		if err := writeTarFile(tw, "run.log", nil); err != nil {
			return err
		}
	}

	if err := tw.Close(); err != nil {
		return err
	}
	return gz.Close()
}

func writeTarFile(tw *tar.Writer, name string, data []byte) error {
	hdr := &tar.Header{Name: name, Mode: 0o644, Size: int64(len(data)), ModTime: time.Now()}
	if err := tw.WriteHeader(hdr); err != nil {
		return err
	}
	_, err := tw.Write(data)
	return err
}

// Upload PUTs ciphertext to /v1/bundles/<run_id>.
func Upload(cfg *config.Config, runID, check string, ciphertext []byte, digest string) error {
	url := strings.TrimRight(cfg.Endpoint, "/") + "/v1/bundles/" + runID
	req, err := http.NewRequest(http.MethodPut, url, bytes.NewReader(ciphertext))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+cfg.Token)
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("X-Content-SHA256", digest)
	if check != "" {
		req.Header.Set("X-Heimdall-Check", check)
	}
	client := &http.Client{Timeout: 5 * time.Minute}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(res.Body, 1<<10))
	if res.StatusCode >= 300 {
		return &ping.StatusError{Status: res.StatusCode, Code: strings.TrimSpace(string(body))}
	}
	return nil
}

// Stage encrypts a run straight into outbox, so the plaintext can be removed
// before anything is sent. FlushOutbox does the upload.
func Stage(cfg *config.Config, opts Options, outbox string) error {
	ct, digest, err := PackEncrypt(cfg.AgeRecipient, opts)
	if err != nil {
		return err
	}
	return enqueue(outbox, RunID(opts.Host, opts.Nonce), opts.Check, digest, ct)
}

// PackAndUpload encrypts and uploads a run in one step, returning the sha256.
func PackAndUpload(cfg *config.Config, opts Options) (string, error) {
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
	return digest, Upload(cfg, RunID(opts.Host, opts.Nonce), opts.Check, ct, digest)
}
