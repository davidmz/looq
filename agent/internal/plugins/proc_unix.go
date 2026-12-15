//go:build unix

package plugins

import (
	"context"
	"os"
	"os/exec"
	"syscall"
	"time"
)

func command(ctx context.Context, path string) (*exec.Cmd, procTree) {
	cmd := exec.CommandContext(ctx, path)
	// A process group of its own, so the timeout also kills what the plugin started.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	cmd.WaitDelay = time.Second
	return cmd, procTree{}
}

// procTree needs nothing on Unix: the process group is set up at start.
type procTree struct{}

func (procTree) attach(*os.Process) {}
func (procTree) close()             {}

func executable(fi os.FileInfo) bool { return fi.Mode()&0o111 != 0 }
