package builtin

import (
	"context"
	"errors"
	"log"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"looq/agent/internal/proto"
)

// linux reads /proc, /sys and /dev under root, so tests can use a fake tree.
type linux struct {
	root     string
	pageSize uint64
	statfs   func(path string) (fsStat, error)
	zpool    func(context.Context) ([]byte, error) // nil without ZFS
	warned   map[string]bool
}

type fsStat struct{ blocks, bfree, bavail, size uint64 }

// Groups returns the built-in groups of this OS. cmdTimeout limits the one
// external command, zpool (BUILTIN_METRICS §2.5.1).
func Groups(cmdTimeout time.Duration) []Group {
	l := &linux{pageSize: uint64(os.Getpagesize()), statfs: statfs, warned: map[string]bool{},
		zpool: zpoolCommand(cmdTimeout, "/usr/sbin/zpool", "/sbin/zpool")}
	return l.groups()
}

func (l *linux) groups() []Group {
	return []Group{
		{"cpu", fast, l.cpu},
		{"load", fast, l.load},
		{"memory", fast, l.memory},
		{"swap", fast, l.swap},
		{"uptime", slow, l.uptime},
		{"df", slow, l.df},
		{"diskio", fast, l.diskio},
		{"net", fast, l.net},
		{"neterr", slow, l.neterr},
	}
}

// OSVersion is the distribution and kernel, e.g. "Debian GNU/Linux 12 (bookworm), kernel 6.1.0-18-amd64".
func OSVersion() string { return (&linux{}).osVersion() }

func (l *linux) osVersion() string {
	kernel, _ := l.read("/proc/sys/kernel/osrelease")
	kernel = strings.TrimSpace(kernel)
	for _, p := range []string{"/etc/os-release", "/usr/lib/os-release"} {
		data, err := l.read(p)
		if err != nil {
			continue
		}
		for line := range strings.Lines(data) {
			if v, ok := strings.CutPrefix(strings.TrimSpace(line), "PRETTY_NAME="); ok {
				return strings.Trim(v, `"'`) + ", kernel " + kernel
			}
		}
	}
	return kernel
}

func (l *linux) read(path string) (string, error) {
	b, err := os.ReadFile(filepath.Join(l.root, path))
	return string(b), err
}

func (l *linux) warnOnce(key, format string, args ...any) {
	if !l.warned[key] {
		l.warned[key] = true
		log.Printf(format, args...)
	}
}

// cpu: BUILTIN_METRICS §2.1, §3.1. Ticks are USER_HZ = 100 per second, so
// ticks/N is seconds×100/N and its rate is the percentage of the machine.
func (l *linux) cpu(context.Context) ([]proto.Graph, error) {
	data, err := l.read("/proc/stat")
	if err != nil {
		return nil, err
	}
	var total []string
	n := 0
	for line := range strings.Lines(data) {
		f := strings.Fields(line)
		switch {
		case len(f) == 0:
		case f[0] == "cpu":
			total = f[1:]
		case strings.HasPrefix(f[0], "cpu"):
			n++
		}
	}
	if total == nil || n == 0 {
		return nil, errors.New("/proc/stat: no cpu lines")
	}
	var fields []proto.Field
	// /proc/stat order: user nice system idle iowait irq softirq steal guest guest_nice.
	// guest and guest_nice are already inside user and nice.
	for _, c := range []struct {
		id string
		i  int
	}{{"system", 2}, {"user", 0}, {"nice", 1}, {"irq", 5}, {"softirq", 6}, {"iowait", 4}, {"steal", 7}, {"idle", 3}} {
		if c.i < len(total) {
			v, err := strconv.ParseUint(total[c.i], 10, 64)
			fields = append(fields, counter(c.id, num(float64(v)/float64(n), err)))
		}
	}
	return []proto.Graph{cpuGraph(fields)}, nil
}

func (l *linux) load(context.Context) ([]proto.Graph, error) {
	data, err := l.read("/proc/loadavg")
	if err != nil {
		return nil, err
	}
	f := strings.Fields(data)
	if len(f) < 3 {
		return nil, errors.New("/proc/loadavg: short line")
	}
	return []proto.Graph{loadGraph(parseFloat(f[0]), parseFloat(f[1]), parseFloat(f[2]))}, nil
}

// meminfo returns /proc/meminfo in bytes.
func (l *linux) meminfo() (map[string]float64, error) {
	data, err := l.read("/proc/meminfo")
	if err != nil {
		return nil, err
	}
	m := map[string]float64{}
	for line := range strings.Lines(data) {
		key, rest, ok := strings.Cut(line, ":")
		f := strings.Fields(rest)
		if !ok || len(f) == 0 {
			continue
		}
		v := parseFloat(f[0])
		if len(f) > 1 && f[1] == "kB" {
			v *= 1024
		}
		m[key] = v
	}
	return m, nil
}

// memory: BUILTIN_METRICS §2.3, §3.3.
func (l *linux) memory(context.Context) ([]proto.Graph, error) {
	m, err := l.meminfo()
	if err != nil {
		return nil, err
	}
	total, ok := m["MemTotal"]
	if !ok {
		return nil, errors.New("/proc/meminfo: no MemTotal")
	}
	used, avail := math.NaN(), math.NaN() // kernels before 3.14 lack MemAvailable
	if a, ok := m["MemAvailable"]; ok {
		used, avail = total-a, a
	}
	free, buffers, cached := m["MemFree"], m["Buffers"], m["Cached"]+m["SReclaimable"]
	return []proto.Graph{memoryGraph(used, avail), memoryDetailGraph(
		gauge("apps", total-free-buffers-cached), gauge("buffers", buffers), gauge("cached", cached), gauge("free", free),
	)}, nil
}

// swap: BUILTIN_METRICS §2.4, §3.4. Nothing when no swap is configured.
func (l *linux) swap(context.Context) ([]proto.Graph, error) {
	m, err := l.meminfo()
	if err != nil {
		return nil, err
	}
	total := m["SwapTotal"]
	if total == 0 {
		return nil, nil
	}
	graphs := []proto.Graph{swapGraph(total-m["SwapFree"], m["SwapFree"])}
	data, err := l.read("/proc/vmstat")
	if err != nil {
		return graphs, err
	}
	vm := map[string]float64{}
	for line := range strings.Lines(data) {
		if k, v, ok := strings.Cut(strings.TrimSpace(line), " "); ok {
			vm[k] = parseFloat(v)
		}
	}
	page := float64(l.pageSize)
	return append(graphs, swapIOGraph(vm["pswpin"]*page, vm["pswpout"]*page)), nil
}

func (l *linux) uptime(context.Context) ([]proto.Graph, error) {
	data, err := l.read("/proc/uptime")
	if err != nil {
		return nil, err
	}
	f := strings.Fields(data)
	if len(f) == 0 {
		return nil, errors.New("/proc/uptime: empty")
	}
	return []proto.Graph{uptimeGraph(parseFloat(f[0]))}, nil
}

// df: BUILTIN_METRICS §2.5, §3.6.
func (l *linux) df(ctx context.Context) ([]proto.Graph, error) {
	data, err := l.read("/proc/filesystems")
	if err != nil {
		return nil, err
	}
	block := map[string]bool{} // types that need a device: no proc, tmpfs, overlay, nfs, fuse
	for line := range strings.Lines(data) {
		if f := strings.Fields(line); len(f) == 1 {
			block[f[0]] = true
		}
	}
	data, err = l.read("/proc/self/mounts")
	if err != nil {
		return nil, err
	}
	d := newDF()
	devices := map[string]bool{}
	for line := range strings.Lines(data) {
		f := strings.Fields(line)
		if len(f) < 3 || !block[f[2]] || f[2] == "squashfs" || f[2] == "zfs" || devices[f[0]] {
			continue // ZFS goes by pool below; a device mounted again is a bind mount
		}
		devices[f[0]] = true
		mnt := unescape(f[1])
		st, err := l.statfs(mnt)
		if err != nil {
			l.warnOnce("df "+mnt, "df: skipping %s: %v", mnt, err)
			continue
		}
		d.mount(mnt, st.blocks, st.bfree, st.bavail, st.size)
	}
	if l.zpool != nil {
		out, err := l.zpool(ctx)
		if err != nil {
			l.warnOnce("zpool", "df: zpool list: %v", err)
		}
		d.pools(out)
	}
	return d.graphs(), nil
}

// diskio: BUILTIN_METRICS §2.6, §3.7. Whole disks from /sys/block, ids from
// /dev/disk/by-id so they survive device renames.
func (l *linux) diskio(context.Context) ([]proto.Graph, error) {
	entries, err := os.ReadDir(filepath.Join(l.root, "/sys/block"))
	if err != nil {
		return nil, err
	}
	data, err := l.read("/proc/diskstats")
	if err != nil {
		return nil, err
	}
	stats := map[string][]string{}
	for line := range strings.Lines(data) {
		if f := strings.Fields(line); len(f) >= 13 {
			stats[f[2]] = f
		}
	}
	links := map[string][]string{} // device -> by-id link names
	if byID, err := os.ReadDir(filepath.Join(l.root, "/dev/disk/by-id")); err == nil {
		for _, e := range byID {
			if target, err := os.Readlink(filepath.Join(l.root, "/dev/disk/by-id", e.Name())); err == nil {
				dev := filepath.Base(target)
				links[dev] = append(links[dev], e.Name())
			}
		}
	}
	var disks []disk
	for _, e := range entries {
		dev := e.Name()
		st := stats[dev]
		if st == nil || hasPrefix(dev, "loop", "ram", "zram", "sr", "dm-", "md") {
			continue // virtual devices: their I/O is counted on the disks below
		}
		link := persistentID(links[dev])
		// Fields after major, minor, name: 3 sectors read, 7 sectors written, 10 ms doing I/O.
		// Sectors are always 512 bytes here.
		disks = append(disks, disk{name: dev, ident: link, shown: serial(link),
			read: parseFloat(st[5]) * 512, write: parseFloat(st[9]) * 512, busy: parseFloat(st[12]) / 10})
	}
	return diskGraphs(disks), nil
}

// persistentID picks the by-id link to use: serial-number links first, then
// wwn/eui, then anything else; ties go to the alphabetically first name.
func persistentID(links []string) string {
	rank := func(name string) int {
		switch {
		case hasPrefix(name, "wwn-", "eui.", "nvme-eui."):
			return 1
		case hasPrefix(name, "ata-", "nvme-", "virtio-", "scsi-"):
			return 0
		}
		return 2
	}
	best := ""
	for _, name := range links {
		if best == "" || rank(name) < rank(best) || rank(name) == rank(best) && name < best {
			best = name
		}
	}
	return best
}

// serial shows the identifying part of a by-id link: without the bus prefix
// and the model ("ata-Samsung_SSD_870_EVO_1TB_S6PTNX0R123456" -> "S6PTNX0R123456").
func serial(link string) string {
	_, s, _ := strings.Cut(link, "-")
	if s == "" {
		return ""
	}
	return s[strings.LastIndex(s, "_")+1:]
}

// netdevs reads /proc/net/dev without loopback and container/VM interfaces
// (BUILTIN_METRICS §2.7). Columns: rx bytes 0, errs 2, drop 3; tx bytes 8, errs 10, drop 11.
func (l *linux) netdevs() ([]iface, error) {
	data, err := l.read("/proc/net/dev")
	if err != nil {
		return nil, err
	}
	var ifs []iface
	identities := map[string]string{}
	haveIdentities := false
	if data, err := l.read("/var/lib/looq/docker-networks"); err == nil {
		haveIdentities = true
		for line := range strings.Lines(data) {
			if f := strings.Fields(line); len(f) == 2 {
				identities[f[0]] = f[1]
			}
		}
	}
	for line := range strings.Lines(data) {
		name, rest, ok := strings.Cut(line, ":")
		name = strings.TrimSpace(name)
		f := strings.Fields(rest)
		if !ok || len(f) < 16 || name == "lo" || hasPrefix(name, "veth", "vnet", "tap", "cali") {
			continue
		}
		v := func(i int) float64 { return parseFloat(f[i]) }
		// A Docker bridge the snapshot does not know yet (just created, or the snapshot is older
		// than the agent) waits for it: under its raw name it would leave a graph that goes silent.
		if haveIdentities && identities[name] == "" && dockerBridge(name) {
			continue
		}
		i := iface{name: name, ident: identities[name], in: v(0), out: v(8), inErrors: v(2), outErrors: v(10), inDrops: v(3), outDrops: v(11)}
		if i.ident != "" {
			i.name = i.ident
		}
		ifs = append(ifs, i)
	}
	return ifs, nil
}

// dockerBridge tells the names Docker gives bridges by itself: docker0 and "br-" with the first
// 12 hex digits of the network id. Names set with com.docker.network.bridge.name are not caught.
func dockerBridge(name string) bool {
	if name == "docker0" {
		return true
	}
	id, ok := strings.CutPrefix(name, "br-")
	return ok && len(id) == 12 && strings.Trim(id, "0123456789abcdef") == ""
}

func (l *linux) net(context.Context) ([]proto.Graph, error) {
	ifs, err := l.netdevs()
	return netGraphs(ifs), err
}

func (l *linux) neterr(context.Context) ([]proto.Graph, error) {
	ifs, err := l.netdevs()
	return netErrGraphs(ifs), err
}

func statfs(path string) (fsStat, error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil {
		return fsStat{}, err
	}
	size := uint64(st.Frsize)
	if size == 0 {
		size = uint64(st.Bsize)
	}
	return fsStat{blocks: st.Blocks, bfree: st.Bfree, bavail: st.Bavail, size: size}, nil
}

// unescape decodes the octal escapes of /proc/self/mounts ("\040" is a space).
func unescape(s string) string {
	if !strings.Contains(s, `\`) {
		return s
	}
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+4 <= len(s) {
			if n, err := strconv.ParseUint(s[i+1:i+4], 8, 8); err == nil {
				b.WriteByte(byte(n))
				i += 3
				continue
			}
		}
		b.WriteByte(s[i])
	}
	return b.String()
}
