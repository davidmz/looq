package main

import (
	"context"
	"log"
	"strings"

	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/eventlog"
)

// serviceName is the service and event log source name (dist/install-windows.ps1).
const serviceName = "looq-agent"

// startService reports whether the service manager started the agent and,
// if so, sends the log to the Application event log.
func startService() bool {
	if is, err := svc.IsWindowsService(); err != nil || !is {
		return false
	}
	if el, err := eventlog.Open(serviceName); err == nil {
		log.SetFlags(0)
		log.SetOutput(eventWriter{el})
	}
	return true
}

type eventWriter struct{ l *eventlog.Log }

func (w eventWriter) Write(p []byte) (int, error) {
	return len(p), w.l.Info(1, strings.TrimRight(string(p), "\n"))
}

func runService(run func(context.Context)) {
	if err := svc.Run(serviceName, &service{run: run}); err != nil {
		log.Printf("service: %v", err)
	}
}

// service runs the agent until the service manager stops it.
type service struct{ run func(context.Context) }

func (s *service) Execute(_ []string, req <-chan svc.ChangeRequest, status chan<- svc.Status) (bool, uint32) {
	status <- svc.Status{State: svc.StartPending}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan struct{})
	go func() { s.run(ctx); close(done) }()
	status <- svc.Status{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptShutdown}
	for {
		select {
		case <-done:
			// run returns only when cancelled; anything else is a failure,
			// so the service manager's recovery actions restart it.
			return true, 1
		case c := <-req:
			switch c.Cmd {
			case svc.Interrogate:
				status <- c.CurrentStatus
			case svc.Stop, svc.Shutdown:
				status <- svc.Status{State: svc.StopPending}
				cancel()
				<-done
				return false, 0
			}
		}
	}
}
