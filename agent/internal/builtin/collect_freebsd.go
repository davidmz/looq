package builtin

import (
	"time"

	"golang.org/x/sys/unix"
)

// Groups returns the built-in groups of this OS. cmdTimeout limits the one
// external command, zpool (BUILTIN_METRICS §2.5.1).
func Groups(cmdTimeout time.Duration) []Group {
	b := &freebsd{sysctl: unix.SysctlRaw, mounts: getMounts, now: time.Now, warned: map[string]bool{},
		zpool: zpoolCommand(cmdTimeout, "/sbin/zpool", "/usr/local/sbin/zpool")}
	return b.groups()
}

// OSVersion is the kernel release, e.g. "12.4-RELEASE-p9".
func OSVersion() string { return (&freebsd{sysctl: unix.SysctlRaw}).osVersion() }

// getMounts lists file systems with getfsstat(2), using cached statistics
// (MNT_NOWAIT) so a hung network mount cannot block the agent.
func getMounts() ([]mount, error) {
	n, err := unix.Getfsstat(nil, unix.MNT_NOWAIT)
	if err != nil {
		return nil, err
	}
	buf := make([]unix.Statfs_t, n+8) // room for mounts added in between
	n, err = unix.Getfsstat(buf, unix.MNT_NOWAIT)
	if err != nil {
		return nil, err
	}
	ms := make([]mount, 0, n)
	for _, st := range buf[:n] {
		ms = append(ms, mount{
			path: cstr(st.Mntonname[:]), fstype: cstr(st.Fstypename[:]), local: st.Flags&unix.MNT_LOCAL != 0,
			bsize: st.Bsize, blocks: st.Blocks, bfree: st.Bfree, bavail: st.Bavail,
		})
	}
	return ms, nil
}
