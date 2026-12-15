package proto

import (
	"math"
	"strings"
	"testing"
)

func TestGraphWriteTo(t *testing.T) {
	g := Graph{
		ID: "df", Title: "Disk usage", VLabel: "%", Category: "disk", Base: 1024, Stack: true, Share: true, Interval: 60,
		Fields: []Field{
			{ID: "root", Label: "/", Value: 61.2, Warning: ">90", Critical: ">95"},
			{ID: "user", Counter: true, Value: 1543209.86},
			{ID: "avail", Value: math.NaN()},
			{ID: "big", Value: 9876543210400},
		},
	}
	var b strings.Builder
	g.WriteTo(&b)
	want := `graph df
title Disk usage
vlabel %
category disk
base 1024
stack yes
share yes
interval 60
root.label /
root.value 61.2
root.warning >90
root.critical >95
user.type COUNTER
user.value 1543209.86
avail.value U
big.value 9876543210400
`
	if b.String() != want {
		t.Errorf("got\n%s\nwant\n%s", b.String(), want)
	}
}

func TestGraphWriteToMinimal(t *testing.T) {
	var b strings.Builder
	Graph{ID: "load", Fields: []Field{{ID: "load1", Value: 0}}}.WriteTo(&b)
	if want := "graph load\nload1.value 0\n"; b.String() != want {
		t.Errorf("got %q, want %q", b.String(), want)
	}
}

func TestSampleEncode(t *testing.T) {
	s := Sample{TS: 1793630000, Sections: []Section{
		{Plugin: "cpu", Body: "graph cpu\nuser.value 1\n"},
		{Plugin: "load", Body: "load.value 0.42"}, // missing final newline is added
		{Plugin: "empty", Body: ""},
	}}
	want := "@ts 1793630000\n@plugin cpu\ngraph cpu\nuser.value 1\n@plugin load\nload.value 0.42\n@plugin empty\n"
	if got := string(s.Encode()); got != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}
}

func TestInfoEncode(t *testing.T) {
	i := Info{Version: "0.1.0", OS: "linux", OSVersion: "Debian 12,\nkernel 6.1", Arch: "amd64"}
	want := "@version 0.1.0\n@os linux\n@os_version Debian 12, kernel 6.1\n@arch amd64\n"
	if got := string(i.Encode()); got != want {
		t.Errorf("got %q, want %q", got, want)
	}
}

func TestGraphWriteToMax(t *testing.T) {
	var b strings.Builder
	Graph{ID: "commit", Fields: []Field{{ID: "used", Value: 5, Max: "limit"}, {ID: "limit", Value: 10}}}.WriteTo(&b)
	if want := "graph commit\nused.value 5\nused.max limit\nlimit.value 10\n"; b.String() != want {
		t.Errorf("got %q, want %q", b.String(), want)
	}
}

func TestSampleEncodePerSectionTime(t *testing.T) {
	s := Sample{TS: 100, Sections: []Section{
		{Plugin: "a", Body: "x.value 1\n", TS: 103},
		{Plugin: "b", Body: "x.value 1\n", TS: 103},
		{Plugin: "c", Body: "x.value 1\n"}, // the sample's time
		{Plugin: "d", Body: "x.value 1\n", TS: 100},
	}}
	want := "@ts 103\n@plugin a\nx.value 1\n@plugin b\nx.value 1\n@ts 100\n@plugin c\nx.value 1\n@plugin d\nx.value 1\n"
	if got := string(s.Encode()); got != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}
}
