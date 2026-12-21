package main

import (
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

// Si cambia con la variabile d'ambiente ORCHESTRATORE_URL.
const defaultOrchestratoreURL = "http://127.0.0.1:8765"

// newOrchestratoreProxy inoltra /api/ all'orchestratore, che gira solo su questo PC.
func newOrchestratoreProxy(target string) (http.Handler, error) {
	u, err := url.Parse(target)
	if err != nil {
		return nil, err
	}
	if u.Scheme != "http" || u.Hostname() != "127.0.0.1" {
		return nil, fmt.Errorf("%q: è ammesso solo http://127.0.0.1", target)
	}
	rp := &httputil.ReverseProxy{Rewrite: func(r *httputil.ProxyRequest) { r.SetURL(u) }}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if fromDashboard(w, r) {
			rp.ServeHTTP(w, r)
		}
	}), nil
}

func fromDashboard(w http.ResponseWriter, r *http.Request) bool {
	// Un sito esterno può far puntare il proprio nome a 127.0.0.1: per lui Origin e Host coincidono.
	if host, _, _ := net.SplitHostPort(r.Host); host != "127.0.0.1" && host != "localhost" {
		http.Error(w, "host non consentito", http.StatusForbidden)
		return false
	}
	return sameOrigin(w, r)
}

// orchestratoreProc accende l'orchestratore dal pulsante della pagina. Il comando è fisso:
// dalla pagina non arriva nessun parametro.
type orchestratoreProc struct {
	dir, addr string
	args      []string

	mu     sync.Mutex
	cmd    *exec.Cmd
	exited chan struct{} // chiuso quando cmd finisce
}

// newOrchestratoreProc cerca l'orchestratore in Desktop\Progetti\ACN\orchestratore nella cartella
// dell'utente, ovunque sia l'exe. Si cambia con la variabile d'ambiente ORCHESTRATORE_DIR.
func newOrchestratoreProc(target string) *orchestratoreProc {
	dir := os.Getenv("ORCHESTRATORE_DIR")
	if home, err := os.UserHomeDir(); dir == "" && err == nil {
		dir = filepath.Join(home, "Desktop", "Progetti", "ACN", "orchestratore")
	}
	p := &orchestratoreProc{dir: dir, args: []string{filepath.Join(dir, ".venv", "Scripts", "python.exe"), "-m", "orchestratore", "serve"}}
	if u, err := url.Parse(target); err == nil {
		p.addr = u.Host
	}
	return p
}

func (p *orchestratoreProc) handle(w http.ResponseWriter, r *http.Request) {
	if !fromDashboard(w, r) {
		return
	}
	if err := p.start(); err != nil {
		log.Printf("orchestratore: %v", err)
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (p *orchestratoreProc) handleStop(w http.ResponseWriter, r *http.Request) {
	if !fromDashboard(w, r) {
		return
	}
	if !p.running() && p.answers() {
		http.Error(w, "è stato acceso fuori da Sensei: chiudilo da dove l'hai avviato", http.StatusConflict)
		return
	}
	p.stop()
	w.WriteHeader(http.StatusNoContent)
}

// start torna quando l'orchestratore risponde. Se è già acceso non fa nulla.
func (p *orchestratoreProc) start() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.answers() {
		return nil
	}
	p.kill() // acceso da qui ma non risponde più
	if _, err := os.Stat(p.args[0]); err != nil {
		return fmt.Errorf("orchestratore non trovato in %s", p.dir)
	}
	out := &tail{}
	cmd := exec.Command(p.args[0], p.args[1:]...)
	cmd.Dir, cmd.Stdout, cmd.Stderr = p.dir, out, out
	// Le richieste a Qwen passano dal proxy: così il Monitor le misura.
	cmd.Env = append(os.Environ(), "PYTHONIOENCODING=utf-8", "ORCHESTRATORE_OLLAMA_URL=http://"+ProxyAddr)
	const createNoWindow = 0x08000000 // vale anche per i processi che l'orchestratore avvia
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: createNoWindow}
	cmd.WaitDelay = 2 * time.Second
	if err := cmd.Start(); err != nil {
		return err
	}
	exited := make(chan struct{})
	go func() { cmd.Wait(); close(exited) }()
	p.cmd, p.exited = cmd, exited
	for deadline := time.Now().Add(40 * time.Second); time.Now().Before(deadline); {
		select {
		case <-exited:
			return fmt.Errorf("l'orchestratore si è chiuso subito: %s", strings.TrimSpace(string(out.b)))
		case <-time.After(200 * time.Millisecond):
		}
		if p.answers() {
			return nil
		}
	}
	p.kill()
	return errors.New("l'orchestratore non risponde dopo 40 secondi: l'ho richiuso")
}

func (p *orchestratoreProc) answers() bool {
	c, err := net.DialTimeout("tcp", p.addr, 500*time.Millisecond)
	if err != nil {
		return false
	}
	c.Close()
	return true
}

func (p *orchestratoreProc) running() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.cmd == nil {
		return false
	}
	select {
	case <-p.exited:
		return false
	default:
		return true
	}
}

// stop chiude l'orchestratore solo se è stato acceso da qui.
func (p *orchestratoreProc) stop() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.kill()
}

func (p *orchestratoreProc) kill() {
	if p.cmd == nil {
		return
	}
	p.cmd.Process.Kill() // il python del venv chiude con sé quello vero
	<-p.exited
	p.cmd = nil
}

// tail tiene la fine dell'output, che spiega perché l'avvio non è riuscito. Resta solo in memoria.
type tail struct{ b []byte }

func (t *tail) Write(p []byte) (int, error) {
	t.b = append(t.b, p...)
	if n := len(t.b) - 600; n > 0 {
		t.b = append([]byte(nil), t.b[n:]...)
	}
	return len(p), nil
}
