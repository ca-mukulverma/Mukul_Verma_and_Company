package main

// Updates through Control Centre (Updates tab, app "Audit Agent"): the agent asks /api/desk/version with its key every
// few hours; when a newer version is published for its client it downloads it, checks the SHA-256, puts it in place
// of the running program and stops, and Windows starts the service again (recovery set at install).

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

func newer(a, b string) bool { // a > b, both like 1.2.3
	pa, pb := strings.Split(a, "."), strings.Split(b, ".")
	for i := 0; i < 3; i++ {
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

func checkUpdates(ctx context.Context, a *Agent) {
	if len(a.clients) == 0 {
		return
	}
	cr := a.clients[0]
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(3 * time.Hour):
		}
		if err := updateOnce(ctx, a, cr.site); err != nil {
			a.logf("update: %v", err)
		}
	}
}

func updateOnce(ctx context.Context, a *Agent, s *Site) error {
	req, _ := http.NewRequestWithContext(ctx, "GET", strings.TrimRight(s.Base, "/")+"/api/desk/version", nil)
	req.Header.Set("Authorization", "Bearer "+s.Key)
	res, err := a.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	var v struct {
		Version string `json:"version"`
		URL     string `json:"url"`
		SHA256  string `json:"sha256"`
	}
	if err := json.NewDecoder(res.Body).Decode(&v); err != nil || v.Version == "" || !newer(v.Version, version) {
		return nil
	}
	url := v.URL
	if url == "" {
		url = strings.TrimRight(s.Base, "/") + "/api/desk/download?v=" + v.Version
	} else if strings.HasPrefix(url, "/") {
		url = strings.TrimRight(s.Base, "/") + url
	}
	dl, _ := http.NewRequestWithContext(ctx, "GET", url, nil)
	dl.Header.Set("Authorization", "Bearer "+s.Key)
	r2, err := a.HTTP.Do(dl)
	if err != nil {
		return err
	}
	defer r2.Body.Close()
	if r2.StatusCode >= 300 {
		return fmt.Errorf("download refused (%d)", r2.StatusCode)
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	tmp := exe + ".new"
	f, err := os.Create(tmp)
	if err != nil {
		return err
	}
	h := sha256.New()
	if _, err := io.Copy(io.MultiWriter(f, h), io.LimitReader(r2.Body, 100<<20)); err != nil {
		f.Close()
		return err
	}
	f.Close()
	if v.SHA256 != "" && !strings.EqualFold(hex.EncodeToString(h.Sum(nil)), v.SHA256) {
		_ = os.Remove(tmp)
		return fmt.Errorf("downloaded %s does not match its SHA-256: not installed", v.Version)
	}
	_ = os.Remove(exe + ".old")
	if err := os.Rename(exe, exe+".old"); err != nil { // Windows lets a running program be renamed
		return err
	}
	if err := os.Rename(tmp, exe); err != nil {
		_ = os.Rename(exe+".old", exe)
		return err
	}
	a.logf("updated to %s: restarting", v.Version)
	os.Exit(3) // the service manager starts the new program
	return nil
}
