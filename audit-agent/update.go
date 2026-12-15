package main

// Updates (docs/AUDIT_DESK.md "Updates"): Admin publishes a new version in Control Centre → Updates (app "Audit
// Agent"). In every heartbeat (5 minutes) the website says whether this PC should install it: at once when the
// client is on "auto", or once MVC staff press Update now on the desk. The PC downloads it with its key, checks the
// SHA-256, puts it in place of the running program and stops; Windows starts the service again (recovery set at
// install), now on the new version. Each try is reported in the next heartbeats, so the desk shows which PC is on
// which version and why an update failed. Nothing has to be copied onto any PC.
//
// A slower check (every 12 hours, /api/desk/version) is kept for versions Admin marks mandatory, in case a version
// ever cannot send heartbeats.

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

func newer(a, b string) bool { // a > b, both like 1.2.3
	pa, pb := strings.Split(a, "."), strings.Split(b, ".")
	for i := 0; i < 4; i++ {
		var x, y int
		if i < len(pa) {
			x, _ = strconv.Atoi(pa[i])
		}
		if i < len(pb) {
			y, _ = strconv.Atoi(pb[i])
		}
		if x != y {
			return x > y
		}
	}
	return false
}

// UpdateOffer is what the website offers: the version, where to download it and its SHA-256.
type UpdateOffer struct {
	Version string `json:"version"`
	URL     string `json:"url"`
	SHA256  string `json:"sha256"`
}

// UpdateStatus is kept on the PC and sent in every heartbeat.
type UpdateStatus struct {
	To    string `json:"to"`
	At    string `json:"at"`
	Error string `json:"error,omitempty"`
}

func (a *Agent) updatePath() string { return filepath.Join(a.Dir, "update.json") }

func (a *Agent) loadUpdateStatus() *UpdateStatus {
	b, err := os.ReadFile(a.updatePath())
	if err != nil {
		return nil
	}
	var u UpdateStatus
	if json.Unmarshal(b, &u) != nil || u.To == "" {
		return nil
	}
	return &u
}

func (a *Agent) saveUpdateStatus(u UpdateStatus) {
	b, _ := json.Marshal(u)
	_ = os.WriteFile(a.updatePath(), b, 0o600)
}

// maybeUpdate installs an offered version, unless it failed in the last hour (then it waits and tries again).
func (a *Agent) maybeUpdate(ctx context.Context, s *Site, o *UpdateOffer) {
	if o == nil || o.Version == "" || !newer(o.Version, version) {
		return
	}
	if last := a.loadUpdateStatus(); last != nil && last.To == o.Version && last.Error != "" {
		if t, err := time.Parse(time.RFC3339, last.At); err == nil && a.Now().Sub(t) < time.Hour {
			return
		}
	}
	a.logf("update: installing %s (now %s)", o.Version, version)
	err := a.install(ctx, s, o)
	st := UpdateStatus{To: o.Version, At: a.Now().UTC().Format(time.RFC3339)}
	if err != nil {
		st.Error = err.Error()
		a.saveUpdateStatus(st)
		a.logf("update to %s failed: %v", o.Version, err)
		return
	}
	a.saveUpdateStatus(st)
	a.logf("updated to %s: restarting", o.Version)
	if a.Restart != nil {
		a.Restart()
	}
}

// install downloads the new program next to the running one and swaps them. The running program is renamed to
// .old (Windows allows that) and the new one takes its name; on any error the old one stays in place.
func (a *Agent) install(ctx context.Context, s *Site, o *UpdateOffer) error {
	url := o.URL
	if url == "" {
		url = "/api/desk/download?v=" + o.Version
	}
	if strings.HasPrefix(url, "/") {
		url = strings.TrimRight(s.Base, "/") + url
	}
	req, _ := http.NewRequestWithContext(ctx, "GET", url, nil)
	req.Header.Set("Authorization", "Bearer "+s.Key)
	req.Header.Set("User-Agent", "MVCAuditAgent/"+version)
	res, err := (&http.Client{Timeout: 10 * time.Minute}).Do(req)
	if err != nil {
		return fmt.Errorf("download: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 {
		return fmt.Errorf("download refused (%d)", res.StatusCode)
	}
	exe := a.Exe
	if exe == "" {
		if exe, err = os.Executable(); err != nil {
			return err
		}
	}
	tmp := exe + ".new"
	f, err := os.Create(tmp)
	if err != nil {
		return fmt.Errorf("cannot write next to the program: %w", err)
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h), io.LimitReader(res.Body, 100<<20))
	f.Close()
	if err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("download cut off: %w", err)
	}
	if n < a.MinSize {
		_ = os.Remove(tmp)
		return fmt.Errorf("download too small (%d bytes): not a program", n)
	}
	if o.SHA256 == "" || !strings.EqualFold(hex.EncodeToString(h.Sum(nil)), o.SHA256) {
		_ = os.Remove(tmp)
		return fmt.Errorf("the download does not match its SHA-256: not installed")
	}
	_ = os.Remove(exe + ".old")
	if err := os.Rename(exe, exe+".old"); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("cannot move the running program aside: %w", err)
	}
	if err := os.Rename(tmp, exe); err != nil {
		_ = os.Rename(exe+".old", exe)
		return fmt.Errorf("cannot put the new program in place: %w", err)
	}
	return nil
}

// checkMandatory is the slow fallback: only versions Admin published as mandatory.
func checkMandatory(ctx context.Context, a *Agent) {
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(12 * time.Hour):
		}
		if len(a.clients) == 0 {
			continue
		}
		s := a.clients[0].site
		req, _ := http.NewRequestWithContext(ctx, "GET", strings.TrimRight(s.Base, "/")+"/api/desk/version", nil)
		req.Header.Set("Authorization", "Bearer "+s.Key)
		res, err := a.HTTP.Do(req)
		if err != nil {
			continue
		}
		var v struct {
			UpdateOffer
			Mandatory bool `json:"mandatory"`
		}
		err = json.NewDecoder(res.Body).Decode(&v)
		res.Body.Close()
		if err == nil && v.Mandatory {
			a.mu.Lock()
			a.maybeUpdate(ctx, s, &v.UpdateOffer)
			a.mu.Unlock()
		}
	}
}
