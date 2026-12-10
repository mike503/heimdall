package lock

import "testing"

func TestTryAcquireExclusive(t *testing.T) {
	dir := t.TempDir()
	path := Path(dir, "host", "check")
	h1, err := TryAcquire(path)
	if err != nil {
		t.Fatal(err)
	}
	defer h1.Release()

	_, err = TryAcquire(path)
	if err == nil {
		t.Fatal("expected second acquire to fail")
	}
}
