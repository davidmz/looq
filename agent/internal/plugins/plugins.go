// Package plugins runs the executables in the plugins directory
// (ARCHITECTURE §5.3) and keeps what the agent needs to know about their
// output: the period from `interval` and the graph ids (§3.2).
package plugins

import (
	"bytes"
	"context"
	"errors"
	"log"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// Period is the agent tick and the default plugin interval.
	Period    = 10 * time.Second
	maxOutput = 1 << 20 // the whole request body is limited to 1 MB
	maxStderr = 64 << 10
)

// Result is the output of one successful plugin run.
type Result struct {
	Name   string // file name without extension: the @plugin name
	Output string
	// At is the middle of the run: a plugin that took seconds measured at neither its start nor
	// its end.
	At time.Time
}

// Runner remembers each plugin's schedule and graphs between ticks.
// Run and Graphs are called from one goroutine.
type Runner struct {
	Dir     string
	Timeout time.Duration
	Logf    func(format string, args ...any)
	Now     func() time.Time // the clock of Result.At; time.Now when nil

	// Failed counts the runs of the last Run that timed out, exited non-zero
	// or wrote too much; their output was dropped.
	Failed int

	plugins map[string]*plugin // by file name
	warned  map[string]bool
	env     []string
}

type plugin struct {
	file     string
	name     string
	next     time.Time
	interval time.Duration
	graphs   []string // from the last successful run
}

// Run starts every plugin that is due at now, in parallel, and returns the
// successful outputs ordered by file name.
func (r *Runner) Run(ctx context.Context, now time.Time) []Result {
	if r.plugins == nil {
		r.plugins = map[string]*plugin{}
		r.warned = map[string]bool{}
		// Plugins do not need the agent's token.
		for _, kv := range os.Environ() {
			if !strings.HasPrefix(kv, "LOOQ_TOKEN=") {
				r.env = append(r.env, kv)
			}
		}
	}
	entries, err := os.ReadDir(r.Dir)
	r.Failed = 0
	if err != nil {
		r.warnOnce(r.Dir, "plugins: %v", err)
		clear(r.plugins)
		return nil
	}
	seen := map[string]bool{}
	var due []*plugin
	for _, e := range entries {
		file := e.Name()
		if strings.HasPrefix(file, ".") || strings.HasSuffix(file, "~") {
			continue
		}
		fi, err := os.Stat(filepath.Join(r.Dir, file)) // plugins may be symlinks
		if err != nil || !fi.Mode().IsRegular() {
			continue
		}
		if !executable(fi) {
			r.warnOnce(file, "plugin %s is not executable, skipped", file)
			continue
		}
		seen[file] = true
		p := r.plugins[file]
		if p == nil {
			p = &plugin{file: file, name: strings.TrimSuffix(file, filepath.Ext(file)), interval: Period}
			r.plugins[file] = p
		}
		if !now.Before(p.next) {
			due = append(due, p)
		}
	}
	for file := range r.plugins {
		if !seen[file] {
			delete(r.plugins, file)
		}
	}

	out := make([]*Result, len(due))
	ok := make([]bool, len(due))
	var wg sync.WaitGroup
	for i, p := range due {
		wg.Go(func() { out[i], ok[i] = r.exec(ctx, p, now) })
	}
	wg.Wait()
	var results []Result
	for i, res := range out {
		if !ok[i] {
			r.Failed++
		}
		if res != nil {
			results = append(results, *res)
		}
	}
	return results
}

// Graphs returns the graph ids plugins produced on their last successful
// run; built-in graphs with these ids are not sent (§3.2).
func (r *Runner) Graphs() map[string]bool {
	ids := map[string]bool{}
	for _, p := range r.plugins {
		for _, id := range p.graphs {
			ids[id] = true
		}
	}
	return ids
}

func (r *Runner) exec(ctx context.Context, p *plugin, now time.Time) (*Result, bool) {
	defer func() { p.next = now.Add(p.interval) }()
	now0 := r.Now
	if now0 == nil {
		now0 = time.Now
	}
	started := now0()
	ctx, cancel := context.WithTimeout(ctx, r.Timeout)
	defer cancel()
	cmd, tree := command(ctx, filepath.Join(r.Dir, p.file))
	defer tree.close()
	cmd.Env = r.env
	stdout, stderr := &capped{limit: maxOutput}, &capped{limit: maxStderr}
	cmd.Stdout, cmd.Stderr = stdout, stderr
	err := cmd.Start()
	if err == nil {
		tree.attach(cmd.Process)
		err = cmd.Wait()
	}
	for line := range strings.Lines(stderr.String()) {
		if line = strings.TrimSpace(line); line != "" {
			r.logf("plugin %s: %s", p.file, line)
		}
	}
	switch {
	case errors.Is(ctx.Err(), context.DeadlineExceeded):
		r.logf("plugin %s: killed after %v, output dropped", p.file, r.Timeout)
		return nil, false
	case err != nil:
		r.logf("plugin %s: %v, output dropped", p.file, err)
		return nil, false
	case stdout.over:
		r.logf("plugin %s: output over %d bytes, dropped", p.file, maxOutput)
		return nil, false
	}
	body, graphs, interval, dropped := inspect(p.name, stdout.String())
	if dropped > 0 {
		r.logf("plugin %s: %d lines starting with @ removed", p.file, dropped)
	}
	p.graphs, p.interval = graphs, interval
	if body == "" {
		return nil, true
	}
	return &Result{Name: p.name, Output: body, At: started.Add(now0().Sub(started) / 2)}, true
}

// inspect is the agent's light pass over plugin output: it drops reserved
// @ lines, turns CRLF into LF and finds the graph ids and the shortest
// interval. Everything else is validated by the Hub.
func inspect(name, out string) (body string, graphs []string, interval time.Duration, dropped int) {
	var b strings.Builder
	current := "" // graph id; lines before the first graph line belong to the default graph
	inReport := false
	minSec := 0
	for line := range strings.Lines(out) {
		t := strings.TrimSpace(line)
		if strings.HasPrefix(t, "@") {
			dropped++
			continue
		}
		b.WriteString(strings.TrimRight(line, "\r\n") + "\n")
		if t == "" || t[0] == '#' {
			continue
		}
		key, value, _ := strings.Cut(t, " ")
		value = strings.TrimSpace(value)
		if key == "report" {
			inReport = true
			continue
		}
		if key == "graph" {
			inReport = false
			current = value
		} else if !inReport && current == "" {
			current = name
		} else if key != "interval" {
			continue
		}
		if !inReport && !slices.Contains(graphs, current) {
			graphs = append(graphs, current)
		}
		if n, err := strconv.Atoi(value); key == "interval" && err == nil && n > 0 && (minSec == 0 || n < minSec) {
			minSec = n
		}
	}
	return b.String(), graphs, max(time.Duration(minSec)*time.Second, Period), dropped
}

func (r *Runner) logf(format string, args ...any) {
	if r.Logf != nil {
		r.Logf(format, args...)
	} else {
		log.Printf(format, args...)
	}
}

func (r *Runner) warnOnce(key, format string, args ...any) {
	if !r.warned[key] {
		r.warned[key] = true
		r.logf(format, args...)
	}
}

// capped keeps the first limit bytes and notes that more were written.
type capped struct {
	bytes.Buffer
	limit int
	over  bool
}

func (c *capped) Write(p []byte) (int, error) {
	if room := c.limit - c.Len(); len(p) > room {
		c.over = true
		c.Buffer.Write(p[:max(room, 0)])
		return len(p), nil
	}
	return c.Buffer.Write(p)
}
