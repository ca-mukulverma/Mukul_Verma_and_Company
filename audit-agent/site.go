package main

// Talking to the MV Company website (/api/audit/agent/*), one key per client company. Every body is gzipped JSON.
// A request that cannot be sent (internet down, website busy) is kept in the queue folder and sent later in order
// (plan B-6).

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

type Site struct {
	Base    string
	Key     string
	Code    string // filled from hello
	Client  *http.Client
	Version string
}

type APIError struct {
	Status int
	Msg    string
}

func (e *APIError) Error() string { return fmt.Sprintf("website %d: %s", e.Status, e.Msg) }

// Permanent errors (bad key, wrong company) are not retried from the queue.
func permanent(err error) bool {
	if e, ok := err.(*APIError); ok {
		return e.Status == 400 || e.Status == 401 || e.Status == 403 || e.Status == 404 || e.Status == 409
	}
	return false
}

func gz(v any) ([]byte, error) {
	var b bytes.Buffer
	w := gzip.NewWriter(&b)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		return nil, err
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	return b.Bytes(), nil
}

func (s *Site) do(ctx context.Context, method, action string, body []byte, out any) error {
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(s.Base, "/")+"/api/audit/agent/"+action, rd)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+s.Key)
	req.Header.Set("User-Agent", "MVCAuditAgent/"+s.Version)
	if body != nil {
		req.Header.Set("Content-Type", "application/gzip")
	}
	res, err := s.Client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if res.StatusCode >= 300 {
		var e struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(b, &e)
		if e.Error == "" {
			e.Error = strings.TrimSpace(string(b))
		}
		return &APIError{Status: res.StatusCode, Msg: e.Error}
	}
	if out != nil {
		return json.Unmarshal(b, out)
	}
	return nil
}

func (s *Site) Post(ctx context.Context, action string, v any, out any) error {
	b, err := gz(v)
	if err != nil {
		return err
	}
	return s.do(ctx, "POST", action, b, out)
}

type Hello struct {
	Code             string   `json:"code"`
	Name             string   `json:"name"`
	TallyCompany     string   `json:"tallyCompany"`
	Folders          []string `json:"folders"`
	BankFolders      []string `json:"bankFolders"`
	PullTimes        []string `json:"pullTimes"`
	HeartbeatMinutes int      `json:"heartbeatMinutes"`
	LastAlterID      int64    `json:"lastAlterId"`
	FullDone         bool     `json:"fullDone"`
	BooksFrom        string   `json:"booksFrom"`
	DropFolder       string   `json:"dropFolder"` // the client's shared-drive documents folder, set on the desk
}

func (s *Site) Hello(ctx context.Context) (*Hello, error) {
	var h Hello
	if err := s.do(ctx, "GET", "hello", nil, &h); err != nil {
		return nil, err
	}
	s.Code = h.Code
	return &h, nil
}

// ---------------------------------------------------------------- the queue (uploads waiting for the internet)

type Queue struct{ Dir string }

type queued struct {
	Action string          `json:"action"`
	Body   json.RawMessage `json:"body"`
	At     string          `json:"at"`
}

func (q *Queue) Add(action string, v any) error {
	if err := os.MkdirAll(q.Dir, 0o700); err != nil {
		return err
	}
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	b, err := gz(queued{Action: action, Body: raw, At: time.Now().Format(time.RFC3339)})
	if err != nil {
		return err
	}
	name := filepath.Join(q.Dir, fmt.Sprintf("%d-%s.json.gz", time.Now().UnixNano(), action))
	tmp := name + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, name)
}

func (q *Queue) Len() int {
	m, _ := filepath.Glob(filepath.Join(q.Dir, "*.json.gz"))
	return len(m)
}

// Flush sends what is waiting, oldest first; stops at the first one that still cannot be sent.
func (q *Queue) Flush(ctx context.Context, s *Site, log func(string, ...any)) {
	files, _ := filepath.Glob(filepath.Join(q.Dir, "*.json.gz"))
	sort.Strings(files)
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		r, err := gzip.NewReader(bytes.NewReader(b))
		if err != nil {
			_ = os.Remove(f)
			continue
		}
		var x queued
		if err := json.NewDecoder(r).Decode(&x); err != nil {
			_ = os.Remove(f)
			continue
		}
		var body any = x.Body
		if err := s.Post(ctx, x.Action, body, nil); err != nil {
			if permanent(err) {
				log("queue: %s refused by the website (%v): dropped", x.Action, err)
				_ = os.Remove(f)
				continue
			}
			return
		}
		_ = os.Remove(f)
	}
}

// Send posts now, or keeps it in the queue when the website cannot be reached.
func (s *Site) Send(ctx context.Context, q *Queue, action string, v any, out any) error {
	err := s.Post(ctx, action, v, out)
	if err == nil || permanent(err) {
		return err
	}
	if qerr := q.Add(action, v); qerr != nil {
		return fmt.Errorf("%v (and could not keep it for later: %v)", err, qerr)
	}
	return nil
}

// Upload a file from the drop folder: ask for a link, PUT the bytes straight to storage, then say it is in.
func (s *Site) Upload(ctx context.Context, path, folder string, size int64, sha string, modified time.Time) (bool, error) {
	meta := map[string]any{"pc": pcName(), "name": filepath.Base(path), "folder": folder, "size": size, "sha256": sha, "modified": modified.UTC().Format(time.RFC3339)}
	var r struct {
		Skip        bool   `json:"skip"`
		URL         string `json:"url"`
		ContentType string `json:"contentType"`
	}
	if err := s.Post(ctx, "file", meta, &r); err != nil {
		return false, err
	}
	if r.Skip {
		return false, nil
	}
	f, err := os.Open(path)
	if err != nil {
		return false, err
	}
	defer f.Close()
	req, err := http.NewRequestWithContext(ctx, "PUT", r.URL, f)
	if err != nil {
		return false, err
	}
	req.ContentLength = size
	req.Header.Set("Content-Type", r.ContentType)
	res, err := s.Client.Do(req)
	if err != nil {
		return false, err
	}
	res.Body.Close()
	if res.StatusCode >= 300 {
		return false, fmt.Errorf("storage refused the upload (%d)", res.StatusCode)
	}
	return true, s.Post(ctx, "file-done", meta, nil)
}
