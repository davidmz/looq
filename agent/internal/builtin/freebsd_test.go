package builtin

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"os"
	"strconv"
	"testing"
	"time"
)

func u32(v uint32) []byte     { return ne.AppendUint32(nil, v) }
func u64(v uint64) []byte     { return ne.AppendUint64(nil, v) }
func cat(bs ...[]byte) []byte { return bytes.Join(bs, nil) }

// xswdev is struct xswdev of FreeBSD 12+ on 64-bit: version 2, 64-bit dev_t.
func xswdev(nblks, used uint32) []byte {
	return cat(u32(2), u32(0), u64(0x5f), u32(0), u32(nblks), u32(used), u32(0))
}

// ifmib builds struct ifmibdata with the counters the agent reads.
func ifmib(name string, ibytes, obytes, ierrors, oerrors, iqdrops, oqdrops uint64) []byte {
	b := make([]byte, ifmibData+ifDataSize)
	copy(b, name)
	ne.PutUint16(b[ifmibData+6:], ifDataSize)
	for off, v := range map[int]uint64{64: ibytes, 72: obytes, 32: ierrors, 48: oerrors, 96: iqdrops, 104: oqdrops} {
		ne.PutUint64(b[ifmibData+off:], v)
	}
	return b
}

func devstatTable(t *testing.T, ds ...devstat) []byte {
	var buf bytes.Buffer
	buf.Write(u64(42)) // generation
	if err := binary.Write(&buf, ne, ds); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func dev(name string, unit int32, typ uint32, read, write uint64, busy bintime) devstat {
	d := devstat{UnitNumber: unit, DeviceType: typ, BusyTime: busy}
	copy(d.DeviceName[:], name)
	d.Bytes[1], d.Bytes[2] = read, write
	return d
}

func fakeFreeBSD(t *testing.T) (*freebsd, map[string][]byte) {
	confxml, err := os.ReadFile("testdata/freebsd/confxml.xml")
	if err != nil {
		t.Fatal(err)
	}
	sys := map[string][]byte{
		// user nice sys intr idle; 4 CPUs at stathz 128, so ticks×100/512.
		"kern.cp_time":   cat(u64(4096000), u64(1280), u64(512000), u64(25600), u64(256000000)),
		"kern.smp.cpus":  u32(4),
		"kern.clockrate": cat(u32(1000), u32(1000), u32(0), u32(128), u32(8128)),
		"vm.loadavg":     cat(u32(1024), u32(512), u32(2048), u32(0), u64(2048)),
		"hw.pagesize":    u32(4096),

		"vm.stats.vm.v_page_count":      u32(4194304),
		"vm.stats.vm.v_free_count":      u32(262144),
		"vm.stats.vm.v_inactive_count":  u32(786432),
		"vm.stats.vm.v_active_count":    u32(1048576),
		"vm.stats.vm.v_laundry_count":   u32(25600),
		"vm.stats.vm.v_wire_count":      u32(2048000),
		"kstat.zfs.misc.arcstats.size":  u64(4 << 30),
		"kstat.zfs.misc.arcstats.c_min": u64(1 << 30),

		"vm.nswapdev":              u32(2),
		"vm.dmmax":                 u32(32), // ignored: swapinfo(8) shows the full xsw_nblks
		"vm.swap_info/0":           xswdev(524288, 32768),
		"vm.swap_info/1":           xswdev(262144, 0),
		"vm.stats.vm.v_swappgsin":  u64(12800), // counter(9), 64-bit on newer kernels
		"vm.stats.vm.v_swappgsout": u32(25600),

		"kern.boottime":  cat(u64(1793630000-1082592), u64(500000)),
		"kern.osrelease": []byte("12.4-RELEASE-p9\x00"),

		"kern.devstat.version": u32(6),
		"kern.devstat.all": devstatTable(t,
			dev("da", 0, 0x10, 1024, 2048, bintime{0, 1 << 63}),                   // DIRECT|IF_SCSI, no ident
			dev("cd", 0, 0x15, 1, 1, bintime{}),                                   // CDROM
			dev("pass", 0, 0x110, 1, 1, bintime{}),                                // pass-through
			dev("ada", 0, 0x20, 51539607552, 98784247808, bintime{8021, 1 << 62}), // DIRECT|IF_IDE
		),
		"kern.geom.confxml": append(confxml, 0),

		"net.link.generic.system.ifcount": u32(4),
		"net.link.generic.ifdata/1/1":     ifmib("em0", 1234567890050, 154320986265, 1, 2, 152, 3),
		"net.link.generic.ifdata/2/1":     ifmib("lo0", 1000, 1000, 0, 0, 0, 0),
		"net.link.generic.ifdata/4/1":     ifmib("em0.100", 10, 20, 0, 0, 0, 0), // index 3 is gone
	}
	b := &freebsd{
		sysctl: func(name string, args ...int) ([]byte, error) {
			for _, a := range args {
				name += "/" + strconv.Itoa(a)
			}
			if v, ok := sys[name]; ok {
				return v, nil
			}
			return nil, errors.New("no such file or directory")
		},
		mounts: func() ([]mount, error) {
			return []mount{
				{path: "/", fstype: "ufs", local: true, bsize: 4096, blocks: 1000, bfree: 400, bavail: 350},
				{path: "/dev", fstype: "devfs", local: true, bsize: 512, blocks: 1},
				{path: "/tmp", fstype: "tmpfs", local: true, bsize: 4096, blocks: 10, bfree: 5, bavail: 5},
				{path: "/zroot", fstype: "zfs", local: true, bsize: 4096, blocks: 10, bfree: 5, bavail: 5},
				{path: "/mnt/nfs", fstype: "nfs", bsize: 4096, blocks: 10, bfree: 5, bavail: 5},
				{path: "/full", fstype: "ufs", local: true, bsize: 1024, blocks: 100, bfree: 4, bavail: -4},
			}, nil
		},
		zpool: func(context.Context) ([]byte, error) {
			return []byte("zroot\t476104046592\t196636358656\t279467687936\n"), nil
		},
		now:    func() time.Time { return time.Unix(1793630000, 0) },
		warned: map[string]bool{},
	}
	return b, sys
}

// TestFreeBSDCollect compares the output for the sysctl fixtures with
// testdata/freebsd.golden, checked by hand against BUILTIN_METRICS §3 and §4.2.
func TestFreeBSDCollect(t *testing.T) {
	want, err := os.ReadFile("testdata/freebsd.golden")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := fakeFreeBSD(t)
	if got := render(t, b.groups()); got != string(want) {
		t.Errorf("output differs from testdata/freebsd.golden:\n%s", got)
	}
	if v := b.osVersion(); v != "12.4-RELEASE-p9" {
		t.Errorf("osVersion %q", v)
	}
}

// TestDevstatLayout pins struct devstat v6 to the 64-bit C layout
// (sizeof 0x120, offsets as in gopsutil disk_freebsd_amd64.go).
func TestDevstatLayout(t *testing.T) {
	if n := binary.Size(devstat{}); n != 288 {
		t.Fatalf("sizeof(struct devstat) = %d, want 288", n)
	}
	d := dev("ada", 3, 0x20, 0x1111, 0x2222, bintime{0x33, 0x44})
	d.Sequence1 = 0x55
	raw := devstatTable(t, d)[8:]
	for off, want := range map[int]uint64{64 + 8: 0x1111, 64 + 16: 0x2222, 192: 0x33, 200: 0x44} {
		if got := ne.Uint64(raw[off:]); got != want {
			t.Errorf("offset %d: %#x, want %#x", off, got, want)
		}
	}
	for off, want := range map[int]uint32{60: 3, 260: 0x20, 280: 0x55} {
		if got := ne.Uint32(raw[off:]); got != want {
			t.Errorf("offset %d: %#x, want %#x", off, got, want)
		}
	}
	if string(raw[44:47]) != "ada" {
		t.Errorf("device_name at 44: %q", raw[44:60])
	}
	if _, err := parseDevstat(raw[:100]); err == nil {
		t.Error("short table accepted")
	}
}

func TestFreeBSDVariants(t *testing.T) {
	ctx := context.Background()

	// 32-bit long: cp_time long[5] and struct loadavg with a 4-byte fscale.
	b, sys := fakeFreeBSD(t)
	sys["kern.cp_time"] = cat(u32(512), u32(0), u32(0), u32(0), u32(1024))
	sys["vm.loadavg"] = cat(u32(1024), u32(512), u32(2048), u32(2048))
	g, err := b.cpu(ctx)
	if err != nil || g[0].Fields[1].ID != "user" || g[0].Fields[1].Value != 100 || g[0].Fields[4].Value != 200 {
		t.Errorf("cpu with 32-bit long: %+v %v", g, err)
	}
	if g, err := b.load(ctx); err != nil || g[0].Fields[0].Value != 0.5 {
		t.Errorf("load with 32-bit long: %+v %v", g, err)
	}

	// ARC below c_min adds nothing to available.
	sys["kstat.zfs.misc.arcstats.c_min"] = u64(5 << 30)
	g, _ = b.memory(ctx)
	if avail := g[0].Fields[1].Value; avail != (262144+786432)*4096 {
		t.Errorf("available with ARC below c_min: %v", avail)
	}

	// Without ZFS: available is free + inactive, wired as is, no arc field.
	delete(sys, "kstat.zfs.misc.arcstats.size")
	delete(sys, "kstat.zfs.misc.arcstats.c_min")
	g, _ = b.memory(ctx)
	if avail := g[0].Fields[1].Value; avail != (262144+786432)*4096 {
		t.Errorf("available without ZFS: %v", avail)
	}
	if f := g[1].Fields; len(f) != 5 || f[3].ID != "wired" || f[3].Value != 2048000*4096 {
		t.Errorf("memory_detail without ARC: %+v", f)
	}

	// FreeBSD 11 xswdev (version 1, 32-bit dev_t), then no swap at all.
	sys["vm.nswapdev"] = u32(1)
	sys["vm.swap_info/0"] = cat(u32(1), u32(0x5f), u32(0), u32(1024), u32(24))
	g, _ = b.swap(ctx)
	if g[0].Fields[0].Value != 24*4096 || g[0].Fields[1].Value != 1000*4096 {
		t.Errorf("swap from xswdev v1: %+v", g[0].Fields)
	}
	sys["vm.nswapdev"] = u32(0)
	if g, err := b.swap(ctx); g != nil || err != nil {
		t.Errorf("no swap: %+v %v", g, err)
	}

	// A changed if_data layout is reported, not misread.
	sys["net.link.generic.ifdata/1/1"][ifmibData+6] = 0
	if _, err := b.net(ctx); err == nil {
		t.Error("bad ifi_datalen accepted")
	}

	sys["kern.devstat.version"] = u32(7)
	if _, err := b.diskio(ctx); err == nil {
		t.Error("devstat version 7 accepted")
	}

	sys["hw.pagesize"] = []byte{1, 2}
	if _, err := b.memory(ctx); err == nil {
		t.Error("2-byte integer accepted")
	}
}

func TestGeomIdents(t *testing.T) {
	b, sys := fakeFreeBSD(t)
	ids, err := geomIdents(sys["kern.geom.confxml"])
	if err != nil || len(ids) != 1 || ids["ada0"] != "WD-WCC4N7XXXXXX" {
		t.Errorf("got %v %v", ids, err)
	}
	// Without confxml disks still get ids from their names.
	delete(sys, "kern.geom.confxml")
	g, _ := b.diskio(context.Background())
	if g[0].ID != "diskio_ada0" || g[0].Title != "Disk I/O ada0" {
		t.Errorf("got %s %q", g[0].ID, g[0].Title)
	}
}
