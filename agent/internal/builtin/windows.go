package builtin

// Windows collectors (BUILTIN_METRICS §2). Like freebsd.go this file has no
// build tag: the system is reached only through the functions in winsys, so
// the derivations are tested with fixtures on any OS. collect_windows.go
// wires in the real calls.

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"log"

	"looq/agent/internal/proto"
)

type winsys struct {
	systemTimes func() (idle, kernel, user uint64, err error) // GetSystemTimes, 100 ns
	cpus        func() uint32                                 // GetSystemInfo dwNumberOfProcessors
	memory      func() (total, avail uint64, err error)       // GlobalMemoryStatusEx
	perf        func() (perfInfo, error)                      // GetPerformanceInfo
	pageFiles   func() (total, inUse uint64, err error)       // EnumPageFilesW, pages
	tickCount   func() uint64                                 // GetTickCount64, ms
	drives      func() ([]drive, error)                       // fixed drives with GetDiskFreeSpaceExW
	diskPerf    func(root string) ([]byte, error)             // IOCTL_DISK_PERFORMANCE output
	ifaces      func() ([]netRow, error)                      // GetIfTable2Ex
	warned      map[string]bool
	busyBase    map[string]busyBase // per drive, see busy
}

type perfInfo struct {
	commitTotal, commitLimit uint64 // pages
	pageSize                 uint64
}

// drive is a DRIVE_FIXED letter with GetDiskFreeSpaceExW numbers in bytes.
type drive struct {
	root                          string // "C:\"
	total, totalFree, availCaller uint64
	err                           error
}

// netRow is the part of MIB_IF_ROW2 the agent uses.
type netRow struct {
	alias                                                 string
	flags                                                 uint8 // InterfaceAndOperStatusFlags
	in, out, inErrors, outErrors, inDiscards, outDiscards uint64
}

const (
	ifHardwareInterface = 1 << 0
	ifFilterInterface   = 1 << 1
)

func (w *winsys) groups() []Group {
	return []Group{
		{"cpu", fast, w.cpu},
		{"memory", fast, w.memoryGraphs},
		{"swap", fast, w.swap},
		{"uptime", slow, w.uptime},
		{"df", slow, w.df},
		{"diskio", fast, w.diskio},
		{"net", fast, w.net},
		{"neterr", slow, w.neterr},
	}
}

func (w *winsys) warnOnce(key, format string, args ...any) {
	if !w.warned[key] {
		w.warned[key] = true
		log.Printf(format, args...)
	}
}

// cpu: kernel time includes idle, so system = kernel − idle. Values are
// 100 ns / (10^5 × N): seconds×100/N, whose rate is the percentage (§3.1).
func (w *winsys) cpu(context.Context) ([]proto.Graph, error) {
	idle, kernel, user, err := w.systemTimes()
	if err != nil {
		return nil, err
	}
	n := w.cpus()
	if n == 0 {
		return nil, errors.New("no processors")
	}
	div := 1e5 * float64(n)
	return []proto.Graph{cpuGraph([]proto.Field{
		counter("system", float64(kernel-idle)/div),
		counter("user", float64(user)/div),
		counter("idle", float64(idle)/div),
	})}, nil
}

// memoryGraphs: memory from GlobalMemoryStatusEx, commit from GetPerformanceInfo (§3.3).
func (w *winsys) memoryGraphs(context.Context) ([]proto.Graph, error) {
	total, avail, err := w.memory()
	if err != nil {
		return nil, err
	}
	graphs := []proto.Graph{memoryGraph(float64(total-avail), float64(avail))}
	p, err := w.perf()
	if err != nil {
		return graphs, err
	}
	ps := float64(p.pageSize)
	return append(graphs, proto.Graph{ID: "commit", Title: "Commit charge", VLabel: "bytes", Category: "system", Base: 1024,
		Fields: []proto.Field{commitUsed(float64(p.commitTotal) * ps), gauge("limit", float64(p.commitLimit)*ps)}}), nil
}

// commitUsed is measured against the commit limit, so thresholds can be set in percent of it.
func commitUsed(v float64) proto.Field {
	f := gauge("used", v)
	f.Max = "limit"
	return f
}

// swap: page files summed, pages × page size; none configured, no graph (§3.4).
func (w *winsys) swap(context.Context) ([]proto.Graph, error) {
	total, inUse, err := w.pageFiles()
	if err != nil || total == 0 {
		return nil, err
	}
	p, err := w.perf()
	if err != nil {
		return nil, err
	}
	ps := float64(p.pageSize)
	return []proto.Graph{swapGraph(float64(inUse)*ps, float64(total-inUse)*ps)}, nil
}

func (w *winsys) uptime(context.Context) ([]proto.Graph, error) {
	return []proto.Graph{uptimeGraph(float64(w.tickCount() / 1000))}, nil
}

// df: per drive letter; reserved is what quotas hide from the caller (§2.5).
func (w *winsys) df(context.Context) ([]proto.Graph, error) {
	ds, err := w.drives()
	if err != nil {
		return nil, err
	}
	d := newDF()
	for _, dr := range ds {
		if dr.err != nil {
			w.warnOnce("df "+dr.root, "df: skipping %s: %v", dr.root, dr.err)
			continue
		}
		d.mount(dr.root, dr.total, dr.totalFree, dr.availCaller, 1)
	}
	return d.graphs(), nil
}

// diskPerformance is DISK_PERFORMANCE (winioctl.h), 88 bytes.
type diskPerformance struct {
	BytesRead, BytesWritten, ReadTime, WriteTime, IdleTime int64
	ReadCount, WriteCount, QueueDepth, SplitCount          uint32
	QueryTime                                              int64
	StorageDeviceNumber                                    uint32
	StorageManagerName                                     [8]uint16
	_                                                      [4]byte
}

func parseDiskPerformance(raw []byte) (diskPerformance, error) {
	var p diskPerformance
	if len(raw) < binary.Size(p) {
		return p, fmt.Errorf("DISK_PERFORMANCE: %d bytes", len(raw))
	}
	return p, binary.Read(bytes.NewReader(raw), binary.LittleEndian, &p)
}

// diskio: per drive letter, which is a stable id already (§3.7). Busy is
// QueryTime − IdleTime in 100 ns, sent as hundredths of a second.
func (w *winsys) diskio(context.Context) ([]proto.Graph, error) {
	ds, err := w.drives()
	if err != nil {
		return nil, err
	}
	var disks []disk
	for _, dr := range ds {
		raw, err := w.diskPerf(dr.root)
		if err == nil {
			var p diskPerformance
			if p, err = parseDiskPerformance(raw); err == nil {
				disks = append(disks, disk{name: dr.root, read: float64(p.BytesRead), write: float64(p.BytesWritten),
					busy: float64(w.busy(dr.root, p)) / 1e5})
				continue
			}
		}
		w.warnOnce("diskio "+dr.root, "diskio: skipping %s: %v", dr.root, err)
	}
	return diskGraphs(disks), nil
}

// busy returns the disk's busy time in 100 ns since the agent first saw it.
// QueryTime is wall-clock time since 1601 and IdleTime counts from when the
// disk's statistics started, so QueryTime − IdleTime has no meaningful zero:
// when the statistics restart (disk re-attached, driver restarted), IdleTime
// drops and the difference would jump up by all the idle time before. So the
// difference is taken from a baseline that restarts whenever IdleTime goes
// back; the value then drops to 0, which the Hub treats as a counter reset.
// The baseline also restarts with the agent, costing one point per disk.
func (w *winsys) busy(root string, p diskPerformance) int64 {
	if w.busyBase == nil {
		w.busyBase = map[string]busyBase{}
	}
	b, ok := w.busyBase[root]
	if !ok || p.IdleTime < b.idle || p.QueryTime-p.IdleTime < b.base {
		b.base = p.QueryTime - p.IdleTime
	}
	b.idle = p.IdleTime
	w.busyBase[root] = b
	return p.QueryTime - p.IdleTime - b.base
}

type busyBase struct{ base, idle int64 }

// netIfaces keeps hardware interfaces that are not filter drivers (§2.7).
func (w *winsys) netIfaces() ([]iface, error) {
	rows, err := w.ifaces()
	if err != nil {
		return nil, err
	}
	var ifs []iface
	for _, r := range rows {
		if r.flags&ifHardwareInterface == 0 || r.flags&ifFilterInterface != 0 {
			continue
		}
		ifs = append(ifs, iface{name: r.alias, in: float64(r.in), out: float64(r.out),
			inErrors: float64(r.inErrors), outErrors: float64(r.outErrors),
			inDrops: float64(r.inDiscards), outDrops: float64(r.outDiscards)})
	}
	return ifs, nil
}

func (w *winsys) net(context.Context) ([]proto.Graph, error) {
	ifs, err := w.netIfaces()
	return netGraphs(ifs), err
}

func (w *winsys) neterr(context.Context) ([]proto.Graph, error) {
	ifs, err := w.netIfaces()
	return netErrGraphs(ifs), err
}
