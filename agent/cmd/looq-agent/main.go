// Command looq-agent collects built-in metrics and plugin output every
// 10 seconds and pushes them to the Looq Hub (docs/ARCHITECTURE.md §5).
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"

	"looq/agent/internal/builtin"
	"looq/agent/internal/plugins"
	"looq/agent/internal/proto"
	"looq/agent/internal/sender"
)

// version is set at build time: -ldflags "-X main.version=0.1.0".
var version = "dev"

type config struct {
	url       string // metrics endpoint
	token     string
	plugins   string
	timeout   time.Duration
	version   bool
	print     bool // collect once, print the request body, exit
	noBuiltin bool // plugins only: a second agent for a host of non-machine metrics
}

func main() {
	service := startService() // started by the Windows service manager; logs go to the event log
	cfg, err := parseConfig(os.Args[1:], os.Getenv)
	if errors.Is(err, flag.ErrHelp) {
		return
	}
	if err != nil {
		if service {
			log.Printf("looq-agent: %v", err)
		}
		fmt.Fprintln(os.Stderr, "looq-agent:", err)
		os.Exit(2)
	}
	if cfg.version {
		fmt.Println(version)
		return
	}
	if service {
		runService(func(ctx context.Context) { run(ctx, cfg) })
		return
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if cfg.print {
		code := printOnce(ctx, newAgent(cfg), hostInfo(), time.Now(), os.Stdout)
		stop()
		os.Exit(code)
	}
	run(ctx, cfg)
}

// parseConfig reads flags with environment fallbacks (ARCHITECTURE §5.1).
// The token is never a flag: arguments are visible to everyone in ps.
func parseConfig(args []string, getenv func(string) string) (config, error) {
	or := func(v, def string) string {
		if v != "" {
			return v
		}
		return def
	}
	fs := flag.NewFlagSet("looq-agent", flag.ContinueOnError)
	hub := fs.String("hub", getenv("LOOQ_HUB"), "Hub URL, e.g. https://looq.example.com (env LOOQ_HUB)")
	tokenFile := fs.String("token-file", "", "file with the host token (or the token itself in env LOOQ_TOKEN)")
	dir := fs.String("plugins", or(getenv("LOOQ_PLUGINS"), defaultPluginsDir()), "plugins directory (env LOOQ_PLUGINS)")
	timeout := fs.String("plugin-timeout", or(getenv("LOOQ_PLUGIN_TIMEOUT"), "5"), "plugin timeout, seconds (env LOOQ_PLUGIN_TIMEOUT)")
	showVersion := fs.Bool("version", false, "print the version and exit")
	noBuiltin := fs.Bool("no-builtin", false, "send no built-in metrics, only plugins; the host still stays up")
	printMode := fs.Bool("print", false, "collect once, print the body that would be sent to the hub and exit; needs no hub or token")
	if err := fs.Parse(args); err != nil {
		return config{}, err
	}
	if fs.NArg() > 0 {
		return config{}, fmt.Errorf("unexpected argument %q", fs.Arg(0))
	}
	if *showVersion {
		return config{version: true}, nil
	}

	sec, err := strconv.ParseFloat(*timeout, 64)
	if err != nil || sec <= 0 {
		return config{}, fmt.Errorf("bad plugin timeout %q, want seconds", *timeout)
	}
	cfg := config{plugins: *dir, timeout: time.Duration(sec * float64(time.Second)), print: *printMode, noBuiltin: *noBuiltin}
	if cfg.print {
		return cfg, nil
	}

	u, err := url.Parse(*hub)
	if *hub == "" || err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		return config{}, fmt.Errorf("need --hub or LOOQ_HUB as http(s)://host, got %q", *hub)
	}
	cfg.url = strings.TrimRight(*hub, "/") + "/api/v1/metrics"

	if *tokenFile != "" {
		b, err := os.ReadFile(*tokenFile)
		if err != nil {
			return config{}, err
		}
		cfg.token = strings.TrimSpace(string(b))
	} else {
		cfg.token = strings.TrimSpace(getenv("LOOQ_TOKEN"))
	}
	if cfg.token == "" {
		return config{}, errors.New("need --token-file or LOOQ_TOKEN")
	}
	return cfg, nil
}

func defaultPluginsDir() string {
	switch runtime.GOOS {
	case "windows":
		return filepath.Join(os.Getenv("ProgramData"), "Looq", "plugins")
	case "freebsd":
		return "/usr/local/etc/looq/plugins"
	}
	return "/etc/looq/plugins"
}

func run(ctx context.Context, cfg config) {
	if strings.HasPrefix(cfg.url, "http:") {
		log.Printf("warning: the hub URL is not https, the token goes in clear text")
	}
	snd := sender.New(cfg.url, cfg.token, hostInfo())
	go snd.Run(ctx)
	a := newAgent(cfg)
	log.Printf("looq-agent %s: hub %s, plugins %s", version, cfg.url, cfg.plugins)
	for {
		// Ticks fall on multiples of the period, so timestamps are round.
		next := time.Now().Truncate(plugins.Period).Add(plugins.Period)
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Until(next)):
		}
		snd.Add(a.tick(ctx, next).Encode())
	}
}

// printOnce is --print (ARCHITECTURE §5.1): one tick of a fresh agent, so all
// groups and plugins run, written out as the sender would post it. The exit
// code is 1 when a plugin failed.
func printOnce(ctx context.Context, a *agent, header []byte, now time.Time, w io.Writer) int {
	snd := sender.New("", "", header)
	snd.Add(a.tick(ctx, now).Encode())
	w.Write(snd.Pending())
	if a.runner.Failed > 0 {
		return 1
	}
	return 0
}

func hostInfo() []byte {
	host, _ := os.Hostname()
	return proto.Info{Version: version, OS: runtime.GOOS, OSVersion: builtin.OSVersion(), Arch: runtime.GOARCH, Hostname: host}.Encode()
}

// newAgent builds the agent. Without built-ins a tick may carry no section at
// all; it still goes out as a bare @ts, which keeps the host up on the Hub.
func newAgent(cfg config) *agent {
	a := &agent{runner: &plugins.Runner{Dir: cfg.plugins, Timeout: cfg.timeout}}
	if !cfg.noBuiltin {
		a.groups = builtin.Groups(cfg.timeout)
	}
	return a
}

// agent builds one sample per tick from built-in groups and plugins.
type agent struct {
	groups []builtin.Group
	runner *plugins.Runner
	last   map[string]time.Time // when each group was last collected
	errs   map[string]string    // last error logged per group
	clock  func() time.Time     // time.Now when nil; tests fix it
}

func (a *agent) now() time.Time {
	if a.clock != nil {
		return a.clock()
	}
	return time.Now()
}

type output struct {
	name   string
	graphs []proto.Graph
	at     time.Time // the middle of the read
}

func (a *agent) tick(ctx context.Context, ts time.Time) proto.Sample {
	// Built-ins are read right at ts, while plugins (which may take seconds) run.
	done := make(chan []output)
	go func() { done <- a.collect(ctx, ts) }()
	results := a.runner.Run(ctx, ts)
	return assemble(ts, <-done, results, a.runner.Graphs())
}

// collect runs the built-in groups that are due.
func (a *agent) collect(ctx context.Context, ts time.Time) []output {
	if a.last == nil {
		a.last, a.errs = map[string]time.Time{}, map[string]string{}
	}
	var outs []output
	for _, g := range a.groups {
		if last, ok := a.last[g.Name]; ok && ts.Sub(last) < g.Interval {
			continue
		}
		a.last[g.Name] = ts
		started := a.now()
		graphs, err := g.Collect(ctx)
		msg := ""
		if err != nil {
			msg = err.Error()
		}
		if msg != a.errs[g.Name] {
			a.errs[g.Name] = msg
			if msg != "" {
				log.Printf("built-in %s: %s", g.Name, msg)
			}
		}
		outs = append(outs, output{g.Name, graphs, started.Add(a.now().Sub(started) / 2)})
	}
	return outs
}

// stamp is the time of a measurement in whole seconds: when it was really taken, because a rate
// divides by the time between two of them and a late wake-up must not count as a faster tick.
// Without a time (tests, --print) it is the tick's.
func stamp(at, tick time.Time) int64 {
	if at.IsZero() {
		return tick.Unix()
	}
	return at.Round(time.Second).Unix()
}

// assemble renders the sample. A built-in graph whose id a plugin produced
// is left out: the plugin replaces it (ARCHITECTURE §3.2).
func assemble(ts time.Time, outs []output, results []plugins.Result, override map[string]bool) proto.Sample {
	s := proto.Sample{TS: ts.Unix()}
	for _, o := range outs {
		var b strings.Builder
		for _, g := range o.graphs {
			if !override[g.ID] {
				g.WriteTo(&b)
			}
		}
		if b.Len() > 0 {
			s.Sections = append(s.Sections, proto.Section{Plugin: o.name, Body: b.String(), TS: stamp(o.at, ts)})
		}
	}
	for _, r := range results {
		s.Sections = append(s.Sections, proto.Section{Plugin: r.Name, Body: r.Output, TS: stamp(r.At, ts)})
	}
	return s
}
