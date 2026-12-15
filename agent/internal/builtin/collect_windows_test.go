package builtin

import (
	"strings"
	"testing"
)

// TestRealSystem is a smoke test against this machine's APIs.
func TestRealSystem(t *testing.T) {
	out := render(t, Groups(0))
	for _, want := range []string{"graph cpu\n", "graph memory\n", "graph commit\n", "graph uptime\n", "graph df\n", "graph diskio_c\n", "graph diskbusy\n", "graph net_"} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q", want)
		}
	}
	if strings.Contains(out, "graph load\n") || strings.Contains(out, "memory_detail") {
		t.Error("load and memory_detail are not sent on Windows")
	}
	if v := OSVersion(); !strings.HasPrefix(v, "Windows") || !strings.Contains(v, "build") {
		t.Errorf("OSVersion %q", v)
	}
	t.Logf("%s\n%s", OSVersion(), out)
}
