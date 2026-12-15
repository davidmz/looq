package builtin

import (
	"fmt"
	"strings"
	"sync"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

// Groups returns the built-in groups of this OS. Windows has no external
// command, so the timeout is unused.
func Groups(time.Duration) []Group {
	w := &winsys{
		systemTimes: systemTimes, cpus: cpus, memory: memoryStatus, perf: performanceInfo,
		pageFiles: pageFiles, tickCount: tickCount, drives: fixedDrives, diskPerf: diskPerf,
		ifaces: ifTable, warned: map[string]bool{},
	}
	return w.groups()
}

// OSVersion is e.g. "Windows 11 Pro 25H2, build 26300.1234".
func OSVersion() string {
	v := windows.RtlGetVersion()
	build := fmt.Sprintf("%d.%d.%d", v.MajorVersion, v.MinorVersion, v.BuildNumber)
	k, err := registry.OpenKey(registry.LOCAL_MACHINE, `SOFTWARE\Microsoft\Windows NT\CurrentVersion`, registry.QUERY_VALUE)
	if err != nil {
		return build
	}
	defer k.Close()
	name, _, _ := k.GetStringValue("ProductName")
	if v.BuildNumber >= 22000 {
		// Windows 11 still says "Windows 10" in ProductName.
		name = strings.Replace(name, "Windows 10", "Windows 11", 1)
	}
	if dv, _, err := k.GetStringValue("DisplayVersion"); err == nil {
		name += " " + dv
	}
	if ubr, _, err := k.GetIntegerValue("UBR"); err == nil {
		return fmt.Sprintf("%s, build %d.%d", name, v.BuildNumber, ubr)
	}
	return fmt.Sprintf("%s, build %d", name, v.BuildNumber)
}

// Not in x/sys/windows (BUILTIN_METRICS §6).
var (
	kernel32                 = windows.NewLazySystemDLL("kernel32.dll")
	procGetSystemTimes       = kernel32.NewProc("GetSystemTimes")
	procGetSystemInfo        = kernel32.NewProc("GetSystemInfo")
	procGlobalMemoryStatusEx = kernel32.NewProc("GlobalMemoryStatusEx")
	procGetTickCount64       = kernel32.NewProc("GetTickCount64")
	procGetPerformanceInfo   = kernel32.NewProc("K32GetPerformanceInfo")
	procEnumPageFiles        = kernel32.NewProc("K32EnumPageFilesW")
)

func ft(f windows.Filetime) uint64 { return uint64(f.HighDateTime)<<32 | uint64(f.LowDateTime) }

func systemTimes() (idle, kernel, user uint64, err error) {
	var i, k, u windows.Filetime
	if r, _, e := procGetSystemTimes.Call(uintptr(unsafe.Pointer(&i)), uintptr(unsafe.Pointer(&k)), uintptr(unsafe.Pointer(&u))); r == 0 {
		return 0, 0, 0, fmt.Errorf("GetSystemTimes: %w", e)
	}
	return ft(i), ft(k), ft(u), nil
}

func cpus() uint32 {
	var si struct {
		Arch, _                     uint16
		PageSize                    uint32
		MinAddr, MaxAddr, Mask      uintptr
		NumberOfProcessors, CPUType uint32
		Granularity                 uint32
		Level, Revision             uint16
	}
	procGetSystemInfo.Call(uintptr(unsafe.Pointer(&si)))
	return si.NumberOfProcessors
}

func memoryStatus() (total, avail uint64, err error) {
	var m struct {
		Length, MemoryLoad                       uint32
		TotalPhys, AvailPhys                     uint64
		TotalPageFile, AvailPageFile             uint64
		TotalVirtual, AvailVirtual, AvailExtVirt uint64
	}
	m.Length = uint32(unsafe.Sizeof(m))
	if r, _, e := procGlobalMemoryStatusEx.Call(uintptr(unsafe.Pointer(&m))); r == 0 {
		return 0, 0, fmt.Errorf("GlobalMemoryStatusEx: %w", e)
	}
	return m.TotalPhys, m.AvailPhys, nil
}

func performanceInfo() (perfInfo, error) {
	var p struct {
		Cb                                                 uint32
		CommitTotal, CommitLimit, CommitPeak               uintptr
		PhysicalTotal, PhysicalAvailable, SystemCache      uintptr
		KernelTotal, KernelPaged, KernelNonpaged, PageSize uintptr
		HandleCount, ProcessCount, ThreadCount             uint32
	}
	p.Cb = uint32(unsafe.Sizeof(p))
	if r, _, e := procGetPerformanceInfo.Call(uintptr(unsafe.Pointer(&p)), uintptr(p.Cb)); r == 0 {
		return perfInfo{}, fmt.Errorf("GetPerformanceInfo: %w", e)
	}
	return perfInfo{commitTotal: uint64(p.CommitTotal), commitLimit: uint64(p.CommitLimit), pageSize: uint64(p.PageSize)}, nil
}

// EnumPageFilesW reports through a callback; it is created once and sums
// into pfTotal/pfInUse under pfMu.
var (
	pfOnce           sync.Once
	pfCallback       uintptr
	pfMu             sync.Mutex
	pfTotal, pfInUse uint64
)

func pageFiles() (total, inUse uint64, err error) {
	pfOnce.Do(func() {
		pfCallback = windows.NewCallback(func(_ uintptr, info *struct {
			Cb, Reserved                     uint32
			TotalSize, TotalInUse, PeakUsage uintptr
		}, _ *uint16) uintptr {
			pfTotal += uint64(info.TotalSize)
			pfInUse += uint64(info.TotalInUse)
			return 1 // continue
		})
	})
	pfMu.Lock()
	defer pfMu.Unlock()
	pfTotal, pfInUse = 0, 0
	if r, _, e := procEnumPageFiles.Call(pfCallback, 0); r == 0 {
		return 0, 0, fmt.Errorf("EnumPageFilesW: %w", e)
	}
	return pfTotal, pfInUse, nil
}

func tickCount() uint64 {
	r, _, _ := procGetTickCount64.Call()
	return uint64(r)
}

// fixedDrives lists DRIVE_FIXED letters with their space (§2.5).
func fixedDrives() ([]drive, error) {
	buf := make([]uint16, 254)
	n, err := windows.GetLogicalDriveStrings(uint32(len(buf)), &buf[0])
	if err != nil {
		return nil, err
	}
	var ds []drive
	for i := 0; i < int(n); { // NUL-separated roots: "C:\", "D:\", ...
		j := i
		for j < int(n) && buf[j] != 0 {
			j++
		}
		root := windows.UTF16ToString(buf[i:j])
		i = j + 1
		if root == "" {
			continue
		}
		p, _ := windows.UTF16PtrFromString(root)
		if windows.GetDriveType(p) != windows.DRIVE_FIXED {
			continue
		}
		d := drive{root: root}
		d.err = windows.GetDiskFreeSpaceEx(p, &d.availCaller, &d.total, &d.totalFree)
		ds = append(ds, d)
	}
	return ds, nil
}

const ioctlDiskPerformance = 0x70020 // CTL_CODE(IOCTL_DISK_BASE, 8, METHOD_BUFFERED, FILE_ANY_ACCESS)

// diskPerf opens \\.\C: with no access rights, which needs no privileges (§2.6).
func diskPerf(root string) ([]byte, error) {
	p, _ := windows.UTF16PtrFromString(`\\.\` + strings.TrimSuffix(root, `\`))
	h, err := windows.CreateFile(p, 0, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING, 0, 0)
	if err != nil {
		return nil, err
	}
	defer windows.CloseHandle(h)
	out := make([]byte, 88)
	var n uint32
	if err := windows.DeviceIoControl(h, ioctlDiskPerformance, nil, 0, &out[0], uint32(len(out)), &n, nil); err != nil {
		return nil, err
	}
	return out[:n], nil
}

func ifTable() ([]netRow, error) {
	var t *windows.MibIfTable2
	if err := windows.GetIfTable2Ex(windows.MibIfTableNormal, &t); err != nil {
		return nil, err
	}
	defer windows.FreeMibTable(unsafe.Pointer(t))
	var rows []netRow
	for _, r := range unsafe.Slice(&t.Table[0], t.NumEntries) {
		rows = append(rows, netRow{alias: windows.UTF16ToString(r.Alias[:]), flags: r.InterfaceAndOperStatusFlags,
			in: r.InOctets, out: r.OutOctets, inErrors: r.InErrors, outErrors: r.OutErrors,
			inDiscards: r.InDiscards, outDiscards: r.OutDiscards})
	}
	return rows, nil
}
