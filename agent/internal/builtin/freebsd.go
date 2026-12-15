package builtin

// FreeBSD collectors (BUILTIN_METRICS §2). This file has no build tag on
// purpose: the system is reached only through the sysctl and mounts
// functions, so the decoding is tested with byte fixtures on any OS.
// collect_freebsd.go wires in the real calls.

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/xml"
	"errors"
	"fmt"
	"log"
	"slices"
	"strconv"
	"strings"
	"time"

	"looq/agent/internal/proto"
)

type freebsd struct {
	sysctl func(name string, args ...int) ([]byte, error) // unix.SysctlRaw
	mounts func() ([]mount, error)                        // getfsstat(2)
	zpool  func(context.Context) ([]byte, error)          // nil without ZFS
	now    func() time.Time
	warned map[string]bool
}

// mount is one entry of getfsstat(2).
type mount struct {
	path, fstype string
	local        bool
	bsize        uint64
	blocks       uint64
	bfree        uint64
	bavail       int64 // negative when users ate into the root reserve
}

func (b *freebsd) groups() []Group {
	return []Group{
		{"cpu", fast, b.cpu},
		{"load", fast, b.load},
		{"memory", fast, b.memory},
		{"swap", fast, b.swap},
		{"uptime", slow, b.uptime},
		{"df", slow, b.df},
		{"diskio", fast, b.diskio},
		{"net", fast, b.net},
		{"neterr", slow, b.neterr},
	}
}

func (b *freebsd) warnOnce(key, format string, args ...any) {
	if !b.warned[key] {
		b.warned[key] = true
		log.Printf(format, args...)
	}
}

var ne = binary.NativeEndian

// uint reads an integer sysctl of either width (u_int, u_long, counter(9)).
func (b *freebsd) uint(name string) (uint64, error) {
	raw, err := b.sysctl(name)
	if err != nil {
		return 0, fmt.Errorf("%s: %w", name, err)
	}
	switch len(raw) {
	case 4:
		return uint64(ne.Uint32(raw)), nil
	case 8:
		return ne.Uint64(raw), nil
	}
	return 0, fmt.Errorf("%s: unexpected size %d", name, len(raw))
}

// uints reads several integer sysctls, stopping at the first error.
func (b *freebsd) uints(prefix string, names ...string) ([]float64, error) {
	out := make([]float64, len(names))
	for i, n := range names {
		v, err := b.uint(prefix + n)
		if err != nil {
			return nil, err
		}
		out[i] = float64(v)
	}
	return out, nil
}

// word reads a C long or time_t of the size the kernel used.
func word(raw []byte, size int) int64 {
	if size == 4 {
		return int64(int32(ne.Uint32(raw)))
	}
	return int64(ne.Uint64(raw))
}

func cstr(b []byte) string {
	if i := bytes.IndexByte(b, 0); i >= 0 {
		b = b[:i]
	}
	return string(b)
}

func (b *freebsd) osVersion() string {
	raw, _ := b.sysctl("kern.osrelease")
	return cstr(raw)
}

// cpu: kern.cp_time is long[5] in stathz ticks: user, nice, sys, intr, idle.
// Each value becomes seconds×100/N, so its rate is the percentage (§3.1).
func (b *freebsd) cpu(context.Context) ([]proto.Graph, error) {
	raw, err := b.sysctl("kern.cp_time")
	if err != nil {
		return nil, err
	}
	n, err := b.uint("kern.smp.cpus")
	if err != nil {
		return nil, err
	}
	clock, err := b.sysctl("kern.clockrate") // struct clockinfo: hz, tick, spare, stathz, profhz
	if err != nil || len(clock) < 16 {
		return nil, fmt.Errorf("kern.clockrate: %v (%d bytes)", err, len(clock))
	}
	hz := ne.Uint32(clock[12:])
	if hz == 0 {
		hz = ne.Uint32(clock)
	}
	size := len(raw) / 5
	if len(raw)%5 != 0 || size != 4 && size != 8 || n == 0 {
		return nil, fmt.Errorf("kern.cp_time: unexpected size %d", len(raw))
	}
	div := float64(hz) * float64(n) / 100
	var fields []proto.Field
	// kern.cp_time order: user nice system interrupt idle; the graph lists system first.
	for _, c := range []struct {
		id string
		i  int
	}{{"system", 2}, {"user", 0}, {"nice", 1}, {"irq", 3}, {"idle", 4}} {
		fields = append(fields, counter(c.id, float64(word(raw[c.i*size:], size))/div))
	}
	return []proto.Graph{cpuGraph(fields)}, nil
}

// load: struct loadavg { fixpt_t ldavg[3]; long fscale; }.
func (b *freebsd) load(context.Context) ([]proto.Graph, error) {
	raw, err := b.sysctl("vm.loadavg")
	if err != nil {
		return nil, err
	}
	if len(raw) != 16 && len(raw) != 24 {
		return nil, fmt.Errorf("vm.loadavg: unexpected size %d", len(raw))
	}
	scale := float64(word(raw[12:], 4)) // 32-bit long right after ldavg
	if len(raw) == 24 {
		scale = float64(word(raw[16:], 8)) // 64-bit long, aligned to 8
	}
	l := func(i int) float64 { return float64(ne.Uint32(raw[4*i:])) / scale }
	return []proto.Graph{loadGraph(l(0), l(1), l(2))}, nil
}

// memory: page counts × page size (§2.3, §3.3). ARC is inside wired and shown
// apart; the part above its minimum (c_min) counts as available, since ZFS
// gives it back under memory pressure.
func (b *freebsd) memory(context.Context) ([]proto.Graph, error) {
	page, err := b.uint("hw.pagesize")
	if err != nil {
		return nil, err
	}
	c, err := b.uints("vm.stats.vm.", "v_page_count", "v_free_count", "v_inactive_count", "v_active_count", "v_laundry_count", "v_wire_count")
	if err != nil {
		return nil, err
	}
	ps := float64(page)
	total, free, inactive, active, laundry, wired := c[0]*ps, c[1]*ps, c[2]*ps, c[3]*ps, c[4]*ps, c[5]*ps
	avail := free + inactive
	detail := []proto.Field{gauge("active", active), gauge("inactive", inactive), gauge("laundry", laundry)}
	if arc, err := b.uint("kstat.zfs.misc.arcstats.size"); err == nil {
		if cmin, err := b.uint("kstat.zfs.misc.arcstats.c_min"); err == nil {
			avail += max(float64(arc)-float64(cmin), 0)
		}
		detail = append(detail, gauge("wired", max(wired-float64(arc), 0)), gauge("arc", float64(arc)))
	} else {
		detail = append(detail, gauge("wired", wired))
	}
	detail = append(detail, gauge("free", free))
	return []proto.Graph{memoryGraph(total-avail, avail), memoryDetailGraph(detail...)}, nil
}

// swap: vm.swap_info.<n> is struct xswdev, sizes in pages (§2.4). The full
// xsw_nblks is the device size, as swapinfo(8) shows it on a live system;
// kvm_getswapinfo(3) subtracts vm.dmmax, which the kernel does not reserve.
func (b *freebsd) swap(context.Context) ([]proto.Graph, error) {
	page, err := b.uint("hw.pagesize")
	if err != nil {
		return nil, err
	}
	n, err := b.uint("vm.nswapdev")
	if err != nil {
		return nil, err
	}
	var total, used float64
	for i := range int(n) {
		raw, err := b.sysctl("vm.swap_info", i)
		if err != nil {
			return nil, fmt.Errorf("vm.swap_info.%d: %w", i, err)
		}
		// u_int version; dev_t dev; int flags, nblks, used. dev_t is 64-bit
		// from FreeBSD 12 (version 2), 32-bit before (version 1).
		var at int
		switch {
		case len(raw) == 32 && ne.Uint32(raw) == 2:
			at = 20
		case len(raw) == 24 && ne.Uint32(raw) == 2:
			at = 16
		case len(raw) == 20 && ne.Uint32(raw) == 1:
			at = 12
		default:
			return nil, fmt.Errorf("vm.swap_info.%d: unknown xswdev (%d bytes)", i, len(raw))
		}
		total += float64(int32(ne.Uint32(raw[at:])))
		used += float64(int32(ne.Uint32(raw[at+4:])))
	}
	if total == 0 {
		return nil, nil
	}
	ps := float64(page)
	graphs := []proto.Graph{swapGraph(used*ps, (total-used)*ps)}
	io, err := b.uints("vm.stats.vm.", "v_swappgsin", "v_swappgsout")
	if err != nil {
		return graphs, err
	}
	return append(graphs, swapIOGraph(io[0]*ps, io[1]*ps)), nil
}

// uptime: now − kern.boottime (struct timeval).
func (b *freebsd) uptime(context.Context) ([]proto.Graph, error) {
	raw, err := b.sysctl("kern.boottime")
	if err != nil {
		return nil, err
	}
	if len(raw) != 8 && len(raw) != 16 {
		return nil, fmt.Errorf("kern.boottime: unexpected size %d", len(raw))
	}
	boot := word(raw, len(raw)/2)
	return []proto.Graph{uptimeGraph(float64(b.now().Unix() - boot))}, nil
}

// dfSkip are local file systems that are not disks; ZFS goes by pool (§2.5).
var dfSkip = []string{"devfs", "fdescfs", "procfs", "linprocfs", "tmpfs", "nullfs", "zfs"}

func (b *freebsd) df(ctx context.Context) ([]proto.Graph, error) {
	ms, err := b.mounts()
	if err != nil {
		return nil, err
	}
	d := newDF()
	for _, m := range ms {
		if !m.local || slices.Contains(dfSkip, m.fstype) {
			continue
		}
		d.mount(m.path, m.blocks, m.bfree, uint64(max(m.bavail, 0)), m.bsize)
	}
	if b.zpool != nil {
		out, err := b.zpool(ctx)
		if err != nil {
			b.warnOnce("zpool", "df: zpool list: %v", err)
		}
		d.pools(out)
	}
	return d.graphs(), nil
}

// devstat is struct devstat, DEVSTAT_VERSION 6, as laid out on 64-bit
// FreeBSD (sys/sys/devicestat.h; same as gopsutil disk_freebsd_amd64.go).
type devstat struct {
	Sequence0, Allocated, StartCount, EndCount uint32
	BusyFrom                                   bintime
	DevLinks                                   uint64 // STAILQ_ENTRY pointer
	DeviceNumber                               uint32
	DeviceName                                 [16]byte
	UnitNumber                                 int32
	Bytes                                      [4]uint64 // indexed by DEVSTAT_NO_DATA, READ, WRITE, FREE
	Operations                                 [4]uint64
	Duration                                   [4]bintime
	BusyTime                                   bintime
	CreationTime                               bintime
	BlockSize                                  uint32
	_                                          [4]byte
	TagTypes                                   [3]uint64
	Flags, DeviceType, Priority                uint32
	_                                          [4]byte
	ID                                         uint64 // pointer
	Sequence1                                  uint32
	_                                          [4]byte
}

type bintime struct {
	Sec  int64
	Frac uint64 // 1/2^64 s
}

const (
	devstatTypeMask   = 0x00f
	devstatTypeDirect = 0x000
	devstatTypePass   = 0x100
)

// parseDevstat decodes kern.devstat.all: a long generation, then the structs.
func parseDevstat(raw []byte) ([]devstat, error) {
	size := binary.Size(devstat{})
	if len(raw) < 8 || (len(raw)-8)%size != 0 {
		return nil, fmt.Errorf("kern.devstat.all: %d bytes is not a 64-bit devstat v6 table", len(raw))
	}
	out := make([]devstat, (len(raw)-8)/size)
	return out, binary.Read(bytes.NewReader(raw[8:]), ne, out)
}

// geomIdents maps DISK provider names to their ident (serial number) from
// kern.geom.confxml, as `geom disk list` and `diskinfo -s` show it.
func geomIdents(confxml []byte) (map[string]string, error) {
	var mesh struct {
		Classes []struct {
			Name  string `xml:"name"`
			Geoms []struct {
				Providers []struct {
					Name  string `xml:"name"`
					Ident string `xml:"config>ident"`
				} `xml:"provider"`
			} `xml:"geom"`
		} `xml:"class"`
	}
	if err := xml.Unmarshal(bytes.TrimRight(confxml, "\x00"), &mesh); err != nil {
		return nil, err
	}
	ids := map[string]string{}
	for _, c := range mesh.Classes {
		if c.Name != "DISK" {
			continue
		}
		for _, g := range c.Geoms {
			for _, p := range g.Providers {
				if id := strings.TrimSpace(p.Ident); id != "" && id != "(null)" {
					ids[p.Name] = id
				}
			}
		}
	}
	return ids, nil
}

// diskio: whole disks from devstat, ids from the GEOM ident (§2.6, §3.7).
func (b *freebsd) diskio(context.Context) ([]proto.Graph, error) {
	if v, err := b.uint("kern.devstat.version"); err != nil || v != 6 {
		return nil, fmt.Errorf("kern.devstat.version %d (%v), only 6 is known", v, err)
	}
	raw, err := b.sysctl("kern.devstat.all")
	if err != nil {
		return nil, err
	}
	stats, err := parseDevstat(raw)
	if err != nil {
		return nil, err
	}
	idents := map[string]string{}
	if confxml, err := b.sysctl("kern.geom.confxml"); err == nil {
		idents, err = geomIdents(confxml)
		if err != nil {
			b.warnOnce("confxml", "diskio: kern.geom.confxml: %v", err)
		}
	}
	var disks []disk
	for _, s := range stats {
		if s.DeviceType&devstatTypeMask != devstatTypeDirect || s.DeviceType&devstatTypePass != 0 {
			continue
		}
		name := cstr(s.DeviceName[:]) + strconv.Itoa(int(s.UnitNumber))
		busy := float64(s.BusyTime.Sec)*100 + float64(s.BusyTime.Frac)/(1<<64)*100
		disks = append(disks, disk{name: name, ident: idents[name], shown: idents[name],
			read: float64(s.Bytes[1]), write: float64(s.Bytes[2]), busy: busy})
	}
	slices.SortFunc(disks, func(a, b disk) int { return strings.Compare(a.name, b.name) })
	return diskGraphs(disks), nil
}

// ifmib(4): net.link.generic.ifdata.<index>.general is struct ifmibdata,
// with struct if_data (152 bytes, all 64-bit counters) at offset 56.
const (
	ifmibData    = 56
	ifDataSize   = 152
	ifmibGeneral = 1
)

func (b *freebsd) ifaces() ([]iface, error) {
	count, err := b.uint("net.link.generic.system.ifcount")
	if err != nil {
		return nil, err
	}
	var ifs []iface
	for i := 1; i <= int(count); i++ {
		raw, err := b.sysctl("net.link.generic.ifdata", i, ifmibGeneral)
		if err != nil {
			continue // index of a removed interface
		}
		if len(raw) < ifmibData+ifDataSize || ne.Uint16(raw[ifmibData+6:]) != ifDataSize {
			return nil, errors.New("ifmib: unexpected struct ifmibdata layout")
		}
		name := cstr(raw[:16])
		if strings.HasPrefix(name, "lo") {
			continue
		}
		v := func(off int) float64 { return float64(ne.Uint64(raw[ifmibData+off:])) }
		ifs = append(ifs, iface{name: name, in: v(64), out: v(72), inErrors: v(32), outErrors: v(48), inDrops: v(96), outDrops: v(104)})
	}
	return ifs, nil
}

func (b *freebsd) net(context.Context) ([]proto.Graph, error) {
	ifs, err := b.ifaces()
	return netGraphs(ifs), err
}

func (b *freebsd) neterr(context.Context) ([]proto.Graph, error) {
	ifs, err := b.ifaces()
	return netErrGraphs(ifs), err
}
