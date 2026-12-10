// Package config loads heimdall client settings from environment (and optional config file later).
package config

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// Config is the client harness configuration.
type Config struct {
	Endpoint string
	Host     string
	Token    string
	// SpoolDir overrides the offline ping spool (default: XDG/LocalAppData state).
	SpoolDir string
	// AgeRecipient is reserved for bundle encryption (phase 3).
	AgeRecipient string
}

var hostLabelRe = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]*$`)

// ResolvePath picks --config, $HEIMDALL_CONFIG, or ~/.config/heimdall/config.env.
func ResolvePath(explicit string) (string, error) {
	if explicit != "" {
		return explicit, nil
	}
	if v := os.Getenv("HEIMDALL_CONFIG"); v != "" {
		return v, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".config", "heimdall", "config.env"), nil
}

// DetectHost returns a sanitized short hostname for use as the ping host label.
func DetectHost() (string, error) {
	h, err := os.Hostname()
	if err != nil {
		return "", err
	}
	h = strings.ToLower(strings.TrimSpace(h))
	if i := strings.IndexByte(h, '.'); i > 0 {
		h = h[:i]
	}
	// Replace anything outside the allowed set with '-'
	var b strings.Builder
	for i, r := range h {
		ok := (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' || r == '_' || r == '.'
		if !ok {
			r = '-'
		}
		if i == 0 && (r == '-' || r == '.' || r == '_') {
			r = 'h'
		}
		b.WriteRune(r)
	}
	h = strings.Trim(b.String(), "-.")
	if h == "" || !hostLabelRe.MatchString(h) {
		return "", fmt.Errorf("could not derive a valid host label from hostname")
	}
	return h, nil
}

// Load reads KEY=VALUE lines from path (if present) then applies environment overrides.
// Host falls back to DetectHost() when unset.
func Load(path string) (*Config, error) {
	cfg := &Config{}
	if path != "" {
		if raw, err := os.ReadFile(path); err == nil {
			parseEnvFile(cfg, string(raw))
		} else if !os.IsNotExist(err) {
			return nil, err
		}
	}
	if v := os.Getenv("HEIMDALL_ENDPOINT"); v != "" {
		cfg.Endpoint = strings.TrimRight(v, "/")
	}
	if v := os.Getenv("HEIMDALL_HOST"); v != "" {
		cfg.Host = v
	}
	if v := os.Getenv("HEIMDALL_TOKEN"); v != "" {
		cfg.Token = v
	}
	if v := os.Getenv("HEIMDALL_SPOOL"); v != "" {
		cfg.SpoolDir = v
	}
	if v := os.Getenv("HEIMDALL_AGE_RECIPIENT"); v != "" {
		cfg.AgeRecipient = v
	}
	if cfg.Endpoint != "" {
		cfg.Endpoint = strings.TrimRight(cfg.Endpoint, "/")
	}
	if cfg.Host == "" {
		h, err := DetectHost()
		if err != nil {
			return nil, fmt.Errorf("HEIMDALL_HOST unset and auto-detect failed: %w", err)
		}
		cfg.Host = h
	}
	if cfg.Endpoint == "" || cfg.Token == "" {
		return nil, fmt.Errorf("need HEIMDALL_ENDPOINT and HEIMDALL_TOKEN (or config at %s)", path)
	}
	return cfg, nil
}

// ApplyHostOverride sets Host when override is non-empty.
func (c *Config) ApplyHostOverride(override string) {
	if strings.TrimSpace(override) != "" {
		c.Host = strings.TrimSpace(override)
	}
}

func parseEnvFile(cfg *Config, raw string) {
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		k = strings.TrimSpace(k)
		v = strings.TrimSpace(v)
		v = strings.Trim(v, `"'`)
		switch k {
		case "HEIMDALL_ENDPOINT", "endpoint":
			cfg.Endpoint = strings.TrimRight(v, "/")
		case "HEIMDALL_HOST", "host":
			cfg.Host = v
		case "HEIMDALL_TOKEN", "token":
			cfg.Token = v
		case "HEIMDALL_SPOOL", "spool":
			cfg.SpoolDir = v
		case "HEIMDALL_AGE_RECIPIENT", "age_recipient":
			cfg.AgeRecipient = v
		}
	}
}
