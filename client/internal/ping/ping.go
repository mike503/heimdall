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

// SchemaVersion of the ping body.
const SchemaVersion = 1

// DefaultTimeout bounds a single request.
const DefaultTimeout = 30 * time.Second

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

// Response is the collector's JSON reply.
type Response struct {
	OK    bool   `json:"ok"`
	ID    int64  `json:"id"`
	Error string `json:"error"`
	Check string `json:"check"`
	Host  string `json:"host"`
	Nonce string `json:"nonce"`
}

// Client posts pings to a collector.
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
	return &http.Client{Timeout: DefaultTimeout}
}

func (c *Client) sleep(d time.Duration) {
	if c.Sleep != nil {
		c.Sleep(d)
		return
	}
	time.Sleep(d)
}

// StatusError is an HTTP rejection from the collector.
type StatusError struct {
	Status int
	Code   string
}

func (e *StatusError) Error() string {
	if e.Code != "" {
		return fmt.Sprintf("HTTP %d %s", e.Status, e.Code)
	}
	return fmt.Sprintf("HTTP %d", e.Status)
}

// IsPermanent reports whether retrying the same request cannot succeed.
func IsPermanent(err error) bool {
	var se *StatusError
	if !errors.As(err, &se) {
		return false
	}
	return se.Status >= 400 && se.Status < 500 &&
		se.Status != http.StatusRequestTimeout && se.Status != http.StatusTooManyRequests
}

// IsAuth reports a rejected token. Queued data is kept so it can be sent after
// the token is fixed.
func IsAuth(err error) bool {
	var se *StatusError
	return errors.As(err, &se) &&
		(se.Status == http.StatusUnauthorized || se.Status == http.StatusForbidden)
}

// Send posts one event. Timestamp is filled with now (µs) if zero.
func (c *Client) Send(ev Event) (*Response, error) {
	if c.Endpoint == "" || c.Token == "" {
		return nil, fmt.Errorf("endpoint and token required")
	}
	ev.Version = SchemaVersion
	if ev.Timestamp == 0 {
		ev.Timestamp = time.Now().UnixMicro()
	}
	payload, err := json.Marshal(ev)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequest(http.MethodPost, strings.TrimRight(c.Endpoint, "/")+"/ping", bytes.NewReader(payload))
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
	parseErr := json.Unmarshal(body, &out)
	if res.StatusCode >= 300 {
		return &out, fmt.Errorf("ping: %w", &StatusError{Status: res.StatusCode, Code: out.Error})
	}
	if parseErr != nil || !out.OK {
		return nil, fmt.Errorf("ping: unexpected response: %s", truncate(string(body), 200))
	}
	return &out, nil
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

// SendWithRetry retries transient failures for about a minute.
func (c *Client) SendWithRetry(ev Event) (*Response, error) {
	if ev.Timestamp == 0 {
		ev.Timestamp = time.Now().UnixMicro() // same event time across attempts
	}
	var last error
	for _, wait := range retrySchedule {
		if wait > 0 {
			c.sleep(wait)
		}
		res, err := c.Send(ev)
		if err == nil || IsPermanent(err) {
			return res, err
		}
		last = err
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
