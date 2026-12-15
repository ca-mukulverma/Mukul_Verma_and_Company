// MVC Audit Agent: reads the client's TallyPrime (read-only) and drop folder on each PC at the client's office and
// sends them to the MV Company website's Audit Desk. See ../docs/AUDIT_DESK.md.
//
//	MVCAuditAgent.exe setup      write the settings file (asks for the website, key(s) and drop folder(s))
//	MVCAuditAgent.exe install    install and start the Windows service "MVC Audit Agent" (run as administrator)
//	MVCAuditAgent.exe uninstall  stop and remove the service
//	MVCAuditAgent.exe once       one round now (heartbeat, pull if needed, files) and show what happened
//	MVCAuditAgent.exe run        run in this window (for checking; the service does the same)
//	MVCAuditAgent.exe status     Tally on this PC: open? companies?
//	MVCAuditAgent.exe export     save the Tally company open on this PC to a file (testing on a copy; no internet)
//
// Installing with nothing to type: put MVCAuditAgent.exe and MVCAuditAgent.json (the settings: website and the
// client keys, made once by MVC) in one folder, e.g. on the shared drive. On each PC run MVCAuditAgent.exe as
// administrator: it takes the settings, copies itself to Program Files and installs the service.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"time"
)

func dataDir() string {
	if d := os.Getenv("MVC_AUDIT_DIR"); d != "" {
		return d
	}
	if pd := os.Getenv("ProgramData"); pd != "" {
		return filepath.Join(pd, "MVC Audit Agent")
	}
	h, _ := os.UserHomeDir()
	return filepath.Join(h, ".mvc-audit-agent")
}

func openLog(dir string, console bool) *log.Logger {
	_ = os.MkdirAll(dir, 0o700)
	p := filepath.Join(dir, "agent.log")
	if fi, err := os.Stat(p); err == nil && fi.Size() > 5<<20 { // keep the log small: one old copy
		_ = os.Rename(p, p+".old")
	}
	f, err := os.OpenFile(p, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	var w io.Writer = os.Stderr
	if err == nil {
		w = f
		if console {
			w = io.MultiWriter(f, os.Stdout)
		}
	}
	return log.New(w, "", log.LstdFlags)
}

func main() {
	cmd := ""
	if len(os.Args) > 1 {
		cmd = strings.ToLower(os.Args[1])
	}
	dir := dataDir()
	confPath := filepath.Join(dir, "config.json")
	if cmd == "" && isWindowsService() {
		runService(dir, confPath)
		return
	}
	if cmd == "" && setupFile() != "" {
		cmd = "install" // double-clicked next to its settings file
	}
	switch cmd {
	case "setup":
		setup(confPath)
	case "install":
		if f := setupFile(); f != "" {
			if _, err := LoadConfig(f); err != nil {
				must(err)
			}
			b, _ := os.ReadFile(f)
			must(os.MkdirAll(dir, 0o700))
			must(os.WriteFile(confPath, b, 0o600))
			fmt.Println("Settings taken from", f)
		}
		c := loadOrExit(confPath)
		checkKeys(c, dir)
		err := installService()
		if err != nil && err.Error() == "already installed" {
			fmt.Println("Already installed on this PC: this version is in place now and running (it updates by itself from now on).")
		} else {
			must(err)
			fmt.Println("Installed and started: MVC Audit Agent. It runs by itself from now on, also after a restart, and updates itself.")
		}
		if len(os.Args) < 2 { // double-clicked: keep the window open
			fmt.Print("\nPress Enter to close.")
			_, _ = bufio.NewReader(os.Stdin).ReadString('\n')
		}
	case "uninstall":
		must(removeService())
		fmt.Println("Removed.")
	case "status":
		url := "http://localhost:9000" // before setup (e.g. only for an export): Tally on this PC
		if c, err := LoadConfig(confPath); err == nil {
			url = c.TallyURL
		}
		t := NewTally(url)
		ctx := context.Background()
		if !t.Up(ctx) {
			fmt.Printf("Tally is not open on this PC at %s (or its port is off: F1 > Settings > Connectivity > Both, port 9000).\n", url)
			return
		}
		cs, err := t.Companies(ctx)
		must(err)
		for _, x := range cs {
			fmt.Printf("Open in Tally: %s (books from %s, data folder %s)\n", x.Name, x.BooksFrom, x.DataPath)
		}
	case "once", "run":
		c := loadOrExit(confPath)
		lowPriority()
		a := NewAgent(c, dir, openLog(dir, true))
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
		defer stop()
		if cmd == "once" {
			a.Tick(ctx, true)
			return
		}
		a.Run(ctx)
	case "export":
		exportTally(os.Args[2:])
	case "version":
		fmt.Println(version)
	default:
		fmt.Println("MVC Audit Agent " + version + "\n\nsetup | install | uninstall | once | run | status | version\nSettings and log: " + dir)
	}
}

func loadOrExit(p string) *Config {
	c, err := LoadConfig(p)
	if err != nil {
		fmt.Println("No settings yet: run  MVCAuditAgent.exe setup  first.", err)
		os.Exit(2)
	}
	return c
}

func must(err error) {
	if err != nil {
		fmt.Println("Error:", err)
		os.Exit(1)
	}
}

func setup(p string) {
	in := bufio.NewReader(os.Stdin)
	ask := func(q, def string) string {
		if def != "" {
			fmt.Printf("%s [%s]: ", q, def)
		} else {
			fmt.Printf("%s: ", q)
		}
		s, _ := in.ReadString('\n')
		s = strings.TrimSpace(s)
		if s == "" {
			return def
		}
		return s
	}
	c := &Config{Server: "https://mvcompany.vercel.app", TallyURL: "http://localhost:9000"}
	if old, err := LoadConfig(p); err == nil {
		c = old
	}
	c.Server = ask("Website", c.Server)
	c.TallyURL = ask("Tally on this PC", c.TallyURL)
	n := 0
	fmt.Sscanf(ask("How many client companies on this PC", fmt.Sprint(max(1, len(c.Clients)))), "%d", &n)
	var cl []ClientConf
	for i := 0; i < n; i++ {
		var old ClientConf
		if i < len(c.Clients) {
			old = c.Clients[i]
		}
		fmt.Printf("\nCompany %d\n", i+1)
		k := ask("  Key from Control Centre (mvcd_...)", old.Key)
		f := ask("  Documents folder (leave empty: the shared folder set on the desk)", old.DropFolder)
		cl = append(cl, ClientConf{Key: k, DropFolder: f})
	}
	c.Clients = cl
	b, _ := json.MarshalIndent(c, "", "  ")
	must(os.MkdirAll(filepath.Dir(p), 0o700))
	must(os.WriteFile(p, b, 0o600))
	fmt.Println("\nSaved:", p)
	checkKeys(c, filepath.Dir(p))
}

// setupFile: MVCAuditAgent.json next to the program, if there is one.
func setupFile() string {
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	f := filepath.Join(filepath.Dir(exe), "MVCAuditAgent.json")
	if _, err := os.Stat(f); err != nil {
		return ""
	}
	return f
}

func checkKeys(c *Config, dir string) {
	a := NewAgent(c, dir, openLog(dir, false))
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	for _, cr := range a.clients {
		if h, err := cr.site.Hello(ctx); err != nil {
			fmt.Println("  Key not accepted:", err)
		} else {
			fmt.Printf("  Connected: %s (Tally company \"%s\")\n", h.Name, h.TallyCompany)
		}
	}
}

func firstNonEmpty(a, b string) string {
	if a != "" {
		return a
	}
	return b
}
