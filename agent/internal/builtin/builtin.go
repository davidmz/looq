// Package builtin collects the built-in system metrics (BUILTIN_METRICS.md)
// as graphs in the plugin format. Each OS lives in its own *_<goos>.go file
// and provides Groups and OSVersion.
package builtin

import (
	"context"
	"fmt"
	"hash/fnv"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"looq/agent/internal/proto"
)

// Group is one built-in @plugin section with its own period.
type Group struct {
	Name     string
	Interval time.Duration
	Collect  func(context.Context) ([]proto.Graph, error)
}

const (
	fast = 10 * time.Second
	slow = 60 * time.Second // df, uptime, neterr (BUILTIN_METRICS §1)
)

// ID turns a system name into an id (BUILTIN_METRICS §1.1, step 1):
// "/" is root, otherwise runs outside [a-z0-9] become "_".
func ID(name string) string {
	if name == "/" {
		return "root"
	}
	var b strings.Builder
	sep := false
	for _, r := range strings.ToLower(strings.TrimLeft(name, "/")) {
		if r >= 'a' && r <= 'z' || r >= '0' && r <= '9' {
			if sep && b.Len() > 0 {
				b.WriteByte('_')
			}
			sep = false
			b.WriteRune(r)
		} else {
			sep = true
		}
	}
	return b.String()
}

// ids hands out unique ids within one graph set (§1.1, step 2): an empty
// or taken id becomes "h" + FNV-1a of the original name.
type ids map[string]bool

func (u ids) id(name string) string {
	id := ID(name)
	if id == "" || u[id] {
		h := fnv.New32a()
		h.Write([]byte(name))
		id = fmt.Sprintf("h%08x", h.Sum32())
	}
	u[id] = true
	return id
}

func round(v float64, digits int) float64 {
	p := math.Pow(10, float64(digits))
	return math.Round(v*p) / p
}

func gauge(id string, v float64) proto.Field   { return proto.Field{ID: id, Value: v} }
func counter(id string, v float64) proto.Field { return proto.Field{ID: id, Counter: true, Value: v} }

func hasPrefix(s string, prefixes ...string) bool {
	return slices.ContainsFunc(prefixes, func(p string) bool { return strings.HasPrefix(s, p) })
}

func parseFloat(s string) float64 {
	v, err := strconv.ParseFloat(s, 64)
	return num(v, err)
}

// num turns a parse error into U.
func num(v float64, err error) float64 {
	if err != nil {
		return math.NaN()
	}
	return v
}
