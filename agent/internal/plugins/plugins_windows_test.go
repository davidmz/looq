package plugins

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func winSetup(t *testing.T, files map[string]string) (*Runner, *logs) {
	dir := t.TempDir()
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	l := &logs{}
	return &Runner{Dir: dir, Timeout: 5 * time.Second, Logf: l.logf}, l
}

func TestWindowsInterpreters(t *testing.T) {
	r, l := winSetup(t, map[string]string{
		"load.cmd":  "@echo off\r\necho load.value 0.42\r\necho warn 1>&2\r\n",
		"ps.ps1":    "Write-Output 'graph ps_graph'\nWrite-Output 'x.value 1'\n",
		"bad.bat":   "@echo off\r\necho x.value 1\r\nexit /b 3\r\n",
		"notes.txt": "x.value 1\n",
	})
	res := r.Run(context.Background(), t0)
	if len(res) != 2 || res[0].Name != "load" || res[0].Output != "load.value 0.42\n" ||
		res[1].Name != "ps" || res[1].Output != "graph ps_graph\nx.value 1\n" {
		t.Errorf("results %q, want load and ps", res)
	}
	if r.Failed != 1 {
		t.Errorf("Failed = %d, want 1 (bad.bat)", r.Failed)
	}
	for _, s := range []string{"plugin load.cmd: warn", "plugin bad.bat: exit status 3", "notes.txt is not executable"} {
		if !l.has(s) {
			t.Errorf("log %q missing in %q", s, l.lines)
		}
	}
}

// TestWindowsTimeoutKillsTree: the plugin starts a background child that
// would write a marker after 3 s; the job object must kill it with the plugin.
func TestWindowsTimeoutKillsTree(t *testing.T) {
	marker := filepath.Join(t.TempDir(), "marker")
	r, l := winSetup(t, map[string]string{
		"tree.cmd": "@echo off\r\nstart /b \"\" powershell -NoProfile -Command \"Start-Sleep 3; Set-Content -Path '" + marker + "' -Value x\"\r\nping -n 30 127.0.0.1 >nul\r\n",
	})
	r.Timeout = time.Second
	start := time.Now()
	if res := r.Run(context.Background(), t0); res != nil || r.Failed != 1 {
		t.Errorf("results %v, failed %d", res, r.Failed)
	}
	if d := time.Since(start); d > 4*time.Second {
		t.Errorf("run took %v", d)
	}
	if !l.has("killed after 1s") {
		t.Errorf("logs %q", l.lines)
	}
	time.Sleep(4 * time.Second)
	if _, err := os.Stat(marker); err == nil {
		t.Error("the plugin's child survived the timeout")
	}
}
