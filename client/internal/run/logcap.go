package run

import (
	"fmt"
	"io"
	"sync"
)

// Captured output is bounded so a chatty job still produces an uploadable
// bundle: the first headLimit bytes and the last tailLimit bytes are kept.
const (
	headLimit = 4 << 20
	tailLimit = 16 << 20
)

// capLog is safe for the concurrent stdout and stderr copiers.
type capLog struct {
	mu          sync.Mutex
	w           io.Writer
	head, tail  int
	written     int
	ring        []byte
	overflow    int
	failedWrite error
}

func newCapLog(w io.Writer, head, tail int) *capLog {
	return &capLog{w: w, head: head, tail: tail}
}

// Write never fails: a log problem must not break the job's output.
func (c *capLog) Write(p []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	n := len(p)
	if room := c.head - c.written; room > 0 {
		take := min(room, len(p))
		if _, err := c.w.Write(p[:take]); err != nil {
			c.failedWrite = err
		}
		c.written += take
		p = p[take:]
	}
	c.overflow += len(p)
	c.ring = append(c.ring, p...)
	if len(c.ring) > 2*c.tail {
		c.ring = append(c.ring[:0], c.ring[len(c.ring)-c.tail:]...)
	}
	return n, nil
}

// Flush writes the retained tail.
func (c *capLog) Flush() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.ring) > c.tail {
		c.ring = c.ring[len(c.ring)-c.tail:]
	}
	if skipped := c.overflow - len(c.ring); skipped > 0 {
		if _, err := fmt.Fprintf(c.w, "\n[heimdall: %d bytes omitted]\n", skipped); err != nil {
			return err
		}
	}
	if _, err := c.w.Write(c.ring); err != nil {
		return err
	}
	c.ring, c.overflow = nil, 0
	return c.failedWrite
}
