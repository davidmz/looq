package main

import (
	"context"
	"testing"
	"time"

	"golang.org/x/sys/windows/svc"
)

// execute runs service.Execute with the given run function and returns the
// channels a test drives it with.
func execute(run func(context.Context)) (chan svc.ChangeRequest, chan svc.Status, chan [2]any) {
	req, status, result := make(chan svc.ChangeRequest), make(chan svc.Status, 10), make(chan [2]any, 1)
	go func() {
		specific, code := (&service{run: run}).Execute(nil, req, status)
		result <- [2]any{specific, code}
	}()
	return req, status, result
}

func next(t *testing.T, status chan svc.Status) svc.State {
	select {
	case s := <-status:
		return s.State
	case <-time.After(5 * time.Second):
		t.Fatal("no status")
	}
	return 0
}

func TestServiceStop(t *testing.T) {
	stopped := make(chan struct{})
	req, status, result := execute(func(ctx context.Context) { <-ctx.Done(); close(stopped) })
	if next(t, status) != svc.StartPending || next(t, status) != svc.Running {
		t.Fatal("expected StartPending, Running")
	}
	req <- svc.ChangeRequest{Cmd: svc.Interrogate, CurrentStatus: svc.Status{State: svc.Running}}
	if next(t, status) != svc.Running {
		t.Error("interrogate should report Running")
	}
	req <- svc.ChangeRequest{Cmd: svc.Stop}
	if next(t, status) != svc.StopPending {
		t.Error("expected StopPending")
	}
	if r := <-result; r != [2]any{false, uint32(0)} {
		t.Errorf("exit %v, want clean", r)
	}
	select {
	case <-stopped:
	default:
		t.Error("run was not cancelled")
	}
}

func TestServiceRunFails(t *testing.T) {
	_, status, result := execute(func(context.Context) {})
	next(t, status)
	if r := <-result; r != [2]any{true, uint32(1)} {
		t.Errorf("exit %v, want a service-specific failure", r)
	}
}

func TestNotAService(t *testing.T) {
	if startService() {
		t.Error("a test binary is not a service")
	}
}
