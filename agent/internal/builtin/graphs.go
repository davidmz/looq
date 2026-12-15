package builtin

import (
	"context"
	"crypto/md5"
	"encoding/hex"
	"math"
	"os"
	"os/exec"
	"slices"
	"strings"
	"time"

	"looq/agent/internal/proto"
)

// Graph builders shared by all OSes, so ids, titles and units stay the same
// everywhere (BUILTIN_METRICS §1, §3).

func cpuGraph(fields []proto.Field) proto.Graph {
	return proto.Graph{ID: "cpu", Title: "CPU usage", VLabel: "%", Category: "system", Stack: true, Share: true, Fields: fields}
}

func loadGraph(l1, l5, l15 float64) proto.Graph {
	return proto.Graph{ID: "load", Title: "Load average", Category: "system",
		Fields: []proto.Field{gauge("load1", l1), gauge("load5", l5), gauge("load15", l15)}}
}

func memoryGraph(used, available float64) proto.Graph {
	return proto.Graph{ID: "memory", Title: "Memory", VLabel: "bytes", Category: "system", Base: 1024, Stack: true,
		Fields: []proto.Field{gauge("used", used), gauge("available", available)}}
}

func memoryDetailGraph(fields ...proto.Field) proto.Graph {
	return proto.Graph{ID: "memory_detail", Title: "Memory details", VLabel: "bytes", Category: "system", Base: 1024, Stack: true, Fields: fields}
}

func swapGraph(used, free float64) proto.Graph {
	return proto.Graph{ID: "swap", Title: "Swap", VLabel: "bytes", Category: "system", Base: 1024, Stack: true,
		Fields: []proto.Field{gauge("used", used), gauge("free", free)}}
}

func swapIOGraph(in, out float64) proto.Graph {
	return proto.Graph{ID: "swap_io", Title: "Swap activity", VLabel: "bytes/s", Category: "system", Base: 1024,
		Fields: []proto.Field{counter("in", in), counter("out", out)}}
}

func uptimeGraph(seconds float64) proto.Graph {
	return proto.Graph{ID: "uptime", Title: "Uptime", VLabel: "days", Category: "system", Interval: 60,
		Fields: []proto.Field{gauge("uptime", round(seconds/86400, 2))}}
}

// df collects the df graph and the df_<id> graphs (§3.6).
type df struct {
	used   ids
	usage  proto.Graph
	detail []proto.Graph
}

func newDF() *df {
	return &df{used: ids{}, usage: proto.Graph{ID: "df", Title: "Disk usage", VLabel: "%", Category: "disk", Interval: 60}}
}

func (d *df) add(id, label string, pct float64, detail proto.Graph) {
	d.usage.Fields = append(d.usage.Fields, proto.Field{ID: id, Label: label, Value: round(pct, 1), Warning: ">90", Critical: ">95"})
	detail.ID, detail.VLabel, detail.Category, detail.Base, detail.Stack, detail.Interval = "df_"+id, "bytes", "disk", 1024, true, 60
	d.detail = append(d.detail, detail)
}

// mount adds a file system from statfs: block counts and the block size.
func (d *df) mount(mnt string, blocks, bfree, bavail, size uint64) {
	used, free := float64(blocks-bfree)*float64(size), float64(bavail)*float64(size)
	d.add(d.used.id(mnt), mnt, percent(used, used+free), proto.Graph{Title: "Disk " + mnt, Fields: []proto.Field{
		gauge("used", used), gauge("reserved", float64(bfree-bavail)*float64(size)), gauge("free", free),
	}})
}

// pools adds ZFS pools from `zpool list -Hp -o name,size,alloc,free` (§2.5.1).
func (d *df) pools(out []byte) {
	for line := range strings.Lines(string(out)) {
		f := strings.Split(strings.TrimSpace(line), "\t")
		if len(f) != 4 {
			continue
		}
		size, alloc, free := parseFloat(f[1]), parseFloat(f[2]), parseFloat(f[3])
		d.add(d.used.id(f[0]), f[0]+" (zpool)", percent(alloc, size), proto.Graph{Title: "ZFS pool " + f[0],
			Fields: []proto.Field{gauge("used", alloc), gauge("free", free)}})
	}
}

func (d *df) graphs() []proto.Graph {
	if len(d.usage.Fields) == 0 {
		return nil
	}
	return append([]proto.Graph{d.usage}, d.detail...)
}

// zpoolCommand returns a runner for zpool list, or nil when none of paths exists.
func zpoolCommand(timeout time.Duration, paths ...string) func(context.Context) ([]byte, error) {
	for _, p := range paths {
		if _, err := os.Stat(p); err == nil {
			return func(ctx context.Context) ([]byte, error) {
				ctx, cancel := context.WithTimeout(ctx, timeout)
				defer cancel()
				return exec.CommandContext(ctx, p, "list", "-Hp", "-o", "name,size,alloc,free").Output()
			}
		}
	}
	return nil
}

// disk is one physical disk for diskio_<id> and diskbusy (§3.7).
type disk struct {
	name  string  // kernel name: sda, ada0
	ident string  // persistent identifier hashed into the id; empty if none
	shown string  // what the title shows in parentheses
	read  float64 // bytes
	write float64 // bytes
	busy  float64 // hundredths of a second
}

func diskGraphs(disks []disk) []proto.Graph {
	used := ids{}
	var graphs []proto.Graph
	busy := proto.Graph{ID: "diskbusy", Title: "Disk busy", VLabel: "%", Category: "disk"}
	for _, d := range disks {
		id, title := "", "Disk I/O "+d.name
		if d.ident != "" {
			sum := md5.Sum([]byte(d.ident))
			id = hex.EncodeToString(sum[:])[:12]
		}
		if id != "" && !used[id] {
			used[id] = true
			title += " (" + d.shown + ")"
		} else {
			id = used.id(d.name)
		}
		graphs = append(graphs, proto.Graph{ID: "diskio_" + id, Title: title, VLabel: "bytes/s", Category: "disk", Base: 1024,
			Fields: []proto.Field{counter("read", d.read), counter("write", d.write)}})
		busy.Fields = append(busy.Fields, proto.Field{ID: id, Label: d.name, Counter: true, Value: d.busy})
	}
	if len(graphs) == 0 {
		return nil
	}
	return append(graphs, busy)
}

// iface is one network interface's counters (§3.8).
type iface struct {
	name                                   string
	ident                                  string  // Docker network identity, independent of the bridge name
	in, out                                float64 // bytes
	inErrors, outErrors, inDrops, outDrops float64 // packets
}

// ifaceIDs sorts the interfaces and gives each its id.
func ifaceIDs(ifs []iface) []string {
	slices.SortFunc(ifs, func(a, b iface) int { return strings.Compare(a.name, b.name) })
	used := ids{}
	var out []string
	for _, i := range ifs {
		if i.ident != "" {
			sum := md5.Sum([]byte(i.ident))
			out = append(out, "docker_"+hex.EncodeToString(sum[:])[:12])
		} else {
			out = append(out, used.id(i.name))
		}
	}
	return out
}

func netGraphs(ifs []iface) []proto.Graph {
	var graphs []proto.Graph
	for n, id := range ifaceIDs(ifs) {
		graphs = append(graphs, proto.Graph{ID: "net_" + id, Title: "Network " + ifs[n].name, VLabel: "bit/s", Category: "network",
			Fields: []proto.Field{counter("in", ifs[n].in*8), counter("out", ifs[n].out*8)}})
	}
	return graphs
}

func netErrGraphs(ifs []iface) []proto.Graph {
	var graphs []proto.Graph
	for n, id := range ifaceIDs(ifs) {
		i := ifs[n]
		graphs = append(graphs, proto.Graph{ID: "neterr_" + id, Title: "Network errors " + i.name, VLabel: "packets/s",
			Category: "network", Interval: 60, Fields: []proto.Field{
				counter("in_errors", i.inErrors), counter("out_errors", i.outErrors),
				counter("in_drops", i.inDrops), counter("out_drops", i.outDrops),
			}})
	}
	return graphs
}

func percent(part, whole float64) float64 {
	if whole == 0 {
		return math.NaN()
	}
	return part / whole * 100
}
