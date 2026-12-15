package builtin

import (
	"context"
	"strings"
	"testing"

	"looq/agent/internal/proto"
)

func TestID(t *testing.T) {
	for name, want := range map[string]string{
		"/":              "root",
		"/var/log":       "var_log",
		`C:\`:            "c",
		"Ethernet 2":     "ethernet_2",
		"vlan.100":       "vlan_100",
		"//srv//a--b/":   "srv_a_b",
		"Подключение по": "",
	} {
		if got := ID(name); got != want {
			t.Errorf("ID(%q) = %q, want %q", name, got, want)
		}
	}
}

func TestNetworkIdentitySurvivesBridgeRename(t *testing.T) {
	for _, name := range []string{"br-old", "br-new"} {
		ifs := []iface{{name: name, ident: "compose/app/default", in: 100, outErrors: 4}, {name: "eth0", in: 200}}
		graphs := netGraphs(ifs)
		if graphs[0].ID != "net_docker_046f44aa5e61" || graphs[0].Fields[0].Value != 800 || graphs[1].ID != "net_eth0" {
			t.Fatalf("unexpected graphs: %+v", graphs)
		}
		errors := netErrGraphs(ifs)
		if errors[0].ID != "neterr_docker_046f44aa5e61" || errors[0].Fields[1].Value != 4 {
			t.Fatalf("unexpected error graph: %+v", errors[0])
		}
	}
}

func TestIDsUnique(t *testing.T) {
	u := ids{}
	a, b, c := u.id("/var/log"), u.id("/var-log"), u.id("Подключение по локальной сети")
	if a != "var_log" || b == a || len(b) != 9 || b[0] != 'h' || len(c) != 9 || c[0] != 'h' {
		t.Errorf("got %q %q %q", a, b, c)
	}
	if again := (ids{"var_log": true}).id("/var-log"); again != b {
		t.Errorf("hash id not stable: %q vs %q", again, b)
	}
}

func render(t *testing.T, groups []Group) string {
	var s proto.Sample
	for _, g := range groups {
		graphs, err := g.Collect(context.Background())
		if err != nil {
			t.Errorf("%s: %v", g.Name, err)
		}
		var b strings.Builder
		for _, gr := range graphs {
			gr.WriteTo(&b)
		}
		if b.Len() > 0 {
			s.Sections = append(s.Sections, proto.Section{Plugin: g.Name, Body: b.String()})
		}
	}
	return string(s.Encode())
}
