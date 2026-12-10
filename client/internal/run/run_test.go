package run

import "testing"

func TestParseWarnCodes(t *testing.T) {
	m := ParseWarnCodes("1, 24,")
	if _, ok := m[1]; !ok {
		t.Fatal("missing 1")
	}
	if _, ok := m[24]; !ok {
		t.Fatal("missing 24")
	}
	if len(m) != 2 {
		t.Fatalf("len=%d", len(m))
	}
}

func TestParseTimeout(t *testing.T) {
	d, err := ParseTimeout("30m")
	if err != nil || d.Minutes() != 30 {
		t.Fatalf("%v %v", d, err)
	}
}
