package main

import (
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestOrchestratoreProxy(t *testing.T) {
	release := make(chan struct{})
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/stream" { // solo intestazioni: devono arrivare anche senza eventi
			w.Header().Set("Content-Type", "text/event-stream")
			w.(http.Flusher).Flush()
			<-release
			return
		}
		body, _ := io.ReadAll(r.Body)
		io.WriteString(w, r.URL.RequestURI()+" "+string(body))
	}))
	defer up.Close()
	defer close(release)

	h, err := newOrchestratoreProxy(up.URL)
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(h)
	defer ts.Close()
	client := &http.Client{Timeout: 3 * time.Second}

	for _, c := range []struct {
		name, host, origin string
		status             int
	}{
		{"stessa pagina", "", ts.URL, 200},
		{"altro sito", "", "http://evil.example", 403},
		{"nome che punta a 127.0.0.1", "evil.example:8090", "http://evil.example:8090", 403},
	} {
		req, _ := http.NewRequest("POST", ts.URL+"/api/approvals/a1?x=1", nil)
		req.Host = c.host
		req.Header.Set("Origin", c.origin)
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != c.status {
			t.Errorf("%s: stato %d, atteso %d", c.name, resp.StatusCode, c.status)
		}
		if c.status == 200 && string(body) != "/api/approvals/a1?x=1 " {
			t.Errorf("%s: inoltrato %q", c.name, body)
		}
	}

	resp, err := client.Get(ts.URL + "/api/stream")
	if err != nil {
		t.Fatalf("lo stream non si apre finché non arriva un evento: %v", err)
	}
	resp.Body.Close()
}

func TestOrchestratoreDown(t *testing.T) {
	up := httptest.NewServer(http.NotFoundHandler())
	h, err := newOrchestratoreProxy(up.URL)
	if err != nil {
		t.Fatal(err)
	}
	up.Close()
	r := httptest.NewRequest("GET", "http://127.0.0.1:8090/api/health", nil)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != http.StatusBadGateway {
		t.Errorf("stato %d, atteso 502", w.Code)
	}
}

func TestOrchestratoreOnlyLocal(t *testing.T) {
	for _, bad := range []string{"http://example.com:8765", "https://127.0.0.1:8765", "http://0.0.0.0:8765", "127.0.0.1:8765", ""} {
		if _, err := newOrchestratoreProxy(bad); err == nil {
			t.Errorf("%q accettato", bad)
		}
	}
	if _, err := newOrchestratoreProxy(defaultOrchestratoreURL); err != nil {
		t.Error(err)
	}
}

// TestFintoOrchestratore non è una prova: è il processo che TestAccendi avvia.
func TestFintoOrchestratore(t *testing.T) {
	switch os.Getenv("FINTO_ORCHESTRATORE") {
	case "":
		t.Skip("solo per TestAccendi")
	case "errore":
		fmt.Println("config.toml non valido")
		os.Exit(1)
	}
	http.ListenAndServe(os.Getenv("FINTO_ORCHESTRATORE"), http.NotFoundHandler())
}

func TestAccendi(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := l.Addr().String()
	l.Close()
	p := newOrchestratoreProc("http://" + addr)
	post := func(host, origin string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "http://"+host+"/orchestratore/avvia", nil)
		r.Header.Set("Origin", origin)
		w := httptest.NewRecorder()
		p.handle(w, r)
		return w
	}
	const page = "http://127.0.0.1:8090"

	p.args[0] = filepath.Join(t.TempDir(), "manca.exe")
	if w := post("127.0.0.1:8090", page); w.Code != 500 || !strings.Contains(w.Body.String(), "non trovato") {
		t.Errorf("cartella mancante: %d %s", w.Code, w.Body)
	}

	p.args, p.dir = []string{os.Args[0], "-test.run=TestFintoOrchestratore"}, t.TempDir()
	t.Setenv("FINTO_ORCHESTRATORE", "errore")
	if w := post("127.0.0.1:8090", page); w.Code != 500 || !strings.Contains(w.Body.String(), "config.toml non valido") {
		t.Errorf("avvio fallito: %d %s", w.Code, w.Body)
	}

	t.Setenv("FINTO_ORCHESTRATORE", addr)
	for _, c := range [][2]string{{"127.0.0.1:8090", "http://evil.example"}, {"evil.example:8090", "http://evil.example:8090"}} {
		if w := post(c[0], c[1]); w.Code != 403 || p.running() {
			t.Errorf("%v: stato %d, acceso %v", c, w.Code, p.running())
		}
	}
	if w := post("127.0.0.1:8090", page); w.Code != 204 || !p.running() {
		t.Fatalf("accensione: %d %s", w.Code, w.Body)
	}
	first := p.cmd
	if w := post("127.0.0.1:8090", page); w.Code != 204 || p.cmd != first {
		t.Errorf("secondo clic: %d, nuovo processo %v", w.Code, p.cmd != first)
	}
	stop := func(origin string) int {
		r := httptest.NewRequest("POST", "http://127.0.0.1:8090/orchestratore/spegni", nil)
		r.Header.Set("Origin", origin)
		w := httptest.NewRecorder()
		p.handleStop(w, r)
		return w.Code
	}
	if code := stop("http://evil.example"); code != 403 || !p.running() {
		t.Errorf("spegni da un altro sito: %d", code)
	}
	if code := stop(page); code != 204 || p.running() || p.answers() {
		t.Errorf("spegni: %d, ancora acceso %v", code, p.answers())
	}
	if code := stop(page); code != 204 {
		t.Errorf("spegni già spento: %d", code)
	}

	// Acceso fuori da Sensei: non è suo, non lo chiude.
	other := httptest.NewServer(http.NotFoundHandler())
	defer other.Close()
	p.addr = other.Listener.Addr().String()
	if code := stop(page); code != 409 {
		t.Errorf("spegni di uno acceso fuori: %d", code)
	}
}
