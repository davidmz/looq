package plugins

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestInspect(t *testing.T) {
	out := "# comment\nload.value 0.42\ninterval 60\n@ts 1\ngraph disk_root\ninterval 30\nused.value 1\ngraph disk_root\ngraph disk_data\ninterval 0\ninterval x\nfree.value 2"
	body, graphs, interval, dropped := inspect("load", out)
	if want := "# comment\nload.value 0.42\ninterval 60\ngraph disk_root\ninterval 30\nused.value 1\ngraph disk_root\ngraph disk_data\ninterval 0\ninterval x\nfree.value 2\n"; body != want {
		t.Errorf("body %q, want %q", body, want)
	}
	if fmt.Sprint(graphs) != "[load disk_root disk_data]" || interval != 30*time.Second || dropped != 1 {
		t.Errorf("graphs %v interval %v dropped %d", graphs, interval, dropped)
	}

	_, graphs, interval, _ = inspect("p", "graph only\ninterval 5\nx.value 1\n")
	if fmt.Sprint(graphs) != "[only]" || interval != Period {
		t.Errorf("graphs %v interval %v; want [only], intervals below the period raised to it", graphs, interval)
	}
}

func TestInspectReports(t *testing.T) {
	out := "report load\ninterval 3600\ncols Name\tSTATUS\nrow  package\t\n"
	body, graphs, interval, _ := inspect("load", out)
	if body != out || len(graphs) != 0 || interval != time.Hour {
		t.Errorf("body %q, graphs %v, interval %v", body, graphs, interval)
	}

	_, graphs, interval, _ = inspect("load", out+"graph custom\ninterval 30\nx.value 1\n")
	if fmt.Sprint(graphs) != "[custom]" || interval != 30*time.Second {
		t.Errorf("graphs %v, interval %v; want [custom], 30s", graphs, interval)
	}
}

// The tests below run shell scripts; they run on Linux (see README).
func skipWindows(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell plugins need a Unix system")
	}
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

func (l *logs) has(substr string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, s := range l.lines {
		if strings.Contains(s, substr) {
			return true
		}
	}
	return false
}

func setup(t *testing.T, scripts map[string]string) (*Runner, *logs) {
	skipWindows(t)
	dir := t.TempDir()
	for name, body := range scripts {
		write(t, dir, name, body)
	}
	l := &logs{}
	return &Runner{Dir: dir, Timeout: time.Second, Logf: l.logf}, l
}

func write(t *testing.T, dir, name, body string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, name), []byte("#!/bin/sh\n"+body), 0o755); err != nil {
		t.Fatal(err)
	}
}

var t0 = time.Unix(1793630000, 0)

func names(rs []Result) string {
	var s []string
	for _, r := range rs {
		s = append(s, r.Name)
	}
	return strings.Join(s, " ")
}

func TestRunOutputsAndFailures(t *testing.T) {
	r, l := setup(t, map[string]string{
		"load.sh": "echo 'load.value 0.42'\necho warn >&2\n",
		"bad":     "echo 'x.value 1'\nexit 3\n",
		"slow":    "echo 'x.value 1'\nsleep 30\n",
		"empty":   "",
		".hidden": "echo 'x.value 1'\n",
		"backup~": "echo 'x.value 1'\n",
	})
	if err := os.WriteFile(filepath.Join(r.Dir, "README"), []byte("docs"), 0o644); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	res := r.Run(context.Background(), t0)
	if d := time.Since(start); d > 3*time.Second {
		t.Errorf("run took %v: the slow plugin was not killed in time", d)
	}
	if len(res) != 1 || res[0].Name != "load" || res[0].Output != "load.value 0.42\n" {
		t.Fatalf("results %+v, want only load", res)
	}
	if at := res[0].At; at.Before(start) || at.After(time.Now()) {
		t.Errorf("At = %v, want a moment of the run", at)
	}
	if r.Failed != 2 {
		t.Errorf("Failed = %d, want 2 (bad, slow)", r.Failed)
	}
	for _, want := range []string{"plugin load.sh: warn", "plugin bad: exit status 3", "plugin slow: killed after 1s", "README is not executable"} {
		if !l.has(want) {
			t.Errorf("log %q missing in %q", want, l.lines)
		}
	}
}

func TestTimeoutKillsChildren(t *testing.T) {
	r, _ := setup(t, map[string]string{"p": "sleep 30 &\nsleep 30\n"})
	start := time.Now()
	r.Run(context.Background(), t0)
	if d := time.Since(start); d > 3*time.Second {
		t.Errorf("run took %v: a child kept the plugin's stdout open", d)
	}
}

func TestInterval(t *testing.T) {
	r, _ := setup(t, map[string]string{
		"fast": "echo 'x.value 1'\n",
		"slow": "echo 'graph slow\ninterval 60\nx.value 1'\n",
	})
	for i, want := range []string{"fast slow", "fast", "fast", "fast", "fast", "fast", "fast slow"} {
		now := t0.Add(time.Duration(i) * Period)
		if got := names(r.Run(context.Background(), now)); got != want {
			t.Errorf("tick %d: ran %q, want %q", i, got, want)
		}
	}
}

func TestGraphsForOverride(t *testing.T) {
	r, _ := setup(t, map[string]string{
		"memory": "echo 'used.value 1'\n",
		"multi":  "echo 'graph net_eth0\nin.value 1\ngraph cpu\nuser.value 1'\n",
	})
	r.Run(context.Background(), t0)
	if g := r.Graphs(); len(g) != 3 || !g["memory"] || !g["net_eth0"] || !g["cpu"] {
		t.Errorf("graphs %v", g)
	}

	// A failed run keeps the graphs of the last good one, so the built-in
	// graph does not flicker back.
	write(t, r.Dir, "memory", "exit 1\n")
	r.Run(context.Background(), t0.Add(Period))
	if !r.Graphs()["memory"] {
		t.Error("graph forgotten after a failed run")
	}

	// A removed plugin is forgotten.
	os.Remove(filepath.Join(r.Dir, "multi"))
	r.Run(context.Background(), t0.Add(2*Period))
	if g := r.Graphs(); g["cpu"] || g["net_eth0"] {
		t.Errorf("graphs of a removed plugin kept: %v", g)
	}
}

func TestTokenNotPassed(t *testing.T) {
	t.Setenv("LOOQ_TOKEN", "secret")
	t.Setenv("OTHER", "kept")
	r, _ := setup(t, map[string]string{"env": "echo \"t.value ${LOOQ_TOKEN:-none}\"\necho \"o.label $OTHER\"\n"})
	res := r.Run(context.Background(), t0)
	if len(res) != 1 || res[0].Output != "t.value none\no.label kept\n" {
		t.Errorf("results %+v", res)
	}
}

func TestMissingDir(t *testing.T) {
	l := &logs{}
	r := &Runner{Dir: filepath.Join(t.TempDir(), "none"), Timeout: time.Second, Logf: l.logf}
	if res := r.Run(context.Background(), t0); res != nil || !l.has("plugins:") {
		t.Errorf("results %v, logs %q", res, l.lines)
	}
}
