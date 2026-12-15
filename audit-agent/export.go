package main

// MVCAuditAgent.exe export ["Company name"] [-from 2025-04-01] [-days 7] [-out folder]
//
// Saves a company open in Tally on this PC to one file (gzipped JSON: masters + every voucher), the same data the
// agent sends to the desk. For testing on a copy: restore the client's Tally backup on an MVC PC, open the company,
// run this, and load the file on the desk (Admin: client → Settings → Load a Tally export). Needs no internet and no
// key; reads Tally only (export requests).

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

type ExportFile struct {
	Format     string      `json:"format"` // "mvc-audit-export"
	Version    string      `json:"version"`
	ExportedAt string      `json:"exportedAt"`
	PC         string      `json:"pc"`
	Company    CompanyInfo `json:"company"`
	Masters    *Masters    `json:"masters"`
	Vouchers   []Voucher   `json:"vouchers"`
	AltVchID   int64       `json:"altVchId"`
	AltMstID   int64       `json:"altMstId"`
	From       string      `json:"from"`
	To         string      `json:"to"`
}

// The export reads ExportDays at a time. A piece Tally does not answer within ExportWait is read again in halves,
// down to one day, after Tally is free again (it goes on working on a request that was given up).
var (
	ExportDays = 7
	ExportWait = 10 * time.Minute
	FreeWait   = 20 * time.Minute
)

func dayRanges(from, to time.Time, days int) [][2]time.Time {
	if days < 1 {
		days = 1
	}
	var out [][2]time.Time
	for d := from; !d.After(to); d = d.AddDate(0, 0, days) {
		e := d.AddDate(0, 0, days-1)
		if e.After(to) {
			e = to
		}
		out = append(out, [2]time.Time{d, e})
	}
	return out
}

func isTimeout(err error) bool {
	var ne net.Error
	return errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &ne) && ne.Timeout())
}

func (t *Tally) vouchersInParts(ctx context.Context, company string, vtypes map[string]string, from, to time.Time, progress func(string)) ([]Voucher, error) {
	c, cancel := context.WithTimeout(ctx, ExportWait)
	vs, _, err := t.Vouchers(c, company, vtypes, from, to, 0)
	cancel()
	if err == nil || !isTimeout(err) || ctx.Err() != nil {
		return vs, err
	}
	if !to.After(from) {
		return nil, fmt.Errorf("Tally did not answer for one day in %v: %w", ExportWait, err)
	}
	progress(fmt.Sprintf("%s to %s: Tally is slow; waiting for it, then reading in smaller parts", from.Format("02-Jan-2006"), to.Format("02-Jan-2006")))
	if !t.waitFree(ctx) {
		return nil, fmt.Errorf("Tally stayed busy for %v: %w", FreeWait, err)
	}
	n := int(to.Sub(from).Hours()/24+0.5) + 1
	mid := from.AddDate(0, 0, n/2)
	a, err := t.vouchersInParts(ctx, company, vtypes, from, mid.AddDate(0, 0, -1), progress)
	if err != nil {
		return nil, err
	}
	b, err := t.vouchersInParts(ctx, company, vtypes, mid, to, progress)
	if err != nil {
		return nil, err
	}
	return append(a, b...), nil
}

// waitFree waits until Tally answers again (it answers nothing while it works on a request).
func (t *Tally) waitFree(ctx context.Context) bool {
	end := time.Now().Add(FreeWait)
	for time.Now().Before(end) {
		if t.Up(ctx) {
			return true
		}
		select {
		case <-ctx.Done():
			return false
		case <-time.After(2 * time.Second):
		}
	}
	return false
}

// Export reads one company a week at a time and writes the gzipped file to w.
func Export(ctx context.Context, t *Tally, c CompanyInfo, from, to time.Time, w io.Writer, progress func(string)) (int, error) {
	m, err := t.Masters(ctx, c)
	if err != nil {
		return 0, fmt.Errorf("masters: %w", err)
	}
	f := ExportFile{Format: "mvc-audit-export", Version: version, ExportedAt: time.Now().UTC().Format(time.RFC3339), PC: pcName(),
		Company: c, Masters: m, AltVchID: c.AltVchID, AltMstID: c.AltMstID, From: from.Format("2006-01-02"), To: to.Format("2006-01-02")}
	for _, r := range dayRanges(from, to, ExportDays) {
		vs, err := t.vouchersInParts(ctx, c.Name, m.vtypes, r[0], r[1], progress)
		if err != nil {
			return 0, fmt.Errorf("%s to %s: %w", r[0].Format("02-Jan-2006"), r[1].Format("02-Jan-2006"), err)
		}
		f.Vouchers = append(f.Vouchers, vs...)
		progress(fmt.Sprintf("%s to %s: %d voucher(s)", r[0].Format("02-Jan-2006"), r[1].Format("02-Jan-2006"), len(vs)))
	}
	if f.Vouchers == nil {
		f.Vouchers = []Voucher{}
	}
	zw := gzip.NewWriter(w)
	if err := json.NewEncoder(zw).Encode(f); err != nil {
		return 0, err
	}
	return len(f.Vouchers), zw.Close()
}

var unsafeName = regexp.MustCompile(`[^A-Za-z0-9 ._()-]+`)

func exportTally(args []string) {
	fs := flag.NewFlagSet("export", flag.ExitOnError)
	fromS := fs.String("from", "", "first date, yyyy-mm-dd (default: the books' start, at most last financial year)")
	out := fs.String("out", "", "folder for the file (default: the Desktop)")
	tallyURL := fs.String("tally", "http://localhost:9000", "Tally on this PC")
	days := fs.Int("days", 7, "days read from Tally at a time (fewer when Tally is slow)")
	// the company name may come before or after the flags
	var name string
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		name, args = args[0], args[1:]
	}
	_ = fs.Parse(args)
	if name == "" && fs.NArg() > 0 {
		name = fs.Arg(0)
	}
	if *days > 0 {
		ExportDays = *days
	}
	ctx := context.Background()
	t := NewTally(*tallyURL)
	t.Client.Timeout = 0 // each piece has its own wait (ExportWait)
	if !t.Up(ctx) {
		fmt.Println("Tally is not open on this PC (or its port is off: F1 > Settings > Connectivity > Both, port 9000).")
		os.Exit(2)
	}
	cs, err := t.Companies(ctx)
	must(err)
	var pick []CompanyInfo
	for _, c := range cs {
		if name == "" || strings.EqualFold(strings.TrimSpace(c.Name), strings.TrimSpace(name)) {
			pick = append(pick, c)
		}
	}
	if len(pick) == 0 {
		fmt.Printf("\"%s\" is not open in Tally. Open: ", name)
		for _, c := range cs {
			fmt.Printf("\"%s\" ", c.Name)
		}
		fmt.Println()
		os.Exit(2)
	}
	dir := *out
	if dir == "" {
		h, _ := os.UserHomeDir()
		dir = filepath.Join(h, "Desktop")
		if _, err := os.Stat(dir); err != nil {
			dir = "."
		}
	}
	now := time.Now()
	for _, c := range pick { // with no name given: every company open in Tally
		from := fyStart(now).AddDate(-1, 0, 0)
		if bf, err := time.ParseInLocation("2006-01-02", c.BooksFrom, time.Local); err == nil && bf.After(from) {
			from = bf
		}
		if *fromS != "" {
			f, err := time.ParseInLocation("2006-01-02", *fromS, time.Local)
			must(err)
			from = f
		}
		p := filepath.Join(dir, fmt.Sprintf("%s - Tally export %s.json.gz", strings.TrimSpace(unsafeName.ReplaceAllString(c.Name, " ")), now.Format("2006-01-02")))
		fmt.Printf("%s: %s to %s\n", c.Name, from.Format("02-Jan-2006"), now.Format("02-Jan-2006"))
		file, err := os.Create(p)
		must(err)
		n, err := Export(ctx, t, c, from, now, file, func(s string) { fmt.Println("  " + s) })
		file.Close()
		if err != nil {
			_ = os.Remove(p)
			must(err)
		}
		fmt.Printf("Saved %d voucher(s): %s\n\n", n, p)
	}
}
