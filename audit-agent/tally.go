package main

// Reading TallyPrime over its XML port (F1 > Settings > Connectivity > "Both", port 9000). Export requests only:
// the agent never creates, alters or deletes anything in Tally (plan B-5).

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"
)

type Tally struct {
	URL    string
	Client *http.Client
	Slow   time.Duration // a reply slower than this means Tally is busy: the pull backs off
}

func NewTally(url string) *Tally {
	return &Tally{URL: strings.TrimRight(url, "/"), Client: &http.Client{Timeout: 5 * time.Minute}, Slow: 20 * time.Second}
}

var ErrTallyBusy = errors.New("tally is busy")

// ---------------------------------------------------------------- a small XML tree (Tally's tags vary by release)

type Node struct {
	Name     string
	Attr     map[string]string
	Text     string
	Children []*Node
}

func (n *Node) Child(name string) *Node {
	for _, c := range n.Children {
		if c.Name == name {
			return c
		}
	}
	return nil
}

func (n *Node) Val(name string) string {
	if c := n.Child(name); c != nil {
		return strings.TrimSpace(c.Text)
	}
	return ""
}

// All descendants with this tag (depth first).
func (n *Node) All(name string) []*Node {
	var out []*Node
	var walk func(*Node)
	walk = func(x *Node) {
		for _, c := range x.Children {
			if c.Name == name {
				out = append(out, c)
			}
			walk(c)
		}
	}
	walk(n)
	return out
}

// NAME attribute, else NAME child (Tally sends either).
func (n *Node) NameOf() string {
	if v := strings.TrimSpace(n.Attr["NAME"]); v != "" {
		return v
	}
	return n.Val("NAME")
}

var badChars = regexp.MustCompile(`[\x00-\x08\x0B\x0C\x0E-\x1F]`)
var badRefs = regexp.MustCompile(`&#(?:[0-8]|1[1-2]|1[4-9]|2[0-9]|3[01]);|&#x(?:[0-8]|[bBcC]|1[0-9a-fA-F]);`)

func decodeTally(b []byte) string {
	if len(b) >= 2 && ((b[0] == 0xff && b[1] == 0xfe) || (b[0] == 0xfe && b[1] == 0xff) || (len(b) > 3 && b[1] == 0 && b[3] == 0)) {
		start := 0
		be := false
		if b[0] == 0xff && b[1] == 0xfe {
			start = 2
		} else if b[0] == 0xfe && b[1] == 0xff {
			start, be = 2, true
		}
		u := make([]uint16, 0, (len(b)-start)/2)
		for i := start; i+1 < len(b); i += 2 {
			if be {
				u = append(u, uint16(b[i])<<8|uint16(b[i+1]))
			} else {
				u = append(u, uint16(b[i+1])<<8|uint16(b[i]))
			}
		}
		return string(utf16.Decode(u))
	}
	return string(b)
}

func parseXML(s string) (*Node, error) {
	s = badRefs.ReplaceAllString(badChars.ReplaceAllString(s, ""), "")
	d := xml.NewDecoder(strings.NewReader(s))
	d.Strict = false
	d.CharsetReader = func(_ string, r io.Reader) (io.Reader, error) { return r, nil }
	root := &Node{Name: "#root"}
	stack := []*Node{root}
	for {
		tok, err := d.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("tally sent an unreadable answer: %w", err)
		}
		switch t := tok.(type) {
		case xml.StartElement:
			n := &Node{Name: strings.ToUpper(t.Name.Local), Attr: map[string]string{}}
			if t.Name.Space != "" { // UDF:XYZ -> UDF_XYZ
				n.Name = strings.ToUpper(t.Name.Space + "_" + t.Name.Local)
			}
			for _, a := range t.Attr {
				n.Attr[strings.ToUpper(a.Name.Local)] = a.Value
			}
			p := stack[len(stack)-1]
			p.Children = append(p.Children, n)
			stack = append(stack, n)
		case xml.EndElement:
			if len(stack) > 1 {
				stack = stack[:len(stack)-1]
			}
		case xml.CharData:
			stack[len(stack)-1].Text += string(t)
		}
	}
	return root, nil
}

func esc(s string) string {
	var b bytes.Buffer
	_ = xml.EscapeText(&b, []byte(s))
	return b.String()
}

// Post sends one request; a slow reply is reported so the pull can wait for Tally to be free.
func (t *Tally) Post(ctx context.Context, body string) (*Node, time.Duration, error) {
	req, err := http.NewRequestWithContext(ctx, "POST", t.URL, strings.NewReader(body))
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Content-Type", "text/xml;charset=utf-8")
	start := time.Now()
	res, err := t.Client.Do(req)
	if err != nil {
		return nil, 0, fmt.Errorf("tally not reachable at %s: %w", t.URL, err)
	}
	defer res.Body.Close()
	b, err := io.ReadAll(io.LimitReader(res.Body, 400<<20))
	took := time.Since(start)
	if err != nil {
		return nil, took, err
	}
	root, err := parseXML(decodeTally(b))
	if err != nil {
		return nil, took, err
	}
	var errs []string
	for _, e := range root.All("LINEERROR") {
		if s := strings.TrimSpace(e.Text); s != "" {
			errs = append(errs, s)
		}
	}
	if len(errs) > 0 {
		return nil, took, fmt.Errorf("tally says: %s", strings.Join(errs, "; "))
	}
	return root, took, nil
}

// Up is a quick check that Tally answers on its port (2 seconds; never slows the PC).
func (t *Tally) Up(ctx context.Context) bool {
	c, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(c, "GET", t.URL, nil)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return false
	}
	res.Body.Close()
	return true
}

func tdate(d time.Time) string { return d.Format("20060102") }

func collection(id, company, typ, fetch, filter, from, to, extra string) string {
	sv := "<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>"
	if company != "" {
		sv += "<SVCURRENTCOMPANY>" + esc(company) + "</SVCURRENTCOMPANY>"
	}
	if from != "" {
		sv += "<SVFROMDATE TYPE='Date'>" + from + "</SVFROMDATE><SVTODATE TYPE='Date'>" + to + "</SVTODATE>"
	}
	flt, sys := "", ""
	if filter != "" {
		flt = "<FILTER>" + id + "F</FILTER>"
		sys = "<SYSTEM TYPE='Formulae' NAME='" + id + "F'>" + esc(filter) + "</SYSTEM>"
	}
	return "<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>" + id +
		"</ID></HEADER><BODY><DESC><STATICVARIABLES>" + sv + "</STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION NAME='" + id +
		"' ISMODIFY='No'><TYPE>" + typ + "</TYPE>" + extra + "<FETCH>" + fetch + "</FETCH>" + flt + "</COLLECTION>" + sys +
		"</TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>"
}

func num(s string) float64 {
	s = strings.ReplaceAll(strings.TrimSpace(s), ",", "")
	if s == "" {
		return 0
	}
	// "1500.00 Dr" / "(-)1500.00" forms seen in some exports
	neg := strings.HasPrefix(s, "(-)") || strings.HasPrefix(s, "-")
	s = strings.TrimPrefix(strings.TrimPrefix(s, "(-)"), "-")
	f := strings.Fields(s)
	if len(f) == 0 {
		return 0
	}
	v, err := strconv.ParseFloat(f[0], 64)
	if err != nil {
		return 0
	}
	if neg {
		v = -v
	}
	return v
}

func round2(f float64) float64 {
	if f < 0 {
		return -float64(int64(-f*100+0.5)) / 100
	}
	return float64(int64(f*100+0.5)) / 100
}

func ymd(s string) string { // 20261105 -> 2026-11-05
	s = strings.TrimSpace(s)
	if len(s) == 8 {
		return s[:4] + "-" + s[4:6] + "-" + s[6:]
	}
	if t, err := time.Parse("2-Jan-2006", s); err == nil {
		return t.Format("2006-01-02")
	}
	if t, err := time.Parse("2-Jan-06", s); err == nil {
		return t.Format("2006-01-02")
	}
	return ""
}

// ---------------------------------------------------------------- what the agent reads

type CompanyInfo struct {
	Name      string `json:"name"`
	AltVchID  int64  `json:"altVchId"`
	AltMstID  int64  `json:"altMstId"`
	BooksFrom string `json:"booksFrom,omitempty"`
	GSTIN     string `json:"gstin,omitempty"`
	State     string `json:"state,omitempty"`
	DataPath  string `json:"dataPath,omitempty"`
}

// Companies loaded in Tally on this PC, with the AlterIDs that change when anything is entered or edited.
func (t *Tally) Companies(ctx context.Context) ([]CompanyInfo, error) {
	root, _, err := t.Post(ctx, collection("MVCAuditCmp", "", "Company", "Name, AltVchId, AltMstId, BooksFrom, StartingFrom, GSTRegistrationNumber, StateName, Destination", "", "", "", ""))
	if err != nil {
		return nil, err
	}
	var out []CompanyInfo
	for _, c := range root.All("COMPANY") {
		name := c.NameOf()
		if name == "" {
			continue // real TallyPrime also sends one blank COMPANY entry
		}
		bf := ymd(c.Val("BOOKSFROM"))
		if bf == "" {
			bf = ymd(c.Val("STARTINGFROM"))
		}
		out = append(out, CompanyInfo{Name: name, AltVchID: int64(num(c.Val("ALTVCHID"))), AltMstID: int64(num(c.Val("ALTMSTID"))), BooksFrom: bf,
			GSTIN: strings.ToUpper(c.Val("GSTREGISTRATIONNUMBER")), State: c.Val("STATENAME"), DataPath: c.Val("DESTINATION")})
	}
	return out, nil
}

// CompanyNamed asks Tally for one company by its exact name (as the current company of the request). Some Tally
// setups list only the active company in the Company collection though several are loaded; this finds the others.
func (t *Tally) CompanyNamed(ctx context.Context, name string) (*CompanyInfo, error) {
	root, _, err := t.Post(ctx, collection("MVCAuditCmp1", name, "Company", "Name, AltVchId, AltMstId, BooksFrom, StartingFrom, GSTRegistrationNumber, StateName, Destination", "$Name = ##SVCurrentCompany", "", "", ""))
	if err != nil {
		return nil, err
	}
	for _, c := range root.All("COMPANY") {
		n := c.NameOf()
		if !strings.EqualFold(strings.TrimSpace(n), strings.TrimSpace(name)) {
			continue
		}
		bf := ymd(c.Val("BOOKSFROM"))
		if bf == "" {
			bf = ymd(c.Val("STARTINGFROM"))
		}
		return &CompanyInfo{Name: n, AltVchID: int64(num(c.Val("ALTVCHID"))), AltMstID: int64(num(c.Val("ALTMSTID"))), BooksFrom: bf,
			GSTIN: strings.ToUpper(c.Val("GSTREGISTRATIONNUMBER")), State: c.Val("STATENAME"), DataPath: c.Val("DESTINATION")}, nil
	}
	return nil, nil
}

type Group struct {
	Name   string `json:"name"`
	Parent string `json:"parent"`
}
type Ledger struct {
	Name    string  `json:"name"`
	Parent  string  `json:"parent"`
	Opening float64 `json:"opening"`
	Closing float64 `json:"closing"`
	GSTIN   string  `json:"gstin,omitempty"`
	PAN     string  `json:"pan,omitempty"`
	State   string  `json:"state,omitempty"`
}
type Masters struct {
	Company struct {
		Name      string `json:"name"`
		GSTIN     string `json:"gstin,omitempty"`
		State     string `json:"state,omitempty"`
		BooksFrom string `json:"booksFrom,omitempty"`
		DataPath  string `json:"dataPath,omitempty"`
	} `json:"company"`
	Groups  []Group  `json:"groups"`
	Ledgers []Ledger `json:"ledgers"`
	vtypes  map[string]string
}

// Masters: groups, ledgers (with opening / closing, GSTIN, PAN) and voucher types (to know each type's base).
// Tally amounts are credit +, debit -; the website uses debit +, so every amount is turned round here.
func (t *Tally) Masters(ctx context.Context, c CompanyInfo) (*Masters, error) {
	m := &Masters{vtypes: map[string]string{}}
	m.Company.Name, m.Company.GSTIN, m.Company.State, m.Company.BooksFrom, m.Company.DataPath = c.Name, c.GSTIN, c.State, c.BooksFrom, c.DataPath
	g, _, err := t.Post(ctx, collection("MVCAuditGrp", c.Name, "Group", "Name, Parent", "", "", "", ""))
	if err != nil {
		return nil, err
	}
	for _, x := range g.All("GROUP") {
		if n := x.NameOf(); n != "" {
			m.Groups = append(m.Groups, Group{Name: n, Parent: x.Val("PARENT")})
		}
	}
	l, _, err := t.Post(ctx, collection("MVCAuditLed", c.Name, "Ledger", "Name, Parent, OpeningBalance, ClosingBalance, PartyGSTIN, IncomeTaxNumber, LedStateName, LedGSTRegDetails", "", "", "", ""))
	if err != nil {
		return nil, err
	}
	for _, x := range l.All("LEDGER") {
		n := x.NameOf()
		if n == "" {
			continue
		}
		gst := strings.ToUpper(x.Val("PARTYGSTIN"))
		if gst == "" {
			for _, d := range x.All("LEDGSTREGDETAILS.LIST") {
				if v := strings.ToUpper(d.Val("GSTIN")); v != "" {
					gst = v
				}
			}
		}
		m.Ledgers = append(m.Ledgers, Ledger{Name: n, Parent: x.Val("PARENT"), Opening: -num(x.Val("OPENINGBALANCE")), Closing: -num(x.Val("CLOSINGBALANCE")),
			GSTIN: gst, PAN: strings.ToUpper(x.Val("INCOMETAXNUMBER")), State: x.Val("LEDSTATENAME")})
	}
	vt, _, err := t.Post(ctx, collection("MVCAuditVT", c.Name, "VoucherType", "Name, Parent, ReservedName", "", "", "", ""))
	if err != nil {
		return nil, err
	}
	parent := map[string]string{}
	reserved := map[string]string{} // a built-in type's own name, also when the company renamed it ("Receipt BR" -> Receipt)
	for _, x := range vt.All("VOUCHERTYPE") {
		if n := x.NameOf(); n != "" {
			parent[n] = x.Val("PARENT")
			if r := strings.TrimSpace(x.Val("RESERVEDNAME")); r != "" {
				reserved[n] = r
			}
		}
	}
	for n := range parent { // a voucher type's base: follow Parent up to a built-in type (no parent / parent itself)
		b := n
		for i := 0; i < 10 && parent[b] != "" && parent[b] != b; i++ {
			b = parent[b]
		}
		if r := reserved[b]; r != "" {
			b = r
		}
		m.vtypes[n] = b
	}
	return m, nil
}

type Line struct {
	Ledger string  `json:"ledger"`
	Amount float64 `json:"amount"`
}
type Voucher struct {
	GUID      string `json:"guid"`
	AlterID   int64  `json:"alterId"`
	Date      string `json:"date"`
	Type      string `json:"type"`
	Base      string `json:"base"`
	Number    string `json:"number"`
	Party     string `json:"party,omitempty"`
	Narration string `json:"narration,omitempty"`
	Ref       string `json:"ref,omitempty"`
	RefDate   string `json:"refDate,omitempty"`
	Lines     []Line `json:"lines"`
	Cancelled bool   `json:"cancelled,omitempty"`
	Optional  bool   `json:"optional,omitempty"`
}

const vchFetch = "GUID, AlterID, Date, VoucherTypeName, VoucherNumber, PartyLedgerName, Narration, Reference, ReferenceDate, IsCancelled, IsOptional, AllLedgerEntries, LedgerEntries"

// Vouchers between two dates whose AlterID is above `after` (0 = all). Tally needs the date range, else it only
// looks at its current period.
func (t *Tally) Vouchers(ctx context.Context, company string, vtypes map[string]string, from, to time.Time, after int64) ([]Voucher, time.Duration, error) {
	filter := ""
	if after > 0 {
		filter = fmt.Sprintf("$AlterID > %d", after)
	}
	root, took, err := t.Post(ctx, collection("MVCAuditVch", company, "Voucher", vchFetch, filter, tdate(from), tdate(to), ""))
	if err != nil {
		return nil, took, err
	}
	var out []Voucher
	seen := map[string]bool{}
	for _, v := range root.All("VOUCHER") {
		if len(v.Children) == 0 {
			continue
		}
		guid := v.Val("GUID")
		d := ymd(v.Val("DATE"))
		if guid == "" || d == "" || seen[guid] {
			continue
		}
		seen[guid] = true
		typ := v.Val("VOUCHERTYPENAME")
		base := vtypes[typ]
		if base == "" {
			base = typ
		}
		x := Voucher{GUID: guid, AlterID: int64(num(v.Val("ALTERID"))), Date: d, Type: typ, Base: base, Number: v.Val("VOUCHERNUMBER"),
			Party: v.Val("PARTYLEDGERNAME"), Narration: v.Val("NARRATION"), Ref: v.Val("REFERENCE"), RefDate: ymd(v.Val("REFERENCEDATE")),
			Cancelled: strings.EqualFold(v.Val("ISCANCELLED"), "Yes"), Optional: strings.EqualFold(v.Val("ISOPTIONAL"), "Yes")}
		for _, tag := range []string{"ALLLEDGERENTRIES.LIST", "LEDGERENTRIES.LIST"} {
			for _, e := range v.Children {
				if e.Name != tag {
					continue
				}
				name := e.Val("LEDGERNAME")
				if name == "" {
					continue
				}
				x.Lines = append(x.Lines, Line{Ledger: name, Amount: round2(-num(e.Val("AMOUNT")))})
			}
			if len(x.Lines) > 0 {
				break
			}
		}
		if x.Lines == nil {
			x.Lines = []Line{}
		}
		out = append(out, x)
	}
	return out, took, nil
}

// GUIDs of all vouchers in a month (for vouchers deleted in Tally).
func (t *Tally) GUIDs(ctx context.Context, company string, from, to time.Time) ([]string, error) {
	root, _, err := t.Post(ctx, collection("MVCAuditIds", company, "Voucher", "GUID, Date", "", tdate(from), tdate(to), ""))
	if err != nil {
		return nil, err
	}
	out := []string{}
	for _, v := range root.All("VOUCHER") {
		d := ymd(v.Val("DATE"))
		if g := v.Val("GUID"); g != "" && d >= from.Format("2006-01-02") && d <= to.Format("2006-01-02") {
			out = append(out, g)
		}
	}
	return out, nil
}
