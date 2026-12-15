package sender

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// hub is a fake Hub that answers with whatever the test sets.
type hub struct {
	*httptest.Server
	mu      sync.Mutex
	status  int
	headers map[string]string
	bodies  []string
	reqs    []*http.Request
	conns   atomic.Int32
}

func newHub(t *testing.T) *hub {
	h := &hub{status: 204}
	h.Server = httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		h.mu.Lock()
		defer h.mu.Unlock()
		h.bodies = append(h.bodies, string(b))
		h.reqs = append(h.reqs, r)
		for k, v := range h.headers {
			w.Header().Set(k, v)
		}
		w.WriteHeader(h.status)
		fmt.Fprint(w, `{"error":{"code":"x","message":"because"}}`)
	}))
	h.Config.ConnState = func(_ net.Conn, st http.ConnState) {
		if st == http.StateNew {
			h.conns.Add(1)
		}
	}
	h.Start()
	t.Cleanup(h.Close)
	return h
}

func (h *hub) set(status int, headers map[string]string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.status, h.headers = status, headers
}

type logs struct {
	mu    sync.Mutex
	lines []string
}

func (l *logs) logf(format string, args ...any) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.lines = append(l.lines, fmt.Sprintf(format, args...))
}

func (l *logs) count(substr string) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	n := 0
	for _, s := range l.lines {
		if strings.Contains(s, substr) {
			n++
		}
	}
	return n
}

func newSender(url string) (*Sender, *logs) {
	s := New(url, "secret", []byte("@version test\n"))
	l := &logs{}
	s.Logf = l.logf
	return s, l
}

func sample(i int) []byte { return []byte(fmt.Sprintf("@ts %d\n@plugin x\nx.value %d\n", i, i)) }

func TestBufferEvictsOldest(t *testing.T) {
	s, l := newSender("http://unused")
	for i := 1; i <= BufferSize+5; i++ {
		s.Add(sample(i))
	}
	if s.Len() != BufferSize {
		t.Fatalf("len %d, want %d", s.Len(), BufferSize)
	}
	body, _, _ := s.batch()
	if !strings.HasPrefix(string(body), "@version test\n@ts 6\n") {
		t.Errorf("oldest kept sample should be 6, body starts %.40q", body)
	}
	if n := l.count("buffer full"); n != 1 {
		t.Errorf("buffer full logged %d times, want 1", n)
	}
}

func TestBatchLimits(t *testing.T) {
	s, l := newSender("http://unused")
	for i := 0; i < 70; i++ {
		s.Add(sample(i))
	}
	_, _, n := s.batch()
	if n != BatchSamples {
		t.Errorf("batch of %d samples, want %d", n, BatchSamples)
	}

	s, l = newSender("http://unused")
	s.Add(make([]byte, MaxBody)) // cannot fit next to the header
	big := []byte(strings.Repeat("x", 150_000))
	for i := 0; i < 10; i++ {
		s.Add(big)
	}
	body, _, n := s.batch()
	if n != 6 || len(body) > MaxBody {
		t.Errorf("batch of %d samples and %d bytes, want 6 within %d", n, len(body), MaxBody)
	}
	if l.count("exceeds") != 1 || s.Len() != 10 {
		t.Errorf("oversized sample not dropped: len %d, logs %v", s.Len(), l.lines)
	}
}

func TestRequestFormatAndKeepAlive(t *testing.T) {
	h := newHub(t)
	s, _ := newSender(h.URL + "/api/v1/metrics")
	for i := 0; i < 3; i++ {
		s.Add(sample(i))
		if _, idle := s.send(context.Background()); !idle {
			t.Fatal("expected idle after 2xx with empty buffer")
		}
	}
	r := h.reqs[0]
	if r.Method != "POST" || r.URL.Path != "/api/v1/metrics" ||
		r.Header.Get("Authorization") != "Bearer secret" ||
		r.Header.Get("Content-Type") != "text/plain; charset=utf-8" {
		t.Errorf("bad request: %s %s %v", r.Method, r.URL, r.Header)
	}
	if want := "@version test\n" + string(sample(0)); h.bodies[0] != want {
		t.Errorf("body %q, want %q", h.bodies[0], want)
	}
	if c := h.conns.Load(); c != 1 {
		t.Errorf("%d connections for 3 requests, want 1 (keep-alive)", c)
	}
}

// TestResponses covers the response table of ARCHITECTURE §4.2. The buffer
// holds one full batch plus one sample, so "left" shows what happened to the batch.
func TestResponses(t *testing.T) {
	now := time.Date(2026, 11, 3, 12, 0, 0, 0, time.UTC)
	const all, sent = BatchSamples + 1, 1
	cases := []struct {
		status  int
		headers map[string]string
		wait    time.Duration
		left    int
		log     string
	}{
		{200, nil, pace, sent, ""},
		{204, nil, pace, sent, ""},
		{401, nil, authRetry, all, "rejected the token"},
		{403, nil, authRetry, all, "rejected the token"},
		{429, map[string]string{"Retry-After": "7"}, 7 * time.Second, all, ""},
		{429, map[string]string{"Retry-After": "0"}, pace, all, ""},
		{503, map[string]string{"Retry-After": now.Add(90 * time.Second).Format(http.TimeFormat)}, 90 * time.Second, all, ""},
		{503, nil, defaultRetry, all, ""},
		{400, nil, pace, sent, `dropped: 400 Bad Request {"error"`},
		{413, nil, pace, sent, "dropped: 413"},
		{422, nil, pace, sent, "dropped: 422"},
		{500, nil, time.Second, all, "will retry: 500"},
		{502, nil, time.Second, all, "will retry: 502"},
		{404, nil, time.Second, all, "will retry: 404"},
	}
	for _, c := range cases {
		t.Run(fmt.Sprint(c.status, c.headers), func(t *testing.T) {
			h := newHub(t)
			h.set(c.status, c.headers)
			s, l := newSender(h.URL)
			s.Now = func() time.Time { return now }
			for i := 0; i < all; i++ {
				s.Add(sample(i))
			}
			if wait, idle := s.send(context.Background()); wait != c.wait || idle {
				t.Errorf("wait %v idle %v, want %v", wait, idle, c.wait)
			}
			if s.Len() != c.left {
				t.Errorf("%d samples left, want %d", s.Len(), c.left)
			}
			if c.log != "" && l.count(c.log) != 1 {
				t.Errorf("log %q not found in %q", c.log, l.lines)
			}
		})
	}
}

func TestAuthLoggedOnce(t *testing.T) {
	h := newHub(t)
	h.set(401, nil)
	s, l := newSender(h.URL)
	s.Add(sample(1))
	for i := 0; i < 3; i++ {
		s.send(context.Background())
	}
	if n := l.count("rejected the token"); n != 1 {
		t.Errorf("logged %d times, want 1", n)
	}
	h.set(200, nil)
	s.send(context.Background())
	if l.count("accepts the token again") != 1 || s.Len() != 0 {
		t.Errorf("recovery: len %d, logs %q", s.Len(), l.lines)
	}
}

func TestBackoff(t *testing.T) {
	h := newHub(t)
	h.set(500, nil)
	s, l := newSender(h.URL)
	s.Add(sample(1))
	var got []time.Duration
	for i := 0; i < 8; i++ {
		w, _ := s.send(context.Background())
		got = append(got, w)
	}
	want := "[1s 2s 5s 10s 30s 1m0s 1m0s 1m0s]"
	if fmt.Sprint(got) != want {
		t.Errorf("backoff %v, want %s", got, want)
	}
	if l.count("will retry") != 1 {
		t.Errorf("outage logged %d times, want 1", l.count("will retry"))
	}
	h.set(200, nil)
	s.send(context.Background())
	if l.count("reachable again") != 1 {
		t.Errorf("recovery not logged: %q", l.lines)
	}
	h.set(500, nil)
	s.Add(sample(2))
	if w, _ := s.send(context.Background()); w != time.Second {
		t.Errorf("backoff not reset after success: %v", w)
	}
}

func TestNetworkError(t *testing.T) {
	h := newHub(t)
	url := h.URL
	h.Close()
	s, l := newSender(url)
	s.Add(sample(1))
	w, idle := s.send(context.Background())
	if w != time.Second || idle || s.Len() != 1 || l.count("will retry") != 1 {
		t.Errorf("wait %v idle %v len %d logs %q", w, idle, s.Len(), l.lines)
	}
}

func TestRunSendsOnAdd(t *testing.T) {
	h := newHub(t)
	s, _ := newSender(h.URL)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Run(ctx); close(done) }()
	s.Add(sample(1))
	deadline := time.Now().Add(5 * time.Second)
	for s.Len() != 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	cancel()
	<-done
	if s.Len() != 0 {
		t.Fatal("Run did not send the sample")
	}
}

func TestPending(t *testing.T) {
	s, _ := newSender("http://unused")
	if s.Pending() != nil {
		t.Error("empty buffer should give nil")
	}
	s.Add(sample(1))
	if got, want := string(s.Pending()), "@version test\n"+string(sample(1)); got != want || s.Len() != 1 {
		t.Errorf("got %q (len %d), want %q with the sample still buffered", got, s.Len(), want)
	}
}
