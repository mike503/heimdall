// Package ping sends Heimdall POST /ping events.
package ping

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

const SchemaVersion = 1

// Event is the JSON body for POST /ping.
type Event struct {
	Version   int                    `json:"version"`
	Check     string                 `json:"check"`
	Host      string                 `json:"host"`
	Timestamp int64                  `json:"timestamp"` // unix microseconds
	Nonce     string                 `json:"nonce"`
	Phase     string                 `json:"phase"` // start | end
	Outcome   string                 `json:"outcome,omitempty"`
	Result    *int                   `json:"result,omitempty"`
	Summary   string                 `json:"summary,omitempty"`
	Meta      map[string]interface{} `json:"meta,omitempty"`
}

// Response is the Worker JSON reply.
type Response struct {
	OK    bool   `json:"ok"`
	ID    int64  `json:"id"`
	Error string `json:"error"`
	Check string `json:"check"`
	Host  string `json:"host"`
	Nonce string `json:"nonce"`
}

// Client posts pings to a Heimdall Worker.
type Client struct {
	Endpoint   string
	Token      string
	HTTPClient *http.Client
	// Sleep allows tests to skip real backoff waits.
	Sleep func(time.Duration)
}

func (c *Client) http() *http.Client {
	if c.HTTPClient != nil {
		return c.HTTPClient
	}
	return &http.Client{Timeout: 30 * time.Second}
}

func (c *Client) sleep(d time.Duration) {
	if c.Sleep != nil {
		c.Sleep(d)
		return
	}
	time.Sleep(d)
}

// PermanentError is a non-retryable API rejection (auth, validation, unknown check).
type PermanentError struct {
	Code   string
	Status int
}

func (e *PermanentError) Error() string {
	if e.Code != "" {
		return e.Code
	}
	return fmt.Sprintf("HTTP %d", e.Status)
}

// IsPermanent reports whether err should not be spooled/retried.
func IsPermanent(err error) bool {
	var pe *PermanentError
	return errors.As(err, &pe)
}

// Send posts one event. timestamp is filled with now (µs) if zero.
func (c *Client) Send(ev Event) (*Response, error) {
	if c.Endpoint == "" {
		return nil, fmt.Errorf("endpoint required")
	}
	if c.Token == "" {
		return nil, fmt.Errorf("token required")
	}
	ev.Version = SchemaVersion
	if ev.Timestamp == 0 {
		ev.Timestamp = time.Now().UnixMicro()
	}
	payload, err := json.Marshal(ev)
	if err != nil {
		return nil, err
	}
	url := strings.TrimRight(c.Endpoint, "/") + "/ping"
	req, err := http.NewRequest(http.MethodPost, url, bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")

	res, err := c.http().Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	var out Response
	if err := json.Unmarshal(body, &out); err != nil {
		if res.StatusCode >= 500 {
			return nil, fmt.Errorf("ping: HTTP %d: %s", res.StatusCode, truncate(string(body), 200))
		}
		if res.StatusCode >= 400 {
			return &out, &PermanentError{Code: fmt.Sprintf("HTTP %d", res.StatusCode), Status: res.StatusCode}
		}
		return nil, fmt.Errorf("ping: HTTP %d: %s", res.StatusCode, truncate(string(body), 200))
	}
	if res.StatusCode >= 300 || !out.OK {
		if out.Error == "" {
			out.Error = fmt.Sprintf("HTTP %d", res.StatusCode)
		}
		err := fmt.Errorf("ping: %s", out.Error)
		if isPermanentStatus(res.StatusCode, out.Error) {
			return &out, &PermanentError{Code: out.Error, Status: res.StatusCode}
		}
		return &out, err
	}
	return &out, nil
}

func isPermanentStatus(code int, apiErr string) bool {
	if code == 429 {
		return false
	}
	if code >= 400 && code < 500 {
		return true
	}
	switch apiErr {
	case "host_mismatch", "unknown_check", "unauthorized", "forbidden",
		"invalid_check", "invalid_host", "invalid_nonce", "invalid_timestamp",
		"invalid_phase", "invalid_outcome", "outcome_required", "unsupported_version":
		return true
	default:
		return false
	}
}

// retrySchedule is ~1 minute of backoff for transient failures.
var retrySchedule = []time.Duration{
	0,
	1 * time.Second,
	2 * time.Second,
	4 * time.Second,
	8 * time.Second,
	16 * time.Second,
	30 * time.Second,
}

// SendWithRetry retries transient failures for about a minute, then returns the last error.
func (c *Client) SendWithRetry(ev Event) (*Response, error) {
	var last error
	for i, wait := range retrySchedule {
		if wait > 0 {
			c.sleep(wait)
		}
		res, err := c.Send(ev)
		if err == nil {
			return res, nil
		}
		last = err
		if IsPermanent(err) {
			return res, err
		}
		if i == len(retrySchedule)-1 {
			break
		}
		// Any non-permanent failure is retried (network, 5xx, 429, etc.).
	}
	return nil, last
}

// SetMeta sets a meta key on the event.
func SetMeta(ev *Event, key string, value interface{}) {
	if ev.Meta == nil {
		ev.Meta = map[string]interface{}{}
	}
	ev.Meta[key] = value
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}
