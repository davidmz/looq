package plugins

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// command picks the interpreter by extension (ARCHITECTURE §5.3).
// -ExecutionPolicy Bypass: the default policy on Windows clients is
// Restricted, which would refuse every .ps1; the plugins directory is
// writable by administrators only, so the policy adds nothing there.
func command(ctx context.Context, path string) (*exec.Cmd, procTree) {
	var cmd *exec.Cmd
	switch strings.ToLower(filepath.Ext(path)) {
	case ".ps1":
		cmd = exec.CommandContext(ctx, "powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path)
	case ".cmd", ".bat":
		cmd = exec.CommandContext(ctx, "cmd.exe", "/c", path)
	default:
		cmd = exec.CommandContext(ctx, path)
	}
	t := newProcTree()
	cmd.Cancel = func() error {
		if t.job != 0 && windows.TerminateJobObject(t.job, 1) == nil {
			return nil
		}
		return cmd.Process.Kill()
	}
	cmd.WaitDelay = time.Second
	return cmd, t
}

// procTree is a job object that kills the plugin and everything it started
// on timeout, and when closed.
type procTree struct{ job windows.Handle }

func newProcTree() procTree {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return procTree{}
	}
	info := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{}
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info))); err != nil {
		windows.CloseHandle(job)
		return procTree{}
	}
	return procTree{job: job}
}

// attach puts the started process into the job. Children it starts later
// inherit the job; one started in the few microseconds before is missed.
func (t procTree) attach(p *os.Process) {
	if t.job == 0 {
		return
	}
	h, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(p.Pid))
	if err != nil {
		return
	}
	windows.AssignProcessToJobObject(t.job, h)
	windows.CloseHandle(h)
}

func (t procTree) close() {
	if t.job != 0 {
		windows.CloseHandle(t.job)
	}
}

func executable(fi os.FileInfo) bool {
	switch strings.ToLower(filepath.Ext(fi.Name())) {
	case ".ps1", ".cmd", ".bat", ".exe":
		return true
	}
	return false
}
