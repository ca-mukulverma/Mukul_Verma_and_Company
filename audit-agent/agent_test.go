package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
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
const vtXML = `<ENVELOPE><COLLECTION><VOUCHERTYPE NAME="Payment"><PARENT>Payment</PARENT></VOUCHERTYPE><VOUCHERTYPE NAME="Cash Payment"><PARENT>Payment</PARENT></VOUCHERTYPE>` +
	`<VOUCHERTYPE NAME="Receipt BR"><PARENT>Receipt BR</PARENT><RESERVEDNAME>Receipt</RESERVEDNAME></VOUCHERTYPE><VOUCHERTYPE NAME="RECEIVED HO"><PARENT>Receipt BR</PARENT></VOUCHERTYPE></COLLECTION></ENVELOPE>`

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
		} else {
			// the vouchers dated in the range asked (g-1 twice: Tally can list a voucher twice)
			m := fakeRange.FindStringSubmatch(body)
			in := func(d string) bool { return m != nil && d >= m[1] && d <= m[2] }
			out = `<ENVELOPE><COLLECTION>`
			if in("20261102") {
				out += vch("g-1", "20261102", 99, "1")
			}
			if in("20261103") {
				out += vch("g-2", "20261103", 100, "2")
			}
			if in("20261102") {
				out += vch("g-1", "20261102", 99, "1")
			}
			out += `</COLLECTION></ENVELOPE>`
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
	shared   string       // the documents folder set on the desk (hello / heartbeat)
	offer    *UpdateOffer // an update offered in the heartbeat
	askURL   string       // the link to the "Check now" file given in the heartbeat
	company  string       // the Tally company name sent in the heartbeat (corrected on the desk)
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
		json.NewEncoder(w).Encode(map[string]any{"code": "ADVANTAGE", "name": "Advantage Marketing", "tallyCompany": "Advantage Marketing", "folders": []string{"Bank Statements", "GSTR-2B", "Marg Sales"}, "bankFolders": []string{"SBI Current A_c"}, "pullTimes": []string{}, "heartbeatMinutes": 5, "dropFolder": s.shared})
	case "heartbeat":
		json.NewEncoder(w).Encode(map[string]any{"pull": true, "lastAlterId": s.lastAlt, "fullDone": s.fullDone, "dropFolder": s.shared, "update": s.offer, "askUrl": s.askURL, "tallyCompany": s.company})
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
	a.Restart = func() {}
	a.Shares = func() map[string]string { return nil }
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
	if acts[len(acts)-2] != "lock" || acts[len(acts)-1] != "changed" {
		t.Fatalf("the lock is given back, then the desk is told to run the checks: %v", acts)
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
	for _, x := range fs.actions() {
		if x != "lock" { // the file lock is taken and given back; nothing is sent
			t.Fatalf("unchanged file sent again: %v", fs.actions())
		}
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

func TestSharedFolderFromTheDesk(t *testing.T) {
	shared := filepath.Join(t.TempDir(), "Shared", "MVC Audit", "Advantage")
	fs := &fakeSite{lockFree: true, shared: shared}
	a, _ := setupAgent(t, &fakeTally{}, fs)
	a.clients[0].conf.DropFolder = "" // nothing set on the PC
	ctx := context.Background()
	a.Tick(ctx, false)
	if _, err := os.Stat(filepath.Join(shared, "Marg Sales")); err != nil {
		t.Fatal("sub-folders made in the folder set on the desk")
	}
	p := filepath.Join(shared, "Marg Sales", "Marg sales Nov.xlsx")
	os.WriteFile(p, []byte("marg"), 0o644)
	old := time.Date(2026, 12, 13, 14, 0, 0, 0, time.Local)
	os.Chtimes(p, old, old)
	fs.mu.Lock()
	fs.calls = nil
	fs.mu.Unlock()
	a.Tick(ctx, true)
	var hbFolder map[string]any
	got := map[string]int{}
	for _, c := range fs.calls {
		got[c.Action]++
		if c.Action == "heartbeat" {
			hbFolder, _ = c.Body["folder"].(map[string]any)
		}
		if c.Action == "lock" && c.Body["what"] == "files" && c.Body["release"] != true {
			got["fileslock"]++
		}
	}
	if got["file"] != 1 || got["file-done"] != 1 || got["fileslock"] != 1 || got["changed"] != 1 {
		t.Fatalf("calls %v", got)
	}
	if hbFolder == nil || hbFolder["ok"] != true || hbFolder["path"] != shared {
		t.Fatalf("the heartbeat says this PC can open the folder: %v", hbFolder)
	}
	// another PC is reading the folder: this one leaves it
	fs.mu.Lock()
	fs.calls, fs.lockFree = nil, false
	fs.mu.Unlock()
	os.WriteFile(filepath.Join(shared, "Marg Sales", "second.xlsx"), []byte("x"), 0o644)
	os.Chtimes(filepath.Join(shared, "Marg Sales", "second.xlsx"), old, old)
	a.ScanFolder(ctx, a.clients[0])
	for _, x := range fs.actions() {
		if x == "file" {
			t.Fatal("must not read the folder while another PC does")
		}
	}
	// a folder the PC cannot open is reported, not an error
	fs.mu.Lock()
	fs.shared = string(filepath.Separator) + filepath.Join("proc", "no-such", "x") // cannot be made
	fs.calls = nil
	fs.mu.Unlock()
	a.Tick(ctx, false)
	a.Tick(ctx, false)
	for _, c := range fs.calls {
		if c.Action == "heartbeat" {
			hbFolder, _ = c.Body["folder"].(map[string]any)
		}
	}
	if hbFolder == nil || hbFolder["ok"] != false || hbFolder["error"] == "" {
		t.Fatalf("an unreadable folder is reported: %v", hbFolder)
	}
}

func TestResolveShare(t *testing.T) {
	shares := map[string]string{"Tally Data": `D:\Tally Data`, "Docs": `E:\Office`}
	cases := []struct{ in, host, want string }{
		{`\\ACCOUNTS-PC\Docs\MVC Audit\Advantage`, "accounts-pc", filepath.Join(`E:\Office`, "MVC Audit", "Advantage")},
		{`\\ACCOUNTS-PC\Docs\MVC Audit`, "OTHER-PC", `\\ACCOUNTS-PC\Docs\MVC Audit`},
		{`\\ACCOUNTS-PC\Missing\x`, "ACCOUNTS-PC", `\\ACCOUNTS-PC\Missing\x`},
		{`D:\MVC Audit`, "ACCOUNTS-PC", `D:\MVC Audit`},
	}
	for _, c := range cases {
		if got := resolveShare(c.in, c.host, shares); got != c.want {
			t.Errorf("%s on %s: %s, want %s", c.in, c.host, got, c.want)
		}
	}
}

func TestUpdateFromTheHeartbeat(t *testing.T) {
	newProgram := bytes.Repeat([]byte("NEW"), 400)
	sum := sha256.Sum256(newProgram)
	var downloads int
	dl := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer mvcd_testkey_0123456789abcdef" {
			w.WriteHeader(401)
			return
		}
		downloads++
		w.Write(newProgram)
	}))
	defer dl.Close()
	old := version
	version = "1.0.0"
	defer func() { version = old }()
	fs := &fakeSite{lockFree: true}
	a, _ := setupAgent(t, &fakeTally{}, fs)
	exe := filepath.Join(t.TempDir(), "MVCAuditAgent.exe")
	os.WriteFile(exe, []byte("OLD PROGRAM"), 0o755)
	a.Exe, a.MinSize = exe, 100
	restarted := 0
	a.Restart = func() { restarted++ }
	ctx := context.Background()

	// a bad download (wrong SHA-256) is not installed, and the failure is reported in the next heartbeat
	fs.offer = &UpdateOffer{Version: "1.1.0", URL: dl.URL + "/v", SHA256: strings.Repeat("0", 64)}
	a.Tick(ctx, false)
	if b, _ := os.ReadFile(exe); string(b) != "OLD PROGRAM" || restarted != 0 {
		t.Fatal("a wrong download must not replace the program")
	}
	fs.mu.Lock()
	fs.calls = nil
	fs.mu.Unlock()
	a.Tick(ctx, false)
	if downloads != 1 {
		t.Fatalf("a failed version waits an hour before trying again: %d downloads", downloads)
	}
	var lu map[string]any
	for _, c := range fs.calls {
		if c.Action == "heartbeat" {
			lu, _ = c.Body["lastUpdate"].(map[string]any)
		}
	}
	if lu == nil || lu["to"] != "1.1.0" || !strings.Contains(fmt.Sprint(lu["error"]), "SHA-256") {
		t.Fatalf("the failure is reported: %v", lu)
	}

	// the right one: installed, old program kept aside, restart asked
	fs.offer = &UpdateOffer{Version: "1.2.0", URL: dl.URL + "/v", SHA256: hex.EncodeToString(sum[:])}
	a.Tick(ctx, false)
	if b, _ := os.ReadFile(exe); !bytes.Equal(b, newProgram) || restarted != 1 {
		t.Fatalf("installed and restarted: restarted=%d", restarted)
	}
	if b, _ := os.ReadFile(exe + ".old"); string(b) != "OLD PROGRAM" {
		t.Fatal("the old program is kept as .old")
	}
	if u := a.loadUpdateStatus(); u == nil || u.To != "1.2.0" || u.Error != "" {
		t.Fatalf("status %+v", u)
	}
	// no offer, or an older one: nothing happens
	fs.offer = &UpdateOffer{Version: "0.9.0", URL: dl.URL + "/v", SHA256: hex.EncodeToString(sum[:])}
	a.Tick(ctx, false)
	if restarted != 1 {
		t.Fatal("never goes back to an older version")
	}
}

func TestExportFile(t *testing.T) {
	srv := httptest.NewServer(&fakeTally{})
	defer srv.Close()
	tl := NewTally(srv.URL)
	ctx := context.Background()
	cs, err := tl.Companies(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	n, err := Export(ctx, tl, cs[0], time.Date(2026, 11, 1, 0, 0, 0, 0, time.Local), time.Date(2026, 12, 13, 0, 0, 0, 0, time.Local), &buf, func(string) {})
	if err != nil || n != 2 {
		t.Fatalf("export: %d %v", n, err)
	}
	zr, err := gzip.NewReader(&buf)
	if err != nil {
		t.Fatal(err)
	}
	var f map[string]any
	if err := json.NewDecoder(zr).Decode(&f); err != nil {
		t.Fatal(err)
	}
	m := f["masters"].(map[string]any)
	if f["format"] != "mvc-audit-export" || len(f["vouchers"].([]any)) != 2 || len(m["ledgers"].([]any)) != 3 || f["company"].(map[string]any)["name"] != "Advantage Marketing" {
		t.Fatalf("file %v", f["format"])
	}
}

func TestChangedAskedAgainWhenTooSoon(t *testing.T) {
	fs := &fakeSite{lockFree: true}
	a, _ := setupAgent(t, &fakeTally{}, fs)
	ctx := context.Background()
	a.Tick(ctx, false) // hello
	cr := a.clients[0]
	pending := true
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/changed") {
			json.NewEncoder(w).Encode(map[string]any{"ok": true, "checks": "x", "pending": pending})
			return
		}
		fs.ServeHTTP(w, r)
	}))
	defer srv.Close()
	cr.site.Base = srv.URL
	cr.changed = true
	a.Tick(ctx, false)
	if !cr.changed {
		t.Fatal("too soon: the agent asks again later")
	}
	pending = false
	a.Tick(ctx, false)
	if cr.changed {
		t.Fatal("checked: nothing more to ask")
	}
}

// "Check now" on the desk: the PC reads the ask file (no key, straight from storage) and does a round at once, once
// per press; a press from before the program started is not acted on, and a dead link changes nothing.
func TestCheckNowFromTheDesk(t *testing.T) {
	var mu sync.Mutex
	ask, status, reads := "", 404, 0
	store := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		reads++
		if r.Header.Get("Authorization") != "" {
			t.Error("the ask file is read without the key")
		}
		w.WriteHeader(status)
		if status == 200 {
			w.Write([]byte(ask))
		}
	}))
	defer store.Close()
	fs := &fakeSite{lockFree: true, fullDone: true, askURL: store.URL + "/audit/ADV/ask.json?sig=x"}
	a, _ := setupAgent(t, &fakeTally{}, fs)
	ctx := context.Background()
	a.Tick(ctx, true)
	cr := a.clients[0]
	if cr.askURL != fs.askURL {
		t.Fatalf("the heartbeat's link is kept: %q", cr.askURL)
	}
	set := func(st int, body string) { mu.Lock(); status, ask = st, body; mu.Unlock() }
	heartbeats := func() int {
		fs.mu.Lock()
		defer fs.mu.Unlock()
		n := 0
		for _, c := range fs.calls {
			if c.Action == "heartbeat" {
				n++
			}
		}
		return n
	}

	if len(a.AskedClients(ctx)) != 0 { // never pressed
		t.Fatal("nothing pressed yet")
	}
	set(200, `{"at":"2026-12-13T09:00:00.000Z","by":"Asha"}`)
	if len(a.AskedClients(ctx)) != 1 {
		t.Fatal("a press after the first look is acted on")
	}
	if len(a.AskedClients(ctx)) != 0 {
		t.Fatal("the same press only once")
	}
	set(403, "")
	if len(a.AskedClients(ctx)) != 0 || cr.state.LastAsk != "2026-12-13T09:00:00.000Z" {
		t.Fatal("a dead link changes nothing")
	}

	// a new press makes the round: heartbeat now, and the checks are asked for as "asked"
	set(200, `{"at":"2026-12-13T09:30:00.000Z","by":"Asha"}`)
	before := heartbeats()
	cr.changed = true
	a.AskAfter(ctx)
	if heartbeats() != before+1 {
		t.Fatal("asked: a heartbeat at once")
	}
	fs.mu.Lock()
	var asked any
	for _, c := range fs.calls {
		if c.Action == "changed" {
			asked = c.Body["asked"]
		}
	}
	fs.mu.Unlock()
	if asked != true {
		t.Fatalf("the checks are run as asked: %v", asked)
	}

	// a restarted program notes the press already there and does not act on it again
	b := NewAgent(a.Conf, a.Dir, a.Log)
	b.clients[0].askURL = fs.askURL
	if len(b.AskedClients(ctx)) != 0 {
		t.Fatal("already acted on before the restart")
	}
	b.clients[0].state.LastAsk = ""
	if len(b.AskedClients(ctx)) != 0 {
		t.Fatal("first look (no state): only noted")
	}
}

// Only the client whose staff pressed gets the round; the others wait for the hour.
func TestCheckNowOnlyThatClient(t *testing.T) {
	fs := &fakeSite{lockFree: true, fullDone: true}
	a, _ := setupAgent(t, &fakeTally{}, fs)
	ctx := context.Background()
	a.Tick(ctx, false)
	other := &clientRun{conf: ClientConf{Key: "x"}, site: a.clients[0].site, queue: a.clients[0].queue, path: filepath.Join(a.Dir, "state-x.json")}
	other.state.Files = map[string]seenFile{}
	a.clients = append(a.clients, other)
	fs.mu.Lock()
	fs.calls = nil
	fs.mu.Unlock()
	a.round(ctx, false, map[*clientRun]bool{a.clients[0]: true}, false)
	fs.mu.Lock()
	defer fs.mu.Unlock()
	for _, c := range fs.calls {
		if c.Action == "hello" {
			t.Fatal("the other client is not contacted")
		}
	}
}

// A slow Tally: a piece of more than 2 days gets no answer in time; the export reads it again in smaller parts and
// still gets every voucher.
var fakeRange = regexp.MustCompile(`<SVFROMDATE TYPE='Date'>(\d{8})</SVFROMDATE><SVTODATE TYPE='Date'>(\d{8})</SVTODATE>`)

func TestExportSlowTallySplits(t *testing.T) {
	re := fakeRange
	ft := &fakeTally{}
	var mu sync.Mutex
	asked := map[string]int{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "POST" {
			b, _ := io.ReadAll(r.Body)
			if m := re.FindStringSubmatch(string(b)); m != nil {
				f, _ := time.Parse("20060102", m[1])
				e, _ := time.Parse("20060102", m[2])
				mu.Lock()
				asked[m[1]+"-"+m[2]]++
				mu.Unlock()
				if e.Sub(f) > 24*time.Hour {
					select {
					case <-r.Context().Done():
					case <-time.After(2 * time.Second):
					}
					return
				}
			}
			r.Body = io.NopCloser(bytes.NewReader(b))
		}
		ft.ServeHTTP(w, r)
	}))
	defer srv.Close()
	oldWait, oldDays := ExportWait, ExportDays
	ExportWait, ExportDays = 300*time.Millisecond, 7
	defer func() { ExportWait, ExportDays = oldWait, oldDays }()
	tl := NewTally(srv.URL)
	ctx := context.Background()
	cs, err := tl.Companies(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	var lines []string
	_, err = Export(ctx, tl, cs[0], time.Date(2026, 12, 1, 0, 0, 0, 0, time.Local), time.Date(2026, 12, 7, 0, 0, 0, 0, time.Local), &buf, func(s string) { lines = append(lines, s) })
	if err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	// 1-7 (slow) -> 1-3 (slow) -> 1, 2-3; 4-7 (slow) -> 4-5, 6-7: every day read once in a piece Tally answered
	for _, k := range []string{"20261201-20261207", "20261201-20261203", "20261201-20261201", "20261202-20261203", "20261204-20261207", "20261204-20261205", "20261206-20261207"} {
		if asked[k] != 1 {
			t.Fatalf("pieces asked %v", asked)
		}
	}
	if !strings.Contains(strings.Join(lines, "\n"), "smaller parts") {
		t.Fatalf("tells the user: %v", lines)
	}
}

func TestDayRanges(t *testing.T) {
	r := dayRanges(time.Date(2025, 4, 1, 0, 0, 0, 0, time.Local), time.Date(2025, 4, 16, 0, 0, 0, 0, time.Local), 7)
	if len(r) != 3 || r[0][1].Day() != 7 || r[1][0].Day() != 8 || r[2][0].Day() != 15 || r[2][1].Day() != 16 {
		t.Fatalf("%v", r)
	}
}

// A company that renamed a built-in voucher type: its types still get the built-in base.
func TestRenamedVoucherTypes(t *testing.T) {
	srv := httptest.NewServer(&fakeTally{})
	defer srv.Close()
	tl := NewTally(srv.URL)
	cs, err := tl.Companies(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	m, err := tl.Masters(context.Background(), cs[0])
	if err != nil {
		t.Fatal(err)
	}
	if m.vtypes["RECEIVED HO"] != "Receipt" || m.vtypes["Receipt BR"] != "Receipt" || m.vtypes["Cash Payment"] != "Payment" {
		t.Fatalf("bases %v", m.vtypes)
	}
}

// The company name corrected on the desk reaches a running agent at its next contact; why nothing is pulled is logged once.
func TestCompanyNameFromHeartbeatAndWhyLogged(t *testing.T) {
	fs := &fakeSite{lockFree: true, fullDone: true}
	a, _ := setupAgent(t, &fakeTally{}, fs)
	var logs strings.Builder
	a.Log = log.New(&logs, "", 0)
	ctx := context.Background()
	a.Tick(ctx, false)
	cr := a.clients[0]
	cr.hello.TallyCompany = "Wrong Name"
	a.Tick(ctx, false)
	if !strings.Contains(logs.String(), "\"Wrong Name\" is not open in Tally here") {
		t.Fatalf("logs: %s", logs.String())
	}
	before := strings.Count(logs.String(), "is not open in Tally here")
	a.Tick(ctx, false)
	if strings.Count(logs.String(), "is not open in Tally here") != before {
		t.Fatal("logged once, not every round")
	}
	fs.mu.Lock()
	fs.company = "Advantage Marketing"
	fs.mu.Unlock()
	a.Tick(ctx, false)
	if cr.hello.TallyCompany != "Advantage Marketing" || !strings.Contains(logs.String(), "pulling from this PC") {
		t.Fatalf("name %q logs %s", cr.hello.TallyCompany, logs.String())
	}
}

// Tally lists only the active company though another is loaded: the client's company is asked for by name.
func TestCompanyFoundByNameWhenNotListed(t *testing.T) {
	ft := &fakeTally{}
	fs := &fakeSite{lockFree: true}
	a, _ := setupAgent(t, ft, fs)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "POST" {
			b, _ := io.ReadAll(r.Body)
			body := string(b)
			if strings.Contains(body, "<ID>MVCAuditCmp</ID>") { // the list: only another company
				w.Write([]byte(`<ENVELOPE><COLLECTION><COMPANY NAME="Rudra Herbals"><NAME>Rudra Herbals</NAME></COMPANY></COLLECTION></ENVELOPE>`))
				return
			}
			if strings.Contains(body, "<ID>MVCAuditCmp1</ID>") {
				if !strings.Contains(body, "<SVCURRENTCOMPANY>Advantage Marketing</SVCURRENTCOMPANY>") {
					t.Error("asked by its name")
				}
				w.Write([]byte(cmpXML))
				return
			}
			r.Body = io.NopCloser(bytes.NewReader(b))
		}
		ft.ServeHTTP(w, r)
	}))
	defer srv.Close()
	a.Tally = NewTally(srv.URL)
	a.Tick(context.Background(), false)
	acts := fs.actions()
	if !strings.Contains(strings.Join(acts, ","), "masters") {
		t.Fatalf("pulled: %v", acts)
	}
	fs.mu.Lock()
	defer fs.mu.Unlock()
	for _, c := range fs.calls {
		if c.Action == "heartbeat" {
			got, _ := json.Marshal(c.Body["companies"])
			if !strings.Contains(string(got), "Advantage Marketing") || !strings.Contains(string(got), "Rudra Herbals") {
				t.Fatalf("companies told to the desk: %s", got)
			}
			return
		}
	}
}

// The first full pull goes in turns: it stops after its turn, says there is more, and goes on where it stopped.
func TestFirstPullInTurns(t *testing.T) {
	ft := &fakeTally{}
	fs := &fakeSite{lockFree: true}
	a, _ := setupAgent(t, ft, fs)
	a.PullTurn = time.Nanosecond // one week per turn
	ctx := context.Background()
	if !a.Tick(ctx, false) {
		t.Fatal("more to come after the first turn")
	}
	cr := a.clients[0]
	if cr.state.FullNext == "" {
		t.Fatal("where it got to is kept")
	}
	turns := 1
	for a.Tick(ctx, false) {
		turns++
		if turns > 200 {
			t.Fatal("never finishes")
		}
	}
	if cr.state.FullNext != "" || turns < 20 { // about a turn per week of the books
		t.Fatalf("finished after %d turns, next %q", turns, cr.state.FullNext)
	}
	fs.mu.Lock()
	defer fs.mu.Unlock()
	var done int
	var vch int
	for _, c := range fs.calls {
		if c.Action == "vouchers" {
			vch += len(c.Body["vouchers"].([]any))
			if c.Body["done"] == true {
				done++
			}
		}
	}
	if done != 1 || vch != 2 {
		t.Fatalf("done %d, vouchers %d (each sent once)", done, vch)
	}
}
