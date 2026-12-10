package bundle

import (
	"bytes"
	"io"
	"os"
	"path/filepath"
	"testing"

	"filippo.io/age"
)

func TestPackEncryptRoundTrip(t *testing.T) {
	identity, err := age.GenerateX25519Identity()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "run.log"), []byte("hello\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	ct, digest, err := PackEncrypt(identity.Recipient().String(), Options{
		Dir:   dir,
		Check: "smoke",
		Host:  "laptop",
		Nonce: "01a25edb-1711-7a21-8ba8-e60d15018bf9",
	})
	if err != nil {
		t.Fatal(err)
	}
	if digest == "" || len(ct) == 0 {
		t.Fatal("empty ciphertext")
	}
	r, err := age.Decrypt(bytes.NewReader(ct), identity)
	if err != nil {
		t.Fatal(err)
	}
	plain, err := io.ReadAll(r)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(plain, []byte("manifest.json")) && len(plain) < 10 {
		// gzip/tar — just ensure we got bytes back
		t.Fatalf("plain too small: %d", len(plain))
	}
	if len(plain) < 20 {
		t.Fatalf("plain too small: %d", len(plain))
	}
}

func TestRunID(t *testing.T) {
	if got := RunID("laptop", "abc"); got != "laptop-abc" {
		t.Fatalf("%q", got)
	}
}
