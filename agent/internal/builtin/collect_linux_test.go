package builtin

import (
	"context"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

// fakeRoot copies testdata/linux and adds what git cannot hold well:
// /sys/block entries and /dev/disk/by-id symlinks.
func fakeRoot(t *testing.T) *linux {
	root := t.TempDir()
	if err := os.CopyFS(root, os.DirFS("testdata/linux")); err != nil {
		t.Fatal(err)
	}
	for _, dev := range []string{"dm-0", "loop0", "nvme0n1", "sda", "sr0", "vda"} {
		mkdir(t, root, "sys/block", dev)
	}
	byID := mkdir(t, root, "dev/disk/by-id")
	for link, target := range map[string]string{
		"ata-Samsung_SSD_870_EVO_1TB_S6PTNX0R123456":       "sda",
		"wwn-0x5002538e40a1b2c3":                           "sda",
		"scsi-SATA_Samsung_SSD_870_S6PTNX0R123456":         "sda",
		"ata-Samsung_SSD_870_EVO_1TB_S6PTNX0R123456-part1": "sda1",
		"dm-name-vg-root":                                  "dm-0",
	} {
		if err := os.Symlink("../../"+target, filepath.Join(byID, link)); err != nil {
			t.Fatal(err)
		}
	}
	fs := map[string]fsStat{
		"/":              {blocks: 1000, bfree: 400, bavail: 350, size: 4096},
		"/var/log":       {blocks: 100, bfree: 66, bavail: 66, size: 1024},
		"/media/my disk": {blocks: 10, bfree: 10, bavail: 10, size: 512},
	}
	return &linux{
		root:     root,
		pageSize: 4096,
		warned:   map[string]bool{},
		statfs: func(path string) (fsStat, error) {
			if st, ok := fs[path]; ok {
				return st, nil
			}
			return fsStat{}, syscall.EACCES
		},
		zpool: func(context.Context) ([]byte, error) {
			// "Root" collides with the id of "/" and gets a hash id.
			return []byte("tank\t1000\t413\t587\nRoot\t10\t1\t9\n"), nil
		},
	}
}

func mkdir(t *testing.T, elem ...string) string {
	p := filepath.Join(elem...)
	if err := os.MkdirAll(p, 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

// TestCollect compares the output for the fake tree with testdata/linux.golden,
// which was checked by hand against BUILTIN_METRICS §3 and §4.1.
func TestCollect(t *testing.T) {
	want, err := os.ReadFile("testdata/linux.golden")
	if err != nil {
		t.Fatal(err)
	}
	if got := render(t, fakeRoot(t).groups()); got != string(want) {
		t.Errorf("output differs from testdata/linux.golden:\n%s", got)
	}
}

func TestDockerNetworkIdentity(t *testing.T) {
	l := fakeRoot(t)
	state := mkdir(t, l.root, "var/lib/looq")
	for _, bridge := range []string{"br-old", "br-new"} {
		os.WriteFile(filepath.Join(l.root, "proc/net/dev"), []byte(bridge+": 100 0 2 3 0 0 0 0 200 0 4 5 0 0 0 0\nbr-other: 300 0 0 0 0 0 0 0 400 0 0 0 0 0 0 0\n"), 0o644)
		os.WriteFile(filepath.Join(state, "docker-networks"), []byte(bridge+" compose/app/default\nbr-other compose/other/default\nmalformed\n"), 0o640)
		graphs, err := l.net(context.Background())
		if err != nil || len(graphs) != 2 {
			t.Fatalf("graphs = %+v, err = %v", graphs, err)
		}
		if graphs[0].ID != "net_docker_046f44aa5e61" || graphs[0].Title != "Network compose/app/default" || graphs[0].Fields[0].Value != 800 {
			t.Fatalf("unexpected traffic graph: %+v", graphs[0])
		}
		if graphs[0].ID == graphs[1].ID {
			t.Fatal("different projects share a graph")
		}
		errors, err := l.neterr(context.Background())
		if err != nil || errors[0].ID != "neterr_docker_046f44aa5e61" || errors[0].Fields[1].Value != 4 {
			t.Fatalf("error graphs = %+v, err = %v", errors, err)
		}
	}
}

func TestUnknownDockerBridgeWaitsForSnapshot(t *testing.T) {
	l := fakeRoot(t)
	dev := "br-6991a222bdb7: 1 0 0 0 0 0 0 0 1 0 0 0 0 0 0 0\n" +
		"docker0: 1 0 0 0 0 0 0 0 1 0 0 0 0 0 0 0\n" +
		"br-custom: 1 0 0 0 0 0 0 0 1 0 0 0 0 0 0 0\n" +
		"eth0: 1 0 0 0 0 0 0 0 1 0 0 0 0 0 0 0\n"
	os.WriteFile(filepath.Join(l.root, "proc/net/dev"), []byte(dev), 0o644)
	titles := func() []string {
		graphs, err := l.net(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		var s []string
		for _, g := range graphs {
			s = append(s, g.Title)
		}
		return s
	}
	// no snapshot at all (no Docker names timer): raw names, as before
	if got := fmt.Sprint(titles()); got != "[Network br-6991a222bdb7 Network br-custom Network docker0 Network eth0]" {
		t.Fatalf("without a snapshot: %s", got)
	}
	// the snapshot does not know the bridges yet: Docker-made names wait, others stay
	state := mkdir(t, l.root, "var/lib/looq")
	os.WriteFile(filepath.Join(state, "docker-networks"), []byte(""), 0o640)
	if got := fmt.Sprint(titles()); got != "[Network br-custom Network eth0]" {
		t.Fatalf("with an empty snapshot: %s", got)
	}
	os.WriteFile(filepath.Join(state, "docker-networks"), []byte("br-6991a222bdb7 compose/umami/default\ndocker0 docker/bridge\n"), 0o640)
	if got := fmt.Sprint(titles()); got != "[Network br-custom Network compose/umami/default Network docker/bridge Network eth0]" {
		t.Fatalf("with the snapshot: %s", got)
	}
}

func TestMemoryWithoutMemAvailable(t *testing.T) {
	l := fakeRoot(t)
	os.WriteFile(filepath.Join(l.root, "proc/meminfo"), []byte("MemTotal: 100 kB\nMemFree: 10 kB\nSwapTotal: 0 kB\n"), 0o644)
	graphs, err := l.memory(context.Background())
	if err != nil || !math.IsNaN(graphs[0].Fields[0].Value) || !math.IsNaN(graphs[0].Fields[1].Value) {
		t.Errorf("used/available should be U: %+v, %v", graphs, err)
	}
	if graphs, _ := l.swap(context.Background()); graphs != nil {
		t.Errorf("no swap configured, got %+v", graphs)
	}
}

func TestDiskWithoutPersistentID(t *testing.T) {
	l := fakeRoot(t)
	os.RemoveAll(filepath.Join(l.root, "dev"))
	graphs, _ := l.diskio(context.Background())
	if graphs[0].ID != "diskio_sda" || graphs[0].Title != "Disk I/O sda" {
		t.Errorf("got %s %q", graphs[0].ID, graphs[0].Title)
	}
}

func TestOSVersion(t *testing.T) {
	l := fakeRoot(t)
	if v := l.osVersion(); v != "Debian GNU/Linux 12 (bookworm), kernel 6.1.0-18-amd64" {
		t.Errorf("got %q", v)
	}
	if v := OSVersion(); v == "" {
		t.Error("empty on this machine")
	}
}

// TestRealSystem is a smoke test against the live /proc and /sys.
func TestRealSystem(t *testing.T) {
	out := render(t, Groups(5e9))
	for _, want := range []string{"graph cpu\n", "graph load\n", "graph memory\n", "graph uptime\n"} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %q in\n%s", want, out)
		}
	}
}

func TestSerial(t *testing.T) {
	for link, want := range map[string]string{
		"ata-Samsung_SSD_870_EVO_1TB_S6PTNX0R123456": "S6PTNX0R123456",
		"virtio-fv40ea2qhr93qqmho40i":                "fv40ea2qhr93qqmho40i",
		"wwn-0x5002538e40a1b2c3":                     "0x5002538e40a1b2c3",
	} {
		if got := serial(link); got != want {
			t.Errorf("serial(%q) = %q, want %q", link, got, want)
		}
	}
}
