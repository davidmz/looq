//go:build !windows

package main

import "context"

func startService() bool { return false }

func runService(func(context.Context)) {}
