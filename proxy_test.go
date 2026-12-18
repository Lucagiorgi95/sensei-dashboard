package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// startProxy avvia un finto upstream e il proxy davanti; restituisce l'URL del proxy.
func startProxy(t *testing.T, upstream http.HandlerFunc, obs requestObserver) string {
	t.Helper()
	up := httptest.NewServer(upstream)
	t.Cleanup(up.Close)
	px := httptest.NewServer(newProxy(up.URL, obs))
	t.Cleanup(px.Close)
	return px.URL
}

func TestProxy_GetVersion(t *testing.T) {
	const want = `{"version":"0.40.23"}`
	url := startProxy(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/version" {
			t.Errorf("path = %q", r.URL.Path)
		}
		io.WriteString(w, want)
	}, nil)

	resp, err := http.Get(url + "/api/version")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if got, _ := io.ReadAll(resp.Body); resp.StatusCode != 200 || string(got) != want {
		t.Fatalf("status %d, body %q", resp.StatusCode, got)
	}
}

func TestProxy_PostBody(t *testing.T) {
	const want = `{"key":"value"}`
	url := startProxy(t, func(w http.ResponseWriter, r *http.Request) {
		io.Copy(w, r.Body)
	}, nil)

	resp, err := http.Post(url+"/api/echo", "application/json", strings.NewReader(want))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if got, _ := io.ReadAll(resp.Body); string(got) != want {
		t.Fatalf("body %q", got)
	}
}

func TestProxy_404(t *testing.T) {
	obs := newFakeObserver()
	url := startProxy(t, func(w http.ResponseWriter, r *http.Request) {
		http.NotFound(w, r)
	}, obs)

	// count_tokens non è una generazione: waitRecord fallirebbe con due record.
	for _, path := range []string{"/v1/messages/count_tokens", "/v1/messages"} {
		resp, err := http.Get(url + path)
		if err != nil {
			t.Fatal(err)
		}
		io.Copy(io.Discard, resp.Body)
		resp.Body.Close()
		if resp.StatusCode != 404 {
			t.Fatalf("%s: status %d", path, resp.StatusCode)
		}
	}
	if rec := waitRecord(t, obs); rec.Status != 404 || rec.Error == "" {
		t.Fatalf("record %+v", rec)
	}
}

// Il primo byte deve arrivare subito, mentre l'upstream sta ancora scrivendo.
func TestProxy_Streaming(t *testing.T) {
	url := startProxy(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/x-ndjson")
		io.WriteString(w, "a")
		w.(http.Flusher).Flush()
		time.Sleep(300 * time.Millisecond)
		io.WriteString(w, "b")
	}, nil)

	start := time.Now()
	resp, err := http.Get(url + "/api/stream")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	first := make([]byte, 1)
	if _, err := io.ReadFull(resp.Body, first); err != nil {
		t.Fatal(err)
	}
	if d := time.Since(start); d >= 200*time.Millisecond {
		t.Fatalf("primo byte dopo %v", d)
	}
	if rest, _ := io.ReadAll(resp.Body); string(first)+string(rest) != "ab" {
		t.Fatalf("body %q%q", first, rest)
	}
}

func TestProxy_UpstreamDown(t *testing.T) {
	up := httptest.NewServer(http.NotFoundHandler())
	up.Close() // porta chiusa
	obs := newFakeObserver()
	w := httptest.NewRecorder()
	newProxy(up.URL, obs).ServeHTTP(w, httptest.NewRequest("POST", "/v1/messages", nil))
	if w.Code != http.StatusBadGateway {
		t.Fatalf("status %d", w.Code)
	}
	if rec := waitRecord(t, obs); rec.Status != 502 || rec.Error == "" {
		t.Fatalf("record %+v", rec)
	}
}
