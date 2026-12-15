//go:build !windows

package main

import (
	"errors"
	"fmt"
	"os"
)

// Outside Windows (tests, a developer's machine) there is no service: "run" works the same in a terminal.

func isWindowsService() bool { return false }
func lowPriority()           {}
func runService(_, _ string) { fmt.Fprintln(os.Stderr, "not a Windows service") }
func installService() error  { return errors.New("the service can only be installed on Windows") }
func removeService() error   { return errors.New("the service can only be removed on Windows") }

func localShares() map[string]string { return nil }
