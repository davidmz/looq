// Package proto renders the Looq text format: plugin output (ARCHITECTURE §3)
// and the request body built from it (§4.1).
package proto

import (
	"math"
	"strconv"
	"strings"
)

// Field is one line on a graph (§3.3).
type Field struct {
	ID       string
	Label    string // empty: no label line, the Hub shows the id
	Counter  bool
	Value    float64 // NaN is sent as U
	Max      string  // a number or another field's id (§3.3); empty: no max line
	Warning  string
	Critical string
}

// Graph is one graph with its fields (§3.2). Zero values mean the Hub default.
type Graph struct {
	ID       string
	Title    string
	VLabel   string
	Category string
	Base     int
	Stack    bool
	Share    bool // the fields are shares of their sum, in %: the Hub divides each by the total
	Interval int  // seconds
	Fields   []Field
}

// WriteTo appends the graph in plugin output format to b.
func (g Graph) WriteTo(b *strings.Builder) {
	line := func(key, value string) {
		if value != "" {
			b.WriteString(key)
			b.WriteByte(' ')
			b.WriteString(value)
			b.WriteByte('\n')
		}
	}
	line("graph", g.ID)
	line("title", g.Title)
	line("vlabel", g.VLabel)
	line("category", g.Category)
	if g.Base != 0 {
		line("base", strconv.Itoa(g.Base))
	}
	if g.Stack {
		line("stack", "yes")
	}
	if g.Share {
		line("share", "yes")
	}
	if g.Interval != 0 {
		line("interval", strconv.Itoa(g.Interval))
	}
	for _, f := range g.Fields {
		line(f.ID+".label", f.Label)
		if f.Counter {
			line(f.ID+".type", "COUNTER")
		}
		line(f.ID+".value", FormatValue(f.Value))
		line(f.ID+".max", f.Max)
		line(f.ID+".warning", f.Warning)
		line(f.ID+".critical", f.Critical)
	}
}

// FormatValue prints v as the shortest exact decimal, NaN as U.
func FormatValue(v float64) string {
	if math.IsNaN(v) {
		return "U"
	}
	return strconv.FormatFloat(v, 'f', -1, 64)
}

// Section is the output of one plugin or built-in group.
type Section struct {
	Plugin string
	Body   string
	// TS is when the section was measured; 0 means the time of its sample. Sections of one
	// sample may differ: a plugin that ran for seconds is stamped with the middle of its run.
	TS int64
}

// Sample is everything collected at one tick (§4.1 @ts); TS is the default time of its sections.
type Sample struct {
	TS       int64
	Sections []Section
}

// Encode renders the sample as @ts blocks: a new @ts line wherever the time of a section differs
// from the one before, so that every measurement carries its own time.
func (s Sample) Encode() []byte {
	var b strings.Builder
	last := int64(-1)
	if len(s.Sections) == 0 {
		b.WriteString("@ts " + strconv.FormatInt(s.TS, 10) + "\n")
	}
	for _, sec := range s.Sections {
		ts := sec.TS
		if ts == 0 {
			ts = s.TS
		}
		if ts != last {
			b.WriteString("@ts " + strconv.FormatInt(ts, 10) + "\n")
			last = ts
		}
		b.WriteString("@plugin " + sec.Plugin + "\n")
		b.WriteString(sec.Body)
		if sec.Body != "" && !strings.HasSuffix(sec.Body, "\n") {
			b.WriteByte('\n')
		}
	}
	return []byte(b.String())
}

// Info describes the agent and the machine (§4.1); it heads every request.
type Info struct {
	Version, OS, OSVersion, Arch, Hostname string
}

// Encode renders the @ lines with agent info, skipping empty values.
func (i Info) Encode() []byte {
	var b strings.Builder
	for _, kv := range [][2]string{
		{"version", i.Version}, {"os", i.OS}, {"os_version", i.OSVersion},
		{"arch", i.Arch}, {"hostname", i.Hostname},
	} {
		if v := strings.Join(strings.Fields(kv[1]), " "); v != "" {
			b.WriteString("@" + kv[0] + " " + v + "\n")
		}
	}
	return []byte(b.String())
}
