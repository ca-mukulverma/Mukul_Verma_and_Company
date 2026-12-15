//go:build windows

package main

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/mgr"
)

const serviceName = "MVCAuditAgent"

func isWindowsService() bool {
	ok, err := svc.IsWindowsService()
	return err == nil && ok
}

// The agent never competes with the person using Tally: below-normal CPU priority and background I/O.
func lowPriority() {
	_ = windows.SetPriorityClass(windows.CurrentProcess(), windows.BELOW_NORMAL_PRIORITY_CLASS)
}

type service struct{ dir, conf string }

func (s *service) Execute(_ []string, req <-chan svc.ChangeRequest, status chan<- svc.Status) (bool, uint32) {
	status <- svc.Status{State: svc.StartPending}
	lowPriority()
	logger := openLog(s.dir, false)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		for ctx.Err() == nil {
			c, err := LoadConfig(s.conf)
			if err != nil {
				logger.Printf("no settings yet (%v); run MVCAuditAgent.exe setup", err)
				select {
				case <-ctx.Done():
					return
				case <-time.After(time.Minute):
				}
				continue
			}
			a := NewAgent(c, s.dir, logger)
			go checkMandatory(ctx, a)
			a.Run(ctx)
		}
	}()
	status <- svc.Status{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptShutdown}
	for r := range req {
		switch r.Cmd {
		case svc.Interrogate:
			status <- r.CurrentStatus
		case svc.Stop, svc.Shutdown:
			status <- svc.Status{State: svc.StopPending}
			cancel()
			select {
			case <-done:
			case <-time.After(20 * time.Second):
			}
			return false, 0
		}
	}
	cancel()
	return false, 0
}

func runService(dir, conf string) {
	_ = svc.Run(serviceName, &service{dir: dir, conf: conf})
}

// The program is copied to Program Files first, so the service never depends on the Downloads folder and an
// update can replace it there.
func installService() error {
	src, err := os.Executable()
	if err != nil {
		return err
	}
	dir := filepath.Join(os.Getenv("ProgramFiles"), "MVC Audit Agent")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("run this as administrator (%w)", err)
	}
	exe := filepath.Join(dir, "MVCAuditAgent.exe")
	m, err := mgr.Connect()
	if err != nil {
		return fmt.Errorf("run this as administrator (%w)", err)
	}
	defer m.Disconnect()
	same := strings.EqualFold(filepath.Clean(src), filepath.Clean(exe))
	if s, err := m.OpenService(serviceName); err == nil {
		// already installed: put this program in its place (the running one is locked: stop, copy, start)
		defer s.Close()
		if same {
			return fmt.Errorf("already installed")
		}
		if st, err := s.Query(); err == nil && st.State != svc.Stopped {
			_, _ = s.Control(svc.Stop)
			for i := 0; i < 60; i++ {
				if st, err := s.Query(); err == nil && st.State == svc.Stopped {
					break
				}
				time.Sleep(500 * time.Millisecond)
			}
		}
		if err := copyFile(src, exe); err != nil {
			_ = s.Start()
			return fmt.Errorf("could not replace the program in %s: %w", dir, err)
		}
		if err := s.Start(); err != nil {
			return err
		}
		return fmt.Errorf("already installed")
	}
	if !same {
		if err := copyFile(src, exe); err != nil {
			return fmt.Errorf("could not copy the program to %s: %w", dir, err)
		}
	}
	s, err := m.CreateService(serviceName, exe, mgr.Config{
		DisplayName:      "MVC Audit Agent",
		Description:      "Reads Tally (read-only) and the drop folder for Mukul Verma & Co.'s internal audit.",
		StartType:        mgr.StartAutomatic,
		DelayedAutoStart: true,
	})
	if err != nil {
		return err
	}
	defer s.Close()
	// restart by itself if it stops (also after an update replaces the program)
	_ = s.SetRecoveryActions([]mgr.RecoveryAction{{Type: mgr.ServiceRestart, Delay: 30 * time.Second}, {Type: mgr.ServiceRestart, Delay: time.Minute}, {Type: mgr.ServiceRestart, Delay: 5 * time.Minute}}, 86400)
	return s.Start()
}

func removeService() error {
	m, err := mgr.Connect()
	if err != nil {
		return fmt.Errorf("run this as administrator (%w)", err)
	}
	defer m.Disconnect()
	s, err := m.OpenService(serviceName)
	if err != nil {
		return fmt.Errorf("not installed")
	}
	defer s.Close()
	_, _ = s.Control(svc.Stop)
	time.Sleep(2 * time.Second)
	return s.Delete()
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst + ".tmp")
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	return os.Rename(dst+".tmp", dst)
}

// localShares: the folders this PC shares on the network (share name -> local path), from the registry.
func localShares() map[string]string {
	k, err := registry.OpenKey(registry.LOCAL_MACHINE, `SYSTEM\CurrentControlSet\Services\LanmanServer\Shares`, registry.QUERY_VALUE)
	if err != nil {
		return nil
	}
	defer k.Close()
	names, err := k.ReadValueNames(0)
	if err != nil {
		return nil
	}
	out := map[string]string{}
	for _, n := range names {
		vals, _, err := k.GetStringsValue(n)
		if err != nil {
			continue
		}
		for _, v := range vals {
			if strings.HasPrefix(strings.ToLower(v), "path=") {
				out[n] = v[5:]
			}
		}
	}
	return out
}
