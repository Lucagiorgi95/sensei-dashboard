package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestServer(t *testing.T) {
	var unloadBody atomic.Value
	fake := http.NewServeMux()
	fake.HandleFunc("/api/version", func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"version":"0.40.23"}`)
	})
	fake.HandleFunc("/api/ps", func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"models":[{"name":"m","size":100,"size_vram":90,"context_length":4096}]}`)
	})
	fake.HandleFunc("/api/generate", func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		unloadBody.Store(string(b))
	})
	up := httptest.NewServer(fake)
	defer up.Close()

	var samples atomic.Int32
	s := &server{mon: NewMonitor(), ollama: newOllamaClient(up.URL), sample: func() HWSample {
		samples.Add(1)
		return HWSample{CPUPct: 12}
	}}
	mux := http.NewServeMux()
	s.routes(mux)
	ts := httptest.NewServer(mux)
	defer ts.Close()
	s.run()

	post := func(origin string) int {
		req, _ := http.NewRequest("POST", ts.URL+"/unload", nil)
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp.StatusCode
	}

	// Senza dashboard collegate non deve succedere nulla.
	time.Sleep(1500 * time.Millisecond)
	if samples.Load() != 0 || s.mon.Model().Loaded {
		t.Fatal("campionamento attivo senza client")
	}
	if code := post(""); code != http.StatusConflict {
		t.Fatalf("unload senza modello: %d", code)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", ts.URL+"/events", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var snap Snapshot
	deadline := time.Now().Add(4 * time.Second)
	for sc := bufio.NewScanner(resp.Body); sc.Scan() && time.Now().Before(deadline); {
		if data, ok := strings.CutPrefix(sc.Text(), "data: "); ok {
			if err := json.Unmarshal([]byte(data), &snap); err != nil {
				t.Fatal(err)
			}
			if snap.Model.Loaded && snap.HW.CPUPct == 12 {
				break
			}
		}
	}
	if snap.Model.Name != "m" || snap.Model.VRAMBytes != 90 || snap.Model.OllamaVersion != "0.40.23" ||
		snap.State != StateIdle || len(snap.History.CPU) == 0 {
		t.Fatalf("snapshot %+v", snap)
	}

	if code := post("http://esempio.test"); code != http.StatusForbidden {
		t.Fatalf("unload da altra origine: %d", code)
	}
	if code := post(ts.URL); code != http.StatusNoContent {
		t.Fatalf("unload: %d", code)
	}
	if got := unloadBody.Load(); got != `{"keep_alive":0,"model":"m"}` {
		t.Fatalf("body unload: %v", got)
	}

	cancel()
	for i := 0; s.clients.Load() != 0; i++ {
		if i > 40 {
			t.Fatal("client non scollegato")
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func TestServer_Quit(t *testing.T) {
	s := &server{mon: NewMonitor(), ollama: newOllamaClient("http://127.0.0.1:1"), quit: make(chan struct{})}
	mux := http.NewServeMux()
	s.routes(mux)
	ts := httptest.NewServer(mux)
	defer ts.Close()

	events, err := http.Get(ts.URL + "/events")
	if err != nil {
		t.Fatal(err)
	}
	defer events.Body.Close()

	quit := func(method, origin string) int {
		req, _ := http.NewRequest(method, ts.URL+"/quit", nil)
		req.Header.Set("Origin", origin)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp.StatusCode
	}
	if code := quit("POST", "http://esempio.test"); code != http.StatusForbidden {
		t.Fatalf("quit da altra origine: %d", code)
	}
	if code := quit("GET", ts.URL); code == http.StatusNoContent {
		t.Fatal("quit accettato con GET")
	}
	select {
	case <-s.quit:
		t.Fatal("spento da una richiesta rifiutata")
	default:
	}

	// Il secondo clic non deve chiudere due volte il canale.
	for range 2 {
		if code := quit("POST", ts.URL); code != http.StatusNoContent {
			t.Fatalf("quit: %d", code)
		}
	}
	<-s.quit
	// /events deve finire da solo, altrimenti lo spegnimento resterebbe in attesa.
	done := make(chan struct{})
	go func() { io.Copy(io.Discard, events.Body); close(done) }()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("/events ancora aperto")
	}
}

func TestServer_UpdateCheck(t *testing.T) {
	rel := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, `{"tag_name":"v%s","assets":[]}`, version)
	}))
	defer rel.Close()
	check := func(s *server, origin string) (int, string) {
		mux := http.NewServeMux()
		s.routes(mux)
		ts := httptest.NewServer(mux)
		defer ts.Close()
		req, _ := http.NewRequest("POST", ts.URL+"/update/check", nil)
		if origin == "stessa" {
			origin = ts.URL
		}
		req.Header.Set("Origin", origin)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(b)
	}
	s := &server{mon: NewMonitor(), upd: newUpdater(rel.URL, "non-usato.exe")}
	if code, _ := check(s, "http://esempio.test"); code != http.StatusForbidden {
		t.Fatalf("controllo da altra origine: %d", code)
	}
	code, body := check(s, "stessa")
	if code != http.StatusOK || !strings.Contains(body, `"checked"`) || strings.Contains(body, `"ready"`) {
		t.Fatalf("controllo: %d %s", code, body)
	}
	if code, _ := check(&server{mon: NewMonitor()}, "stessa"); code != http.StatusConflict {
		t.Fatalf("controllo con aggiornamenti disattivati: %d", code)
	}
}
