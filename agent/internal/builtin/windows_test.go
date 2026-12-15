package builtin

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"os"
	"testing"
)

func diskPerfBytes(t *testing.T, p diskPerformance) []byte {
	var buf bytes.Buffer
	if err := binary.Write(&buf, binary.LittleEndian, p); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// fakeWindows reproduces the machine of BUILTIN_METRICS §4.3: 8 CPUs, C:, Ethernet.
func fakeWindows(t *testing.T) *winsys {
	notReady := errors.New("The device is not ready.")
	return &winsys{
		systemTimes: func() (idle, kernel, user uint64, err error) {
			// 100 ns; value = t / (10^5 × 8)
			return 7056835600000, 7056835600000 + 78490168000, 330325864000, nil
		},
		cpus:   func() uint32 { return 8 },
		memory: func() (uint64, uint64, error) { return 16 << 30, 7516192768, nil },
		perf: func() (perfInfo, error) {
			return perfInfo{commitTotal: 3538944, commitLimit: 5242880, pageSize: 4096}, nil
		},
		pageFiles: func() (uint64, uint64, error) { return 1048576, 65536, nil },
		tickCount: func() uint64 { return 266112000 },
		drives: func() ([]drive, error) {
			return []drive{
				{root: `C:\`, total: 514123919360, totalFree: 141893070848, availCaller: 141893070848},
				{root: `D:\`, err: notReady}, // card reader without a card
			}, nil
		},
		diskPerf: func(root string) ([]byte, error) {
			if root != `C:\` {
				return nil, notReady
			}
			return diskPerfBytes(t, diskPerformance{BytesRead: 61203398656, BytesWritten: 90112397312,
				QueryTime: 50000000000, IdleTime: 9877610000}), nil
		},
		ifaces: func() ([]netRow, error) {
			return []netRow{
				{alias: "Loopback Pseudo-Interface 1", flags: 0, in: 1},
				{alias: "Ethernet", flags: ifHardwareInterface, in: 51529180695, out: 12359708193},
				{alias: "Ethernet-WFP Native MAC Layer LightWeight Filter-0000", flags: ifHardwareInterface | ifFilterInterface, in: 1},
			}, nil
		},
		warned: map[string]bool{},
	}
}

// TestWindowsCollect compares the fixture output with testdata/windows.golden,
// checked by hand against BUILTIN_METRICS §3 and §4.3.
func TestWindowsCollect(t *testing.T) {
	want, err := os.ReadFile("testdata/windows.golden")
	if err != nil {
		t.Fatal(err)
	}
	if got := render(t, fakeWindows(t).groups()); got != string(want) {
		t.Errorf("output differs from testdata/windows.golden:\n%s", got)
	}
}

func TestDiskPerformanceLayout(t *testing.T) {
	if n := binary.Size(diskPerformance{}); n != 88 {
		t.Fatalf("sizeof(DISK_PERFORMANCE) = %d, want 88", n)
	}
	raw := diskPerfBytes(t, diskPerformance{BytesWritten: 7, IdleTime: 5, QueryTime: 9, StorageDeviceNumber: 3})
	for off, want := range map[int]uint64{8: 7, 32: 5, 56: 9} {
		if got := binary.LittleEndian.Uint64(raw[off:]); got != want {
			t.Errorf("offset %d: %d, want %d", off, got, want)
		}
	}
	if binary.LittleEndian.Uint32(raw[64:]) != 3 {
		t.Error("StorageDeviceNumber not at 64")
	}
	if _, err := parseDiskPerformance(raw[:40]); err == nil {
		t.Error("short buffer accepted")
	}
}

func TestWindowsNoPageFile(t *testing.T) {
	w := fakeWindows(t)
	w.pageFiles = func() (uint64, uint64, error) { return 0, 0, nil }
	if g, err := w.swap(context.Background()); g != nil || err != nil {
		t.Errorf("no page file: %+v %v", g, err)
	}
}

// TestWindowsDiskBusyReset: busy counts from the first sample, and when the
// disk's statistics restart (IdleTime goes back) or the clock is set back,
// the value drops to 0 so the Hub sees a counter reset instead of a spike.
func TestWindowsDiskBusyReset(t *testing.T) {
	w := fakeWindows(t)
	var q, idle int64
	w.diskPerf = func(string) ([]byte, error) {
		return diskPerfBytes(t, diskPerformance{QueryTime: q, IdleTime: idle}), nil
	}
	const s = 10_000_000               // 1 s in 100 ns
	const q0 = 134_000_000_000_000_000 // QueryTime in 2026: 100 ns since 1601
	steps := []struct {
		q, idle int64
		want    float64 // hundredths of a second
	}{
		{q0, 600 * s, 0}, // first sample: baseline
		{q0 + 10*s, 608 * s, 200},
		{q0 + 20*s, 616 * s, 400},
		{q0 + 30*s, 5 * s, 0}, // statistics restarted: idle went back
		{q0 + 40*s, 13 * s, 200},
		{q0 + 30*s, 21 * s, 0}, // clock set back 10 s
		{q0 + 40*s, 29 * s, 200},
	}
	for i, st := range steps {
		q, idle = st.q, st.idle
		g, err := w.diskio(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		busy := g[len(g)-1].Fields[0]
		if busy.Value != st.want {
			t.Errorf("step %d: busy %v, want %v", i, busy.Value, st.want)
		}
	}
}
