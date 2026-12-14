package config

import "testing"

func TestDetectHost(t *testing.T) {
	h, err := DetectHost()
	if err != nil {
		t.Fatal(err)
	}
	if h == "" {
		t.Fatal("empty host")
	}
	if !hostLabelRe.MatchString(h) {
		t.Fatalf("invalid host label %q", h)
	}
}

func TestApplyHostOverride(t *testing.T) {
	cfg := &Config{Host: "auto"}
	cfg.ApplyHostOverride("")
	if cfg.Host != "auto" {
		t.Fatalf("got %q", cfg.Host)
	}
	cfg.ApplyHostOverride("laptop")
	if cfg.Host != "laptop" {
		t.Fatalf("got %q", cfg.Host)
	}
}
