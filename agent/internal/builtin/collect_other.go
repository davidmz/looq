//go:build !linux && !freebsd && !windows

package builtin

import "time"

// No collectors for this OS; the agent runs plugins only.
func Groups(time.Duration) []Group { return nil }

func OSVersion() string { return "" }
