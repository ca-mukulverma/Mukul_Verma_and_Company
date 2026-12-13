package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf16"
)

// A fake TallyPrime: answers the agent's collections from made-up data (no client data).
type fakeTally struct {
	mu       sync.Mutex
	requests []string
	utf16    bool
}

const cmpXML = `<ENVELOPE><BODY><DATA><COLLECTION>
<COMPANY NAME="Advantage Marketing"><ALTVCHID>120</ALTVCHID><ALTMSTID>40</ALTMSTID><BOOKSFROM>20260401</BOOKSFROM><DESTINATION>\\SERVER\TallyData</DESTINATION></COMPANY>
<COMPANY NAME="Rudra Herbals Private Limited"><ALTVCHID>77</ALTVCHID></COMPANY>
<COMPANY></COMPANY>
</COLLECTION></DATA></BODY></ENVELOPE>`

const grpXML = `<ENVELOPE><COLLECTION><GROUP NAME="Current Assets"><PARENT></PARENT></GROUP><GROUP NAME="Cash-in-Hand"><PARENT>Current Assets</PARENT></GROUP><GROUP NAME="Indirect Expenses"/></COLLECTION></ENVELOPE>`
const ledXML = `<ENVELOPE><COLLECTION>
<LEDGER NAME="Cash"><PARENT>Cash-in-Hand</PARENT><OPENINGBALANCE>-50000.00</OPENINGBALANCE><CLOSINGBALANCE>-12500.00</CLOSINGBALANCE></LEDGER>
<LEDGER NAME="Rent"><PARENT>Indirect Expenses</PARENT><OPENINGBALANCE></OPENINGBALANCE></LEDGER>
<LEDGER NAME="Alpha &amp; Co"><PARENT>Sundry Debtors</PARENT><LEDGSTREGDETAILS.LIST><GSTIN>23aaaca9999a1z1</GSTIN></LEDGSTREGDETAILS.LIST><INCOMETAXNUMBER>aaaca9999a</INCOMETAXNUMBER></LEDGER>
</COLLECTION></ENVELOPE>`
const vtXML = `<ENVELOPE><COLLECTION><VOUCHERTYPE NAME="Payment"><PARENT>Payment</PARENT></VOUCHERTYPE><VOUCHERTYPE NAME="Cash Payment"><PARENT>Payment</PARENT></VOUCHERTYPE></COLLECTION></ENVELOPE>`

func vch(guid, date string, alter int, num string) string {
	return `<VOUCHER VCHTYPE="Cash Payment"><GUID>` + guid + `</GUID><ALTERID>` + itoa(alter) + `</ALTERID><DATE>` + date + `</DATE><VOUCHERTYPENAME>Cash Payment</VOUCHERTYPENAME><VOUCHERNUMBER>` + num + `</VOUCHERNUMBER><NARRATION>Rent paid</NARRATION>` +
		`<ALLLEDGERENTRIES.LIST><LEDGERNAME>Rent</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-15000.00</AMOUNT></ALLLEDGERENTRIES.LIST>` +
		`<ALLLEDGERENTRIES.LIST><LEDGERNAME>Cash</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>15000.00</AMOUNT></ALLLEDGERENTRIES.LIST></VOUCHER>`
}

func itoa(i int) string { b, _ := json.Marshal(i); return string(b) }

func (f *fakeTally) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method == "GET" {
		w.Write([]byte("<RESPONSE>TallyPrime Server is Running</RESPONSE>"))
		return
	}
	b, _ := io.ReadAll(r.Body)
	body := string(b)
	f.mu.Lock()
	f.requests = append(f.requests, body)
	f.mu.Unlock()
	var out string
	switch {
	case strings.Contains(body, "<ID>MVCAuditCmp</ID>"):
		out = cmpXML
	case strings.Contains(body, "<ID>MVCAuditGrp</ID>"):
		out = grpXML
	case strings.Contains(body, "<ID>MVCAuditLed</ID>"):
		out = ledXML
	case strings.Contains(body, "<ID>MVCAuditVT</ID>"):
		out = vtXML
	case strings.Contains(body, "<ID>MVCAuditVch</ID>"):
		if strings.Contains(body, "$AlterID &gt; 100") {
			out = `<ENVELOPE><COLLECTION>` + vch("g-3", "20261205", 121, "3") + `</COLLECTION></ENVELOPE>`
		} else if strings.Contains(body, "<SVFROMDATE TYPE='Date'>20261101</SVFROMDATE>") {
			out = `<ENVELOPE><COLLECTION>` + vch("g-1", "20261102", 99, "1") + vch("g-2", "20261103", 100, "2") + vch("g-1", "20261102", 99, "1") + `</COLLECTION></ENVELOPE>`
		} else {
			out = `<ENVELOPE><COLLECTION></COLLECTION></ENVELOPE>`
		}
	case strings.Contains(body, "<ID>MVCAuditIds</ID>"):
		out = `<ENVELOPE><COLLECTION><VOUCHER><GUID>g-1</GUID><DATE>20261102</DATE></VOUCHER></COLLECTION></ENVELOPE>`
	default:
		out = `<ENVELOPE><LINEERROR>Unknown request</LINEERROR></ENVELOPE>`
	}
	if f.utf16 {
		u := utf16.Encode([]rune(out))
		buf := []byte{0xff, 0xfe}
		for _, c := range u {
			buf = append(buf, byte(c), byte(c>>8))
		}
		w.Write(buf)
		return
	}
	w.Write([]byte(out))
}

// A fake website: records every agent request.
type call struct {
	Action string
	Body   map[string]any
}
type fakeSite struct {
	mu       sync.Mutex
	calls    []call
	fullDone bool
	lastAlt  int64
	lockFree bool
	down     bool
	known    map[string]bool
	store    *httptest.Server
}

func (s *fakeSite) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Authorization") != "Bearer mvcd_testkey_0123456789abcdef" {
		w.WriteHeader(401)
		w.Write([]byte(`{"error":"Key not accepted"}`))
		return
	}
	action := strings.TrimPrefix(r.URL.Path, "/api/audit/agent/")
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.down && action != "hello" {
		w.WriteHeader(503)
		return
	}
	var body map[string]any
	if r.Method == "POST" {
		zr, err := gzip.NewReader(r.Body)
		if err == nil {
			_ = json.NewDecoder(zr).Decode(&body)
		}
	}
	s.calls = append(s.calls, call{action, body})
	w.Header().Set("Content-Type", "application/json")
	switch action {
	case "hello":
		json.NewEncoder(w).Encode(map[string]any{"code": "ADVANTAGE", "name": "Advantage Marketing", "tallyCompany": "Advantage Marketing", "folders": []string{"Bank Statements", "GSTR-2B", "Marg Sales"}, "bankFolders": []string{"SBI Current A_c"}, "pullTimes": []string{}, "heartbeatMinutes": 5})
	case "heartbeat":
		json.NewEncoder(w).Encode(map[string]any{"pull": true, "lastAlterId": s.lastAlt, "fullDone": s.fullDone})
	case "lock":
		json.NewEncoder(w).Encode(map[string]any{"granted": s.lockFree || body["release"] == true, "holder": map[bool]string{true: "THIS", false: "OTHER-PC"}[s.lockFree]})
	case "file":
		sha := body["sha256"].(string)
		if s.known[sha] {
			json.NewEncoder(w).Encode(map[string]any{"skip": true})
		} else {
			json.NewEncoder(w).Encode(map[string]any{"skip": false, "url": s.store.URL + "/put/" + sha, "contentType": "application/octet-stream"})
		}
	case "file-done":
		s.known[body["sha256"].(string)] = true
		w.Write([]byte(`{"ok":true}`))
	default:
		w.Write([]byte(`{"ok":true}`))
	}
}

func (s *fakeSite) actions() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []string
	for _, c := range s.calls {
		out = append(out, c.Action)
	}
	return out
}

func setupAgent(t *testing.T, ft *fakeTally, fs *fakeSite) (*Agent, string) {
	t.Helper()
	tally := httptest.NewServer(ft)
	t.Cleanup(tally.Close)
	var puts sync.Map
	store := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		puts.Store(r.URL.Path, len(b))
	}))
	t.Cleanup(store.Close)
	fs.store = store
	if fs.known == nil {
		fs.known = map[string]bool{}
	}
	site := httptest.NewServer(fs)
	t.Cleanup(site.Close)
	dir := t.TempDir()
	drop := filepath.Join(dir, "drop")
	c := &Config{Server: site.URL, TallyURL: tally.URL, PC: "PC-1", Clients: []ClientConf{{Key: "mvcd_testkey_0123456789abcdef", DropFolder: drop}}}
	confPC = "PC-1"
	a := NewAgent(c, dir, log.New(io.Discard, "", 0))
	a.Pause = time.Millisecond
	a.Now = func() time.Time { return time.Date(2026, 12, 13, 15, 0, 0, 0, time.Local) }
	return a, drop
}

func TestParseTally(t *testing.T) {
	for _, u := range []bool{false, true} {
		ft := &fakeTally{utf16: u}
		srv := httptest.NewServer(ft)
		tl := NewTally(srv.URL)
		ctx := context.Background()
		if !tl.Up(ctx) {
			t.Fatal("tally should be up")
		}
		cs, err := tl.Companies(ctx)
		if err != nil || len(cs) != 2 {
			t.Fatalf("companies %v %v", cs, err)
		}
		if cs[0].AltVchID != 120 || cs[0].BooksFrom != "2026-04-01" || cs[0].DataPath != `\\SERVER\TallyData` {
			t.Fatalf("company info %+v", cs[0])
		}
		m, err := tl.Masters(ctx, cs[0])
		if err != nil {
			t.Fatal(err)
		}
		if len(m.Groups) != 3 || len(m.Ledgers) != 3 || m.Ledgers[0].Opening != 50000 || m.Ledgers[0].Closing != 12500 {
			t.Fatalf("masters %+v", m)
		}
		if m.Ledgers[2].Name != "Alpha & Co" || m.Ledgers[2].GSTIN != "23AAACA9999A1Z1" || m.Ledgers[2].PAN != "AAACA9999A" {
			t.Fatalf("ledger gst %+v", m.Ledgers[2])
		}
		if m.vtypes["Cash Payment"] != "Payment" {
			t.Fatalf("voucher type base %v", m.vtypes)
		}
		vs, _, err := tl.Vouchers(ctx, cs[0].Name, m.vtypes, time.Date(2026, 11, 1, 0, 0, 0, 0, time.Local), time.Date(2026, 11, 30, 0, 0, 0, 0, time.Local), 0)
		if err != nil {
			t.Fatal(err)
		}
		if len(vs) != 2 {
			t.Fatalf("the same GUID twice is kept once: %d", len(vs))
		}
		v := vs[0]
		if v.Date != "2026-11-02" || v.Base != "Payment" || v.Type != "Cash Payment" || v.Lines[0].Ledger != "Rent" || v.Lines[0].Amount != 15000 || v.Lines[1].Amount != -15000 {
			t.Fatalf("voucher %+v (debit must be +)", v)
		}
		srv.Close()
	}
}

func TestFirstPullThenChanges(t *testing.T) {
	ft := &fakeTally{}
	fs := &fakeSite{lockFree: true}
	a, _ := setupAgent(t, ft, fs)
	ctx := context.Background()
	a.Tick(ctx, false)
	acts := fs.actions()
	want := []string{"hello", "heartbeat", "lock", "masters"}
	for i, w := range want {
		if acts[i] != w {
			t.Fatalf("calls %v", acts)
		}
	}
	// the first full pull: Apr 2025 (one year back) .. Dec 2026, a month at a time; empty months are not sent,
	// except the last one, which carries "done"
	var months, withVch int
	var done bool
	for _, c := range fs.calls {
		if c.Action == "vouchers" {
			months++
			if n := len(c.Body["vouchers"].([]any)); n > 0 {
				withVch += n
			}
			if c.Body["done"] == true {
				done = true
			}
			if c.Body["full"] != true || c.Body["company"] != "Advantage Marketing" {
				t.Fatalf("full pull flags %v", c.Body)
			}
		}
	}
	if months != 2 || withVch != 2 || !done {
		t.Fatalf("months %d vouchers %d done %v", months, withVch, done)
	}
	if acts[len(acts)-1] != "lock" {
		t.Fatalf("the lock is given back at the end: %v", acts)
	}
	for _, c := range fs.calls {
		if c.Action == "sweep" {
			t.Fatal("no sweep before the first full pull is done")
		}
	}
	// next round: only changes since AlterID 100, then the daily sweep of this year's months
	fs.mu.Lock()
	fs.calls, fs.fullDone, fs.lastAlt = nil, true, 100
	fs.mu.Unlock()
	a.Tick(ctx, false)
	var changes []any
	sweeps := 0
	for _, c := range fs.calls {
		if c.Action == "vouchers" {
			changes = c.Body["vouchers"].([]any)
			if c.Body["full"] != false {
				t.Fatal("changes are not a full pull")
			}
		}
		if c.Action == "sweep" {
			sweeps++
		}
	}
	if len(changes) != 1 || changes[0].(map[string]any)["guid"] != "g-3" {
		t.Fatalf("changes %v", changes)
	}
	if sweeps != 9 { // Apr..Dec 2026
		t.Fatalf("sweeps %d", sweeps)
	}
	// a third round the same day: no second sweep
	fs.mu.Lock()
	fs.calls = nil
	fs.mu.Unlock()
	a.Tick(ctx, false)
	for _, c := range fs.calls {
		if c.Action == "sweep" {
			t.Fatal("sweep is once a day")
		}
	}
	// nothing but exports was ever sent to Tally
	for _, r := range ft.requests {
		if !strings.Contains(r, "<TALLYREQUEST>Export</TALLYREQUEST>") || strings.Contains(r, "Import") {
			t.Fatalf("non-export request to Tally: %s", r)
		}
	}
}

func TestOtherPCHoldsTheLock(t *testing.T) {
	fs := &fakeSite{lockFree: false}
	a, _ := setupAgent(t, &fakeTally{}, fs)
	a.Tick(context.Background(), false)
	for _, x := range fs.actions() {
		if x == "masters" || x == "vouchers" {
			t.Fatal("must not pull while another PC holds the lock")
		}
	}
}

func TestQueueWhenWebsiteDown(t *testing.T) {
	fs := &fakeSite{lockFree: true}
	a, _ := setupAgent(t, &fakeTally{}, fs)
	ctx := context.Background()
	cr := a.clients[0]
	if _, err := cr.site.Hello(ctx); err != nil {
		t.Fatal(err)
	}
	fs.mu.Lock()
	fs.down = true
	fs.mu.Unlock()
	if err := cr.site.Send(ctx, cr.queue, "vouchers", map[string]any{"pc": "PC-1", "vouchers": []any{}}, nil); err != nil {
		t.Fatal("kept for later, not an error:", err)
	}
	if cr.queue.Len() != 1 {
		t.Fatal("queued")
	}
	fs.mu.Lock()
	fs.down, fs.calls = false, nil
	fs.mu.Unlock()
	cr.queue.Flush(ctx, cr.site, a.logf)
	if cr.queue.Len() != 0 || len(fs.actions()) != 1 || fs.actions()[0] != "vouchers" {
		t.Fatalf("flushed: %d left, calls %v", cr.queue.Len(), fs.actions())
	}
}

func TestDropFolderUpload(t *testing.T) {
	fs := &fakeSite{lockFree: true}
	a, drop := setupAgent(t, &fakeTally{}, fs)
	ctx := context.Background()
	a.Tick(ctx, false) // hello makes the folders
	if _, err := os.Stat(filepath.Join(drop, "Bank Statements", "SBI Current A_c")); err != nil {
		t.Fatal("bank sub-folder made from the website's bank list")
	}
	p := filepath.Join(drop, "Bank Statements", "SBI Current A_c", "SBI Nov 2026.csv")
	os.WriteFile(p, []byte("Date,Description,Debit,Credit\n01/11/2026,x,1,\n"), 0o644)
	old := time.Date(2026, 12, 13, 14, 0, 0, 0, time.Local)
	os.Chtimes(p, old, old)
	os.WriteFile(filepath.Join(drop, "GSTR-2B", "~$open.xlsx"), []byte("lock"), 0o644)
	fs.mu.Lock()
	fs.calls = nil
	fs.mu.Unlock()
	a.ScanFolder(ctx, a.clients[0])
	var file, done int
	for _, c := range fs.calls {
		if c.Action == "file" {
			file++
			if c.Body["folder"] != "Bank Statements/SBI Current A_c" || c.Body["name"] != "SBI Nov 2026.csv" {
				t.Fatalf("file meta %v", c.Body)
			}
		}
		if c.Action == "file-done" {
			done++
		}
	}
	if file != 1 || done != 1 {
		t.Fatalf("file %d done %d (Excel lock files are skipped)", file, done)
	}
	// unchanged: not sent again; changed: sent again
	fs.mu.Lock()
	fs.calls = nil
	fs.mu.Unlock()
	a.ScanFolder(ctx, a.clients[0])
	if len(fs.actions()) != 0 {
		t.Fatalf("unchanged file sent again: %v", fs.actions())
	}
}

func TestNewer(t *testing.T) {
	if !newer("1.0.10", "1.0.9") || newer("1.0.0", "1.0.0") || newer("0.9", "1.0.0") {
		t.Fatal("version compare")
	}
	if num("(-)1,500.00") != -1500 || num("") != 0 || round2(-0.005) != -0.01 {
		t.Fatal("numbers")
	}
	if !bytes.Equal([]byte(decodeTally([]byte{0xff, 0xfe, 'A', 0, 'B', 0})), []byte("AB")) {
		t.Fatal("utf16")
	}
}
