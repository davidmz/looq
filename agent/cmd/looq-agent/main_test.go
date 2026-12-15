package main

import (
	"bytes"
	"context"
	"errors"
	"flag"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"looq/agent/internal/builtin"
	"looq/agent/internal/plugins"
	"looq/agent/internal/proto"
)

func env(m map[string]string) func(string) string { return func(k string) string { return m[k] } }

func TestParseConfig(t *testing.T) {
	tokenFile := filepath.Join(t.TempDir(), "token")
	os.WriteFile(tokenFile, []byte("filetoken\n"), 0o600)

	cfg, err := parseConfig(nil, env(map[string]string{
		"LOOQ_HUB": "https://hub.example.com/", "LOOQ_TOKEN": "envtoken",
		"LOOQ_PLUGINS": "/p", "LOOQ_PLUGIN_TIMEOUT": "2.5",
	}))
	if err != nil || cfg.url != "https://hub.example.com/api/v1/metrics" || cfg.token != "envtoken" ||
		cfg.plugins != "/p" || cfg.timeout != 2500*time.Millisecond {
		t.Errorf("env: %+v %v", cfg, err)
	}

	cfg, err = parseConfig([]string{"--hub", "http://127.0.0.1:8080", "--token-file", tokenFile, "--plugins", "/q", "--plugin-timeout", "7"},
		env(map[string]string{"LOOQ_HUB": "https://other", "LOOQ_TOKEN": "envtoken", "LOOQ_PLUGINS": "/p"}))
	if err != nil || cfg.url != "http://127.0.0.1:8080/api/v1/metrics" || cfg.token != "filetoken" ||
		cfg.plugins != "/q" || cfg.timeout != 7*time.Second {
		t.Errorf("flags: %+v %v", cfg, err)
	}

	cfg, err = parseConfig([]string{"--hub", "https://h"}, env(map[string]string{"LOOQ_TOKEN": "t"}))
	if err != nil || cfg.plugins != defaultPluginsDir() || cfg.timeout != 5*time.Second {
		t.Errorf("defaults: %+v %v", cfg, err)
	}
	if runtime.GOOS == "linux" && cfg.plugins != "/etc/looq/plugins" {
		t.Errorf("linux default plugins dir %q", cfg.plugins)
	}

	// --print needs neither hub nor token.
	if cfg, err := parseConfig([]string{"--print"}, env(nil)); err != nil || !cfg.print || cfg.timeout != 5*time.Second {
		t.Errorf("print: %+v %v", cfg, err)
	}
	if _, err := parseConfig([]string{"--print", "--plugin-timeout", "x"}, env(nil)); err == nil {
		t.Error("print: bad timeout accepted")
	}

	if cfg, err := parseConfig([]string{"--print", "--no-builtin"}, env(nil)); err != nil || !cfg.noBuiltin {
		t.Errorf("no-builtin: %+v %v", cfg, err)
	}

	if cfg, err := parseConfig([]string{"--version"}, env(nil)); err != nil || !cfg.version {
		t.Errorf("version: %+v %v", cfg, err)
	}

	for name, args := range map[string][]string{
		"no hub":       {},
		"bad hub":      {"--hub", "hub.example.com"},
		"no token":     {"--hub", "https://h", "--token-file", ""},
		"missing file": {"--hub", "https://h", "--token-file", filepath.Join(t.TempDir(), "none")},
		"bad timeout":  {"--hub", "https://h", "--plugin-timeout", "0"},
		"token flag":   {"--hub", "https://h", "--token", "x"},
		"extra arg":    {"--hub", "https://h", "x"},
	} {
		e := map[string]string{"LOOQ_TOKEN": "t"}
		if name == "no token" {
			e = nil
		}
		if _, err := parseConfig(args, env(e)); err == nil {
			t.Errorf("%s: no error", name)
		}
	}
	if _, err := parseConfig([]string{"-h"}, env(nil)); !errors.Is(err, flag.ErrHelp) {
		t.Errorf("-h: %v", err)
	}
}

func group(name string, interval time.Duration, ids ...string) builtin.Group {
	return builtin.Group{Name: name, Interval: interval, Collect: func(context.Context) ([]proto.Graph, error) {
		var gs []proto.Graph
		for _, id := range ids {
			gs = append(gs, proto.Graph{ID: id, Fields: []proto.Field{{ID: "v", Value: 1}}})
		}
		return gs, nil
	}}
}

func TestCollectIntervals(t *testing.T) {
	a := &agent{groups: []builtin.Group{group("cpu", 10*time.Second, "cpu"), group("df", time.Minute, "df")}}
	t0 := time.Unix(1793630000, 0)
	var got []string
	for i := 0; i < 7; i++ {
		var names []string
		for _, o := range a.collect(context.Background(), t0.Add(time.Duration(i)*10*time.Second)) {
			names = append(names, o.name)
		}
		got = append(got, strings.Join(names, "+"))
	}
	if want := "cpu+df cpu cpu cpu cpu cpu cpu+df"; strings.Join(got, " ") != want {
		t.Errorf("got %q, want %q", strings.Join(got, " "), want)
	}
}

// fixed is a clock that always says sec: the tests then know what every measurement is stamped with.
func fixed(sec int64) func() time.Time { return func() time.Time { return time.Unix(sec, 0) } }

func TestAssembleOverride(t *testing.T) {
	outs := []output{
		{name: "memory", graphs: []proto.Graph{{ID: "memory", Fields: []proto.Field{{ID: "used", Value: 1}}}, {ID: "memory_detail", Fields: []proto.Field{{ID: "free", Value: 2}}}}},
		{name: "load", graphs: []proto.Graph{{ID: "load", Fields: []proto.Field{{ID: "load1", Value: 0.5}}}}},
	}
	results := []plugins.Result{{Name: "mymem", Output: "graph memory\nused.value 9\n"}, {Name: "load", Output: "graph load\nload1.value 7\n"}}
	s := assemble(time.Unix(100, 0), outs, results, map[string]bool{"memory": true, "load": true})
	want := "@ts 100\n@plugin memory\ngraph memory_detail\nfree.value 2\n" +
		"@plugin mymem\ngraph memory\nused.value 9\n@plugin load\ngraph load\nload1.value 7\n"
	if got := string(s.Encode()); got != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}
}

// TestTickWithPlugin runs a real plugin that replaces a built-in graph.
func TestTickWithPlugin(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell plugins need a Unix system")
	}
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "net"), []byte("#!/bin/sh\necho 'graph net_eth0\nin.value 5'\n"), 0o755)
	a := &agent{
		groups: []builtin.Group{group("net", 10*time.Second, "net_eth0", "net_eth1")},
		runner: &plugins.Runner{Dir: dir, Timeout: time.Second, Now: fixed(100)},
		clock:  fixed(100),
	}
	s := string(a.tick(context.Background(), time.Unix(100, 0)).Encode())
	want := "@ts 100\n@plugin net\ngraph net_eth1\nv.value 1\n@plugin net\ngraph net_eth0\nin.value 5\n"
	if s != want {
		t.Errorf("got\n%s\nwant\n%s", s, want)
	}
}

func TestPrintOnce(t *testing.T) {
	header := []byte("@version test\n@os testos\n")
	a := &agent{
		groups: []builtin.Group{group("cpu", 10*time.Second, "cpu"), group("df", time.Minute, "df")},
		runner: &plugins.Runner{Dir: t.TempDir(), Timeout: time.Second, Now: fixed(1793630000)},
		clock:  fixed(1793630000),
	}
	var out bytes.Buffer
	code := printOnce(context.Background(), a, header, time.Unix(1793630000, 0), &out)
	want := "@version test\n@os testos\n@ts 1793630000\n@plugin cpu\ngraph cpu\nv.value 1\n@plugin df\ngraph df\nv.value 1\n"
	if code != 0 || out.String() != want {
		t.Errorf("exit %d, output\n%s\nwant\n%s", code, out.String(), want)
	}
}

func TestPrintOncePluginFailure(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell plugins need a Unix system")
	}
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "mycpu"), []byte("#!/bin/sh\necho 'graph cpu\nuser.value 5'\n"), 0o755)
	os.WriteFile(filepath.Join(dir, "slow"), []byte("#!/bin/sh\necho 'graph slow\ninterval 300\nx.value 1'\n"), 0o755)
	os.WriteFile(filepath.Join(dir, "bad"), []byte("#!/bin/sh\necho oops >&2\nexit 1\n"), 0o755)
	a := &agent{
		groups: []builtin.Group{group("cpu", 10*time.Second, "cpu", "load")},
		runner: &plugins.Runner{Dir: dir, Timeout: 5 * time.Second, Now: fixed(100)},
		clock:  fixed(100),
	}
	// Every plugin runs once; mycpu replaces the built-in cpu graph.
	var out bytes.Buffer
	code := printOnce(context.Background(), a, nil, time.Unix(100, 0), &out)
	want := "@ts 100\n@plugin cpu\ngraph load\nv.value 1\n@plugin mycpu\ngraph cpu\nuser.value 5\n@plugin slow\ngraph slow\ninterval 300\nx.value 1\n"
	if code != 1 || out.String() != want {
		t.Errorf("exit %d, output\n%s\nwant\n%s", code, out.String(), want)
	}
}

// Every measurement carries the time it was really taken, rounded to a second; sections that
// share a second share one @ts line, and one without a time falls back to the tick.
func TestAssembleStampsEachMeasurement(t *testing.T) {
	tick := time.Unix(100, 0)
	g := func(id string) []proto.Graph {
		return []proto.Graph{{ID: id, Fields: []proto.Field{{ID: "v", Value: 1}}}}
	}
	outs := []output{
		{name: "cpu", graphs: g("cpu"), at: time.Unix(101, 300e6)},       // late wake-up: 101
		{name: "memory", graphs: g("memory"), at: time.Unix(101, 400e6)}, // same second as cpu
		{name: "disk", graphs: g("disk")},                                // no time: the tick
	}
	results := []plugins.Result{{Name: "slow", Output: "graph slow\nv.value 1\n", At: time.Unix(105, 600e6)}}
	got := string(assemble(tick, outs, results, nil).Encode())
	want := "@ts 101\n@plugin cpu\ngraph cpu\nv.value 1\n@plugin memory\ngraph memory\nv.value 1\n" +
		"@ts 100\n@plugin disk\ngraph disk\nv.value 1\n" +
		"@ts 106\n@plugin slow\ngraph slow\nv.value 1\n"
	if got != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}
}

// A built-in read in a late tick is stamped with the clock, not with the tick it was due at.
func TestTickStampsBuiltinsWithTheClock(t *testing.T) {
	a := &agent{
		groups: []builtin.Group{group("cpu", 10*time.Second, "cpu")},
		runner: &plugins.Runner{Dir: t.TempDir(), Timeout: time.Second},
		clock:  fixed(101),
	}
	want := "@ts 101\n@plugin cpu\ngraph cpu\nv.value 1\n"
	if got := string(a.tick(context.Background(), time.Unix(100, 0)).Encode()); got != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}
}

// TestNoBuiltin: only plugins are sent, and a tick with none due is a bare @ts that keeps the host up.
func TestNoBuiltin(t *testing.T) {
	a := newAgent(config{noBuiltin: true, plugins: t.TempDir(), timeout: time.Second})
	if len(a.groups) != 0 {
		t.Fatalf("built-in groups: %d", len(a.groups))
	}
	if got := string(a.tick(context.Background(), time.Unix(100, 0)).Encode()); got != "@ts 100\n" {
		t.Errorf("got %q", got)
	}
	if len(newAgent(config{timeout: time.Second}).groups) == 0 {
		t.Error("built-ins missing without the flag")
	}
}
