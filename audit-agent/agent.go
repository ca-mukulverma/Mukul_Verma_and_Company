package main

// The agent's work loop (docs/AUDIT_DESK.md "The Windows agent"):
//   once an hour       - is Tally open on this PC, with which companies? tell the website (heartbeat)
//                      - send anything waiting in the queue
//   when the website says so (something changed in Tally, "Check now", first pull) or at the set pull times
//                      - take the pull lock (only one PC pulls a company at a time), read Tally, send, give the lock back
//                      - upload new files from the documents folder; tell the website, which runs the checks
//   every 3 minutes    - read the desk's "Check now" file (straight from storage, through a link the heartbeat
//                        gave); when MVC staff pressed it, do the hourly round now for that client
// Reading Tally is done in small pieces (a month at a time) with pauses, and stops when Tally is slow, so the person
// working in Tally does not notice.

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type ClientConf struct {
	Key string `json:"key"` // the client's key from Control Centre (mvcd_...)
	// Only to override the website: the documents folder normally comes from the client's settings on the desk
	// (the shared-drive folder the client's staff fill every day), so nothing is set on the PCs.
	DropFolder string `json:"dropFolder,omitempty"`
}

type Config struct {
	Server   string       `json:"server"` // https://mvcompany.vercel.app
	TallyURL string       `json:"tallyUrl"`
	PC       string       `json:"pc,omitempty"` // defaults to the computer name
	Clients  []ClientConf `json:"clients"`
}

var (
	confPC  string
	version = "0.0.0" // set by build.sh
)

func pcName() string {
	if confPC != "" {
		return confPC
	}
	h, _ := os.Hostname()
	if h == "" {
		h = "PC"
	}
	return h
}

func LoadConfig(path string) (*Config, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var c Config
	if err := json.Unmarshal(b, &c); err != nil {
		return nil, fmt.Errorf("%s is not valid: %w", path, err)
	}
	if c.TallyURL == "" {
		c.TallyURL = "http://localhost:9000"
	}
	if c.Server == "" {
		c.Server = "https://mvcompany.vercel.app"
	}
	confPC = c.PC
	return &c, nil
}

// ---------------------------------------------------------------- per-client state kept on this PC

type seenFile struct {
	Size int64  `json:"size"`
	Mod  int64  `json:"mod"`
	SHA  string `json:"sha"`
	Done bool   `json:"done"`
}

type LocalState struct {
	LastSweep string `json:"lastSweep"` // yyyy-mm-dd
	LastTimed string `json:"lastTimed"` // the last set-time pull: yyyy-mm-dd hh:mm
	LastAsk   string `json:"lastAsk"`   // the last "Check now" acted on (its time from the desk)
	// the first full pull goes in turns with the other clients: where it got to, and the first day it started from
	FullNext  string              `json:"fullNext,omitempty"`
	FullFirst string              `json:"fullFirst,omitempty"`
	Files     map[string]seenFile `json:"files"` // drop-folder path -> what was uploaded
}

type Agent struct {
	Conf    *Config
	Dir     string // %ProgramData%\MVC Audit Agent
	Tally   *Tally
	HTTP    *http.Client
	Log     *log.Logger
	Pause   time.Duration // between Tally requests during a pull
	Now     func() time.Time
	Exe     string                   // the program to replace on update (default: this program)
	MinSize int64                    // a download smaller than this is not a program
	Restart func()                   // after an update: stop so Windows starts the new program
	Shares  func() map[string]string // this PC's shared folders: share name -> local path (Windows)
	// how often the "Check now" file is read between the hourly rounds
	AskEvery time.Duration
	// how long one client's first full pull goes on before the next client's turn
	PullTurn time.Duration
	mu       sync.Mutex
	clients  []*clientRun
}

type clientRun struct {
	conf  ClientConf
	site  *Site
	queue *Queue
	hello *Hello
	state LocalState
	path  string
	// set when Tally changes or files were sent: the website is told so it runs the checks
	changed bool
	// the documents folder as last seen from this PC (for the heartbeat)
	folder map[string]any
	// the link to the desk's "Check now" file, from the last heartbeat (valid a few hours)
	askURL string
	// why this PC does not pull (logged once when it changes)
	why string
}

func NewAgent(c *Config, dir string, logger *log.Logger) *Agent {
	a := &Agent{Conf: c, Dir: dir, Tally: NewTally(c.TallyURL), HTTP: &http.Client{Timeout: 2 * time.Minute}, Log: logger, Pause: 400 * time.Millisecond, Now: time.Now,
		MinSize: 1 << 20, Restart: func() { os.Exit(3) }, Shares: localShares, AskEvery: 3 * time.Minute, PullTurn: 10 * time.Minute}
	for i, cc := range c.Clients {
		id := fmt.Sprintf("client%d", i+1)
		cr := &clientRun{conf: cc, site: &Site{Base: c.Server, Key: cc.Key, Client: a.HTTP, Version: version},
			queue: &Queue{Dir: filepath.Join(dir, "queue", id)}, path: filepath.Join(dir, "state-"+id+".json")}
		if b, err := os.ReadFile(cr.path); err == nil {
			_ = json.Unmarshal(b, &cr.state)
		}
		if cr.state.Files == nil {
			cr.state.Files = map[string]seenFile{}
		}
		a.clients = append(a.clients, cr)
	}
	return a
}

func (a *Agent) logf(f string, v ...any) { a.Log.Printf(f, v...) }

func (cr *clientRun) save() {
	b, _ := json.MarshalIndent(cr.state, "", " ")
	_ = os.WriteFile(cr.path+".tmp", b, 0o600)
	_ = os.Rename(cr.path+".tmp", cr.path)
}

// errMore: a first full pull stopped for the other clients' turn; it goes on at the next round.
var errMore = errors.New("first pull continues in the next turn")

// Run loops until ctx ends: a round every hour, and in between a round for a client whose staff pressed "Check now".
func (a *Agent) Run(ctx context.Context) {
	a.logf("MVC Audit Agent %s started on %s (Tally %s, %d client(s))", version, pcName(), a.Conf.TallyURL, len(a.clients))
	for {
		for a.Tick(ctx, true) && ctx.Err() == nil { // a first pull has more: the next turn at once
			time.Sleep(2 * time.Second)
		}
		every := 60 * time.Minute
		for _, cr := range a.clients {
			if cr.hello != nil && cr.hello.HeartbeatMinutes > 0 {
				every = time.Duration(cr.hello.HeartbeatMinutes) * time.Minute
			}
		}
		if !a.waitAsking(ctx, every) {
			a.logf("stopping")
			return
		}
	}
}

// waitAsking waits `every`, reading the "Check now" file every AskEvery meanwhile; false when ctx ended.
func (a *Agent) waitAsking(ctx context.Context, every time.Duration) bool {
	end := time.Now().Add(every)
	for {
		left := time.Until(end)
		if left <= 0 {
			return true
		}
		step := a.AskEvery
		if step <= 0 || step > left {
			step = left
		}
		select {
		case <-ctx.Done():
			return false
		case <-time.After(step):
		}
		a.AskAfter(ctx)
	}
}

// AskAfter: a round now for the clients whose staff pressed "Check now" since the last look.
func (a *Agent) AskAfter(ctx context.Context) {
	// a press on any client's page: a round for every client on this PC (both companies may be open here)
	if asked := a.AskedClients(ctx); len(asked) > 0 {
		for a.round(ctx, true, nil, true) && ctx.Err() == nil {
			time.Sleep(2 * time.Second)
		}
	}
}

// AskedClients reads each client's "Check now" file and returns the clients pressed since the last look.
func (a *Agent) AskedClients(ctx context.Context) map[*clientRun]bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	out := map[*clientRun]bool{}
	for _, cr := range a.clients {
		if a.checkAsk(ctx, cr) {
			out[cr] = true
		}
	}
	return out
}

// checkAsk: is there a "Check now" newer than the last one acted on? Read straight from storage with the link from
// the heartbeat: no key is sent and the website is not called. The first look only notes what is there, so a press
// from before this program started is not acted on again.
func (a *Agent) checkAsk(ctx context.Context, cr *clientRun) bool {
	if cr.askURL == "" {
		return false
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "GET", cr.askURL, nil)
	if err != nil {
		return false
	}
	res, err := a.HTTP.Do(req)
	if err != nil {
		return false
	}
	defer res.Body.Close()
	var ask struct {
		At string `json:"at"`
		By string `json:"by"`
	}
	switch {
	case res.StatusCode == 404: // never pressed
		ask.At = "0"
	case res.StatusCode != 200: // e.g. the link ran out: the next heartbeat brings a new one
		return false
	default:
		if json.NewDecoder(io.LimitReader(res.Body, 4096)).Decode(&ask) != nil || ask.At == "" {
			return false
		}
	}
	first := cr.state.LastAsk == ""
	if ask.At <= cr.state.LastAsk {
		return false
	}
	cr.state.LastAsk = ask.At
	cr.save()
	if first || ask.At == "0" {
		return false
	}
	name := "client"
	if cr.hello != nil {
		name = cr.hello.Name
	}
	a.logf("%s: \"Check now\" from %s", name, ask.By)
	return true
}

// Tick is one round for every client: heartbeat, queue, pull if needed, files, checks, update. True when a client's
// first full pull stopped for the other clients' turn and has more to send.
func (a *Agent) Tick(ctx context.Context, files bool) bool {
	return a.round(ctx, files, nil, false)
}

// round does Tick for the clients in `only` (all when nil); `asked` means MVC staff pressed "Check now".
func (a *Agent) round(ctx context.Context, files bool, only map[*clientRun]bool, asked bool) (more bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	up := a.Tally.Up(ctx)
	var comps []CompanyInfo
	var terr string
	if up {
		var err error
		comps, err = a.Tally.Companies(ctx)
		if err != nil {
			terr = err.Error()
		}
	}
	names := []string{}
	for _, c := range comps {
		names = append(names, c.Name)
	}
	var offer *UpdateOffer
	var offerSite *Site
	for _, cr := range a.clients {
		if only != nil && !only[cr] {
			continue
		}
		if cr.hello == nil {
			h, err := cr.site.Hello(ctx)
			if err != nil {
				a.logf("hello: %v", err)
				continue
			}
			cr.hello = h
			a.makeFolders(cr)
		}
		cr.queue.Flush(ctx, cr.site, a.logf)
		find := func() *CompanyInfo {
			for i := range comps {
				if strings.EqualFold(strings.TrimSpace(comps[i].Name), strings.TrimSpace(cr.hello.TallyCompany)) {
					return &comps[i]
				}
			}
			return nil
		}
		mine := find()
		if mine == nil && up { // not in Tally's list: ask for it by name (Tally may list only the active company)
			if c, err := a.Tally.CompanyNamed(ctx, cr.hello.TallyCompany); err == nil && c != nil {
				comps = append(comps, *c)
				names = append(names, c.Name)
				mine = find()
			}
		}
		hb := map[string]any{"pc": pcName(), "version": version, "tally": up, "companies": names, "queue": cr.queue.Len(), "folder": cr.folder}
		if u := a.loadUpdateStatus(); u != nil {
			hb["lastUpdate"] = u
		}
		if terr != "" {
			hb["error"] = terr
		}
		if mine != nil {
			hb["altVchId"], hb["altMstId"], hb["dataPath"] = mine.AltVchID, mine.AltMstID, mine.DataPath
		}
		var ans struct {
			Pull          bool         `json:"pull"`
			PullNow       bool         `json:"pullNow"`
			MastersChange bool         `json:"mastersChanged"`
			AskURL        string       `json:"askUrl"`
			LastAlterID   int64        `json:"lastAlterId"`
			FullDone      bool         `json:"fullDone"`
			DropFolder    string       `json:"dropFolder"`
			TallyCompany  string       `json:"tallyCompany"`
			Update        *UpdateOffer `json:"update"`
		}
		if err := cr.site.Post(ctx, "heartbeat", hb, &ans); err != nil {
			a.logf("%s heartbeat: %v", cr.hello.Name, err)
		} else {
			if ans.DropFolder != cr.hello.DropFolder { // changed on the desk: use it from now on
				cr.hello.DropFolder = ans.DropFolder
				a.makeFolders(cr)
			}
			if ans.AskURL != "" {
				cr.askURL = ans.AskURL
			}
			if ans.TallyCompany != "" && ans.TallyCompany != cr.hello.TallyCompany { // corrected in the desk's Settings
				a.logf("%s: company name in Tally is now \"%s\" (was \"%s\")", cr.hello.Name, ans.TallyCompany, cr.hello.TallyCompany)
				cr.hello.TallyCompany = ans.TallyCompany
				mine = find()
			}
			if ans.Update != nil && offer == nil {
				offer, offerSite = ans.Update, cr.site
			}
		}
		// say once (when it changes) why nothing is pulled on this PC
		why := ""
		switch {
		case !up:
			why = fmt.Sprintf("Tally is not answering at %s (not open here, or F1 > Settings > Connectivity is not \"Both\", port 9000)", a.Conf.TallyURL)
		case mine == nil:
			why = fmt.Sprintf("\"%s\" is not open in Tally here (open: %s); nothing to pull on this PC", cr.hello.TallyCompany, strings.Join(names, "; "))
		}
		if why != cr.why {
			if why != "" {
				a.logf("%s: %s", cr.hello.Name, why)
			} else if cr.why != "" {
				a.logf("%s: \"%s\" is open in Tally here: pulling from this PC", cr.hello.Name, cr.hello.TallyCompany)
			}
			cr.why = why
		}
		timed := a.timedPullDue(cr)
		if mine != nil && (ans.Pull || timed) {
			if err := a.Pull(ctx, cr, *mine, ans.LastAlterID, ans.FullDone); errors.Is(err, errMore) {
				more = true
				a.logf("%s: first pull up to %s; the other client(s) next, then it goes on", cr.hello.Name, cr.state.FullNext)
			} else if err != nil {
				a.logf("%s pull: %v", cr.hello.Name, err)
			} else if timed {
				cr.state.LastTimed = a.Now().Format("2006-01-02 15:04")
				cr.save()
			}
		}
		if files {
			a.ScanFolder(ctx, cr)
		}
		if cr.changed {
			var r struct {
				Checks  string `json:"checks"`
				Pending bool   `json:"pending"` // checked less than an hour ago: ask again at a later round
			}
			if err := cr.site.Post(ctx, "changed", map[string]any{"pc": pcName(), "asked": asked}, &r); err == nil && !r.Pending {
				cr.changed = false
				a.logf("%s: checks on the desk: %s", cr.hello.Name, r.Checks)
			}
		}
	}
	// last, when nothing is half done: a newer version published in Control Centre
	if !more {
		a.maybeUpdate(ctx, offerSite, offer)
	}
	return more
}

// The documents folder of a client as this PC reaches it: the settings file's own folder if set, else the
// shared-drive folder from the desk. On the PC that holds the shared folder, its local path is used, because a
// Windows service cannot always open the network path of its own PC's share.
func (a *Agent) folderOf(cr *clientRun) string {
	if cr.conf.DropFolder != "" {
		return cr.conf.DropFolder
	}
	if cr.hello == nil || cr.hello.DropFolder == "" {
		return ""
	}
	var shares map[string]string
	if a.Shares != nil {
		shares = a.Shares()
	}
	return resolveShare(cr.hello.DropFolder, pcName(), shares)
}

// resolveShare turns \\THISPC\Share\rest into the share's local folder + rest; any other path stays as it is.
func resolveShare(p, host string, shares map[string]string) string {
	if !strings.HasPrefix(p, `\\`) && !strings.HasPrefix(p, "//") {
		return p
	}
	parts := strings.FieldsFunc(p, func(r rune) bool { return r == '\\' || r == '/' })
	if len(parts) < 2 {
		return p
	}
	h := strings.ToLower(parts[0])
	if h != strings.ToLower(host) && h != "localhost" && h != "127.0.0.1" {
		return p
	}
	for name, local := range shares {
		if strings.EqualFold(name, parts[1]) && local != "" {
			return filepath.Join(append([]string{local}, parts[2:]...)...)
		}
	}
	return p
}

// One of the set pull times (13:30, 18:30) has passed today and no set-time pull was made since.
func (a *Agent) timedPullDue(cr *clientRun) bool {
	now := a.Now()
	for _, t := range cr.hello.PullTimes {
		at, err := time.ParseInLocation("2006-01-02 15:04", now.Format("2006-01-02")+" "+t, now.Location())
		if err != nil || now.Before(at) {
			continue
		}
		if cr.state.LastTimed < at.Format("2006-01-02 15:04") {
			return true
		}
	}
	return false
}

func monthRanges(from, to time.Time) [][2]time.Time {
	var out [][2]time.Time
	m := time.Date(from.Year(), from.Month(), 1, 0, 0, 0, 0, time.Local)
	for !m.After(to) {
		end := m.AddDate(0, 1, -1)
		s := m
		if s.Before(from) {
			s = from
		}
		if end.After(to) {
			end = to
		}
		out = append(out, [2]time.Time{s, end})
		m = m.AddDate(0, 1, 0)
	}
	return out
}

func fyStart(t time.Time) time.Time {
	y := t.Year()
	if t.Month() < time.April {
		y--
	}
	return time.Date(y, time.April, 1, 0, 0, 0, 0, time.Local)
}

// Pull reads the company and sends it. The first pull sends every month from the books' start (at most two
// financial years back); later pulls send only vouchers changed since the last AlterID.
func (a *Agent) Pull(ctx context.Context, cr *clientRun, c CompanyInfo, lastAlter int64, fullDone bool) error {
	var lock struct {
		Granted bool   `json:"granted"`
		Holder  string `json:"holder"`
	}
	if err := cr.site.Post(ctx, "lock", map[string]any{"pc": pcName()}, &lock); err != nil {
		return err
	}
	if !lock.Granted {
		a.logf("%s: %s is pulling; this PC waits", cr.hello.Name, lock.Holder)
		return nil
	}
	defer func() {
		_ = cr.site.Post(context.Background(), "lock", map[string]any{"pc": pcName(), "release": true}, nil)
	}()
	start := a.Now()
	m, err := a.Tally.Masters(ctx, c)
	if err != nil {
		return err
	}
	if err := cr.site.Send(ctx, cr.queue, "masters", map[string]any{"pc": pcName(), "masters": m, "altMstId": c.AltMstID}, nil); err != nil {
		return err
	}
	now := a.Now()
	first := fyStart(now).AddDate(-1, 0, 0) // this and the last financial year
	if bf, err := time.ParseInLocation("2006-01-02", c.BooksFrom, time.Local); err == nil && bf.After(first) {
		first = bf
	}
	sent := 0
	if !fullDone || lastAlter == 0 {
		// a week at a time (a busy company's month can be too much for Tally in one go); smaller when Tally is slow.
		// In turns with the other clients: after PullTurn it stops (errMore) and goes on from FullNext next time.
		ranges := dayRanges(first, now, ExportDays)
		f0 := first.Format("2006-01-02")
		if cr.state.FullFirst != f0 || cr.state.FullNext > now.Format("2006-01-02") {
			cr.state.FullFirst, cr.state.FullNext = f0, ""
		}
		turn, did := time.Now(), 0
		for i, r := range ranges {
			if cr.state.FullNext != "" && r[0].Format("2006-01-02") < cr.state.FullNext {
				continue // sent in an earlier turn
			}
			if did > 0 && i < len(ranges)-1 && a.PullTurn > 0 && time.Since(turn) > a.PullTurn { // at least a week per turn
				cr.state.FullNext = r[0].Format("2006-01-02")
				cr.save()
				if sent > 0 {
					cr.changed = true
				}
				return errMore
			}
			if err := a.renewLock(ctx, cr); err != nil {
				return err
			}
			t0 := time.Now()
			vs, err := a.Tally.vouchersInParts(ctx, c.Name, m.vtypes, r[0], r[1], func(s string) { a.logf("%s: %s", cr.hello.Name, s) })
			took := time.Since(t0)
			if err != nil {
				return err
			}
			if err := a.sendVouchers(ctx, cr, c, vs, true, i == len(ranges)-1); err != nil {
				return err
			}
			sent += len(vs)
			did++
			if i < len(ranges)-1 {
				cr.state.FullNext = ranges[i+1][0].Format("2006-01-02")
			} else {
				cr.state.FullNext = ""
			}
			cr.save()
			if err := a.breathe(ctx, took); err != nil {
				return err
			}
		}
	} else {
		vs, _, err := a.Tally.Vouchers(ctx, c.Name, m.vtypes, first, now, lastAlter)
		if err != nil {
			return err
		}
		if err := a.sendVouchers(ctx, cr, c, vs, false, false); err != nil {
			return err
		}
		sent = len(vs)
	}
	// once a day: the GUIDs of this financial year's months, so vouchers deleted in Tally go on the website too
	today := now.Format("2006-01-02")
	if fullDone && cr.state.LastSweep != today {
		for _, r := range monthRanges(fyStart(now), now) {
			ids, err := a.Tally.GUIDs(ctx, c.Name, r[0], r[1])
			if err != nil {
				return err
			}
			if err := cr.site.Send(ctx, cr.queue, "sweep", map[string]any{"pc": pcName(), "month": r[0].Format("2006-01"), "guids": ids}, nil); err != nil {
				return err
			}
			time.Sleep(a.Pause)
		}
		cr.state.LastSweep = today
		cr.save()
	}
	if sent > 0 {
		cr.changed = true
	}
	a.logf("%s: pulled %d voucher(s) in %s", cr.hello.Name, sent, a.Now().Sub(start).Round(time.Second))
	return nil
}

func (a *Agent) renewLock(ctx context.Context, cr *clientRun) error {
	var lock struct {
		Granted bool `json:"granted"`
	}
	if err := cr.site.Post(ctx, "lock", map[string]any{"pc": pcName()}, &lock); err != nil {
		return err
	}
	if !lock.Granted {
		return fmt.Errorf("lost the pull lock to another PC")
	}
	return nil
}

// Wait between requests; when Tally answered slowly someone is busy in it, so wait longer (plan B-4).
func (a *Agent) breathe(ctx context.Context, took time.Duration) error {
	wait := a.Pause
	if took > a.Tally.Slow {
		wait = 30 * time.Second
		a.logf("Tally answered slowly (%s): waiting %s", took.Round(time.Second), wait)
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(wait):
		return nil
	}
}

// Vouchers go in parts of at most 1,500 so each request stays small.
func (a *Agent) sendVouchers(ctx context.Context, cr *clientRun, c CompanyInfo, vs []Voucher, full, last bool) error {
	const part = 1500
	if vs == nil {
		vs = []Voucher{} // "vouchers": [] rather than null
	}
	for i := 0; i < len(vs) || (i == 0 && last); i += part {
		j := i + part
		if j > len(vs) {
			j = len(vs)
		}
		done := last && j == len(vs)
		body := map[string]any{"pc": pcName(), "company": c.Name, "full": full, "vouchers": vs[i:j], "altVchId": c.AltVchID, "done": done}
		if err := cr.site.Send(ctx, cr.queue, "vouchers", body, nil); err != nil {
			return err
		}
		if len(vs) == 0 {
			break
		}
	}
	return nil
}

// ---------------------------------------------------------------- the drop folder (plan B-7)

func (a *Agent) makeFolders(cr *clientRun) {
	root := a.folderOf(cr)
	if root == "" {
		cr.folder = nil
		return
	}
	_ = os.MkdirAll(root, 0o755) // a new client's folder: made once (the shared drive itself must exist)
	if fi, err := os.Stat(root); err != nil || !fi.IsDir() {
		msg := "cannot open the folder"
		if err != nil {
			msg = err.Error()
		}
		cr.folder = map[string]any{"path": root, "ok": false, "error": msg}
		return
	}
	cr.folder = map[string]any{"path": root, "ok": true}
	for _, f := range cr.hello.Folders {
		_ = os.MkdirAll(filepath.Join(root, f), 0o755)
	}
	for _, b := range cr.hello.BankFolders {
		_ = os.MkdirAll(filepath.Join(root, "Bank Statements", b), 0o755)
	}
}

func fileSHA(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// ScanFolder uploads files that are new or changed. Files still being written (changed in the last minute) wait.
func (a *Agent) ScanFolder(ctx context.Context, cr *clientRun) {
	a.makeFolders(cr) // also notes whether this PC can open the folder (shown on the desk)
	root := a.folderOf(cr)
	if root == "" || cr.folder == nil || cr.folder["ok"] != true {
		return
	}
	// every PC that sees the shared folder could read it: one at a time
	var lock struct {
		Granted bool `json:"granted"`
	}
	if err := cr.site.Post(ctx, "lock", map[string]any{"pc": pcName(), "what": "files"}, &lock); err != nil || !lock.Granted {
		return
	}
	defer func() {
		_ = cr.site.Post(context.Background(), "lock", map[string]any{"pc": pcName(), "what": "files", "release": true}, nil)
	}()
	n := 0
	_ = filepath.Walk(root, func(p string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() || ctx.Err() != nil {
			return nil
		}
		base := strings.ToLower(info.Name())
		if strings.HasPrefix(base, "~$") || strings.HasPrefix(base, ".") || strings.HasSuffix(base, ".tmp") || info.Size() == 0 || info.Size() > 50<<20 {
			return nil
		}
		if a.Now().Sub(info.ModTime()) < time.Minute {
			return nil
		}
		prev, ok := cr.state.Files[p]
		if ok && prev.Done && prev.Size == info.Size() && prev.Mod == info.ModTime().Unix() {
			return nil
		}
		sha, err := fileSHA(p)
		if err != nil {
			return nil
		}
		rel, _ := filepath.Rel(root, filepath.Dir(p))
		uploaded, err := cr.site.Upload(ctx, p, filepath.ToSlash(rel), info.Size(), sha, info.ModTime())
		if err != nil {
			a.logf("%s: upload %s: %v", cr.hello.Name, info.Name(), err)
			return nil
		}
		cr.state.Files[p] = seenFile{Size: info.Size(), Mod: info.ModTime().Unix(), SHA: sha, Done: true}
		if uploaded {
			n++
		}
		return nil
	})
	cr.save()
	if n > 0 {
		cr.changed = true
		a.logf("%s: %d file(s) uploaded from the documents folder", cr.hello.Name, n)
	}
}
