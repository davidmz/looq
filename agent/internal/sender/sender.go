// Package sender buffers encoded samples and posts them to the Hub
// (ARCHITECTURE §4.2, §5.5).
package sender

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"log"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	BufferSize   = 360     // one hour of 10 s samples
	BatchSamples = 60      // samples per request
	MaxBody      = 1 << 20 // request body limit (LOOQ_MAX_BODY on the Hub)

	authRetry      = 5 * time.Minute
	pace           = time.Second // at most one request per second (§4.2)
	defaultRetry   = 10 * time.Second
	maxRetryAfter  = time.Hour
	requestTimeout = 30 * time.Second
)

// backoff is the pause after a network error or 5xx; the last step repeats.
var backoff = []time.Duration{1 * time.Second, 2 * time.Second, 5 * time.Second, 10 * time.Second, 30 * time.Second, 60 * time.Second}

// Sender holds the buffer and the one HTTP client used for the whole run.
type Sender struct {
	URL    string // full metrics endpoint
	Token  string
	Header []byte // @ lines with agent info, sent at the top of every request
	Client *http.Client
	Logf   func(format string, args ...any)
	Now    func() time.Time

	mu       sync.Mutex
	buf      []entry
	seq      uint64
	overflow bool // logged the first eviction since the last success
	wake     chan struct{}

	// Used only by the Run goroutine.
	fails      int
	authFailed bool
	down       bool
}

type entry struct {
	seq  uint64
	data []byte
}

func New(url, token string, header []byte) *Sender {
	return &Sender{
		URL: url, Token: token, Header: header,
		Client: &http.Client{Timeout: requestTimeout},
		Logf:   log.Printf,
		Now:    time.Now,
		wake:   make(chan struct{}, 1),
	}
}

// Add queues an encoded sample, evicting the oldest one when the buffer is full.
func (s *Sender) Add(sample []byte) {
	s.mu.Lock()
	if len(s.buf) == BufferSize {
		s.buf = s.buf[1:]
		if !s.overflow {
			s.overflow = true
			s.Logf("buffer full (%d samples), dropping the oldest", BufferSize)
		}
	}
	s.seq++
	s.buf = append(s.buf, entry{s.seq, sample})
	s.mu.Unlock()
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// Len returns the number of buffered samples.
func (s *Sender) Len() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.buf)
}

// Pending returns the body of the next request without sending it, or nil
// when the buffer is empty.
func (s *Sender) Pending() []byte {
	body, _, n := s.batch()
	if n == 0 {
		return nil
	}
	return body
}

// Run sends batches until ctx is done.
func (s *Sender) Run(ctx context.Context) {
	for {
		wait, idle := s.send(ctx)
		if idle {
			select {
			case <-ctx.Done():
				return
			case <-s.wake:
			}
			continue
		}
		t := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			t.Stop()
			return
		case <-t.C:
		}
	}
}

// send posts one batch and returns how long to wait before the next attempt,
// or idle when the buffer is empty.
func (s *Sender) send(ctx context.Context) (wait time.Duration, idle bool) {
	body, last, n := s.batch()
	if n == 0 {
		return 0, true
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.URL, bytes.NewReader(body))
	if err != nil {
		s.Logf("bad hub url: %v", err)
		return authRetry, false
	}
	req.Header.Set("Authorization", "Bearer "+s.Token)
	req.Header.Set("Content-Type", "text/plain; charset=utf-8")
	resp, err := s.Client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return 0, true
		}
		return s.retry(err.Error()), false
	}
	msg := readBody(resp)
	code := resp.StatusCode
	if code < 500 {
		s.fails = 0
		if s.down {
			s.down = false
			s.Logf("hub reachable again")
		}
	}
	switch {
	case code >= 200 && code < 300:
		s.remove(last)
		if s.authFailed {
			s.authFailed = false
			s.Logf("hub accepts the token again")
		}
		return s.next()
	case code == 401 || code == 403:
		if !s.authFailed {
			s.authFailed = true
			s.Logf("hub rejected the token (%s); keeping the buffer, retrying every %v", resp.Status, authRetry)
		}
		return authRetry, false
	case code == 429 || code == 503:
		return s.retryAfter(resp.Header.Get("Retry-After")), false
	case code == 400 || code == 413 || code == 422:
		s.remove(last)
		s.Logf("hub rejected a batch of %d samples, dropped: %s %s", n, resp.Status, msg)
		return s.next()
	default:
		// Other 5xx per §4.2; other 4xx too, since dropping data on a
		// misconfigured URL or proxy would lose it for good.
		return s.retry(resp.Status + " " + msg), false
	}
}

// next paces the following request, or goes idle when nothing is left.
func (s *Sender) next() (time.Duration, bool) {
	if s.Len() > 0 {
		return pace, false
	}
	return 0, true
}

func (s *Sender) retry(reason string) time.Duration {
	if !s.down {
		s.down = true
		s.Logf("cannot send to hub, will retry: %s", reason)
	}
	d := backoff[min(s.fails, len(backoff)-1)]
	s.fails++
	return d
}

func (s *Sender) retryAfter(v string) time.Duration {
	d := defaultRetry
	if n, err := strconv.Atoi(strings.TrimSpace(v)); err == nil {
		d = time.Duration(n) * time.Second
	} else if t, err := http.ParseTime(v); err == nil {
		d = t.Sub(s.Now())
	}
	return min(max(d, pace), maxRetryAfter)
}

// batch takes the oldest samples that fit into one request.
func (s *Sender) batch() (body []byte, last uint64, n int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for len(s.buf) > 0 && len(s.Header)+len(s.buf[0].data) > MaxBody {
		s.Logf("sample of %d bytes exceeds the %d byte body limit, dropped", len(s.buf[0].data), MaxBody)
		s.buf = s.buf[1:]
	}
	body = append([]byte(nil), s.Header...)
	for _, e := range s.buf {
		if n == BatchSamples || len(body)+len(e.data) > MaxBody {
			break
		}
		body = append(body, e.data...)
		last = e.seq
		n++
	}
	return body, last, n
}

// remove drops sent samples. Some may already be gone: Add evicts while a
// request is in flight.
func (s *Sender) remove(last uint64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	i := 0
	for i < len(s.buf) && s.buf[i].seq <= last {
		i++
	}
	s.buf = s.buf[i:]
	s.overflow = false
}

// readBody drains the response so the connection is reused and returns
// the start of it for logs.
func readBody(resp *http.Response) string {
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	return fmt.Sprintf("%.300s", bytes.TrimSpace(b))
}
