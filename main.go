//go:build windows

package main

import (
	"cmp"
	"context"
	"embed"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"runtime/debug"
	"strings"
	"time"
)

// version deve coincidere con il tag della release (il workflow lo controlla): serve
// all'aggiornamento automatico. È var solo per poterla cambiare nelle prove con -ldflags.
var version = "1.5.6"

//go:embed dashboard
var embedFS embed.FS

func main() {
	hwtest := flag.Bool("hwtest", false, "stampa 5 campioni hardware ed esce")
	showVersion := flag.Bool("version", false, "stampa la versione ed esce")
	noUpdate := flag.Bool("no-update", false, "non cercare aggiornamenti")
	updated := flag.Bool("updated", false, "uso interno: avvio dopo un aggiornamento")
	flag.Parse()
	if *showVersion {
		fmt.Println(version)
		return
	}
	debug.SetMemoryLimit(32 << 20)

	if *hwtest {
		if err := runHWTest(); err != nil {
			log.Fatal(err)
		}
		return
	}

	mon := NewMonitor()
	srv := &server{mon: mon, ollama: newOllamaClient(OllamaURL), quit: make(chan struct{})}
	if hw, err := newHWSampler(); err != nil {
		log.Printf("metriche hardware non disponibili: %v", err)
	} else {
		srv.sample, srv.sensors = hw.Sample, hw.Sensors
	}

	pages, err := fs.Sub(embedFS, "dashboard")
	if err != nil {
		log.Fatal(err)
	}
	dashMux := http.NewServeMux()
	files := http.FileServer(http.FS(pages))
	dashMux.Handle("/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Dopo un aggiornamento il browser non deve tenere i file della versione vecchia.
		w.Header().Set("Cache-Control", "no-cache")
		files.ServeHTTP(w, r)
	}))
	srv.routes(dashMux)
	target := cmp.Or(os.Getenv("ORCHESTRATORE_URL"), defaultOrchestratoreURL)
	orchestratore, err := newOrchestratoreProxy(target)
	if err != nil { // il monitor deve partire comunque
		log.Printf("ORCHESTRATORE_URL ignorata: %v", err)
		target = defaultOrchestratoreURL
		orchestratore, _ = newOrchestratoreProxy(target)
	}
	dashMux.Handle("/api/", orchestratore)
	srv.orch = newOrchestratoreProc(target)
	dashMux.HandleFunc("POST /orchestratore/avvia", srv.orch.handle)
	dashMux.HandleFunc("POST /orchestratore/spegni", srv.orch.handleStop)

	pageURL := "http://" + DashboardAddr + "/"
	dashboardListener, err := net.Listen("tcp", DashboardAddr)
	if err != nil {
		if isDashboard(pageURL) { // già avviato: basta mostrare la pagina
			openBrowser(pageURL)
			return
		}
		log.Fatalf("dashboard listener: %v", err)
	}
	proxyListener, err := net.Listen("tcp", ProxyAddr)
	if err != nil {
		log.Fatalf("proxy listener: %v", err)
	}
	srv.run()
	// Con "go run" l'exe è temporaneo: niente da aggiornare.
	if exe, err := os.Executable(); err == nil && !*noUpdate && !strings.Contains(exe, "go-build") {
		srv.upd = newUpdater(releaseURL, exe)
		// Dopo un aggiornamento non se ne installa subito un altro: evita cicli di riavvii.
		go srv.upd.run(func() {
			if !*updated {
				srv.updateIfUnused()
			}
		})
	}

	proxy, dashboard := newServer(newProxy(OllamaURL, mon)), newServer(dashMux)
	go func() {
		if err := proxy.Serve(proxyListener); err != http.ErrServerClosed {
			log.Fatal(err)
		}
	}()
	go func() {
		if err := dashboard.Serve(dashboardListener); err != http.ErrServerClosed {
			log.Fatal(err)
		}
	}()
	log.Printf("Dashboard su http://%s, proxy su http://%s", DashboardAddr, ProxyAddr)
	if !*updated { // dopo un aggiornamento la pagina già aperta si ricollega da sola
		openBrowser(pageURL)
	}

	// Pulsante "Spegni" o aggiornamento: il tempo di rispondere alla pagina, poi il processo finisce.
	// Le risposte ancora in corso nel proxy vengono interrotte.
	<-srv.quit
	srv.orch.stop()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := dashboard.Shutdown(ctx); err != nil {
		log.Printf("spegnimento: %v", err)
	}
	if srv.restart.Load() {
		proxy.Close() // libera la porta per la nuova versione
		if err := srv.upd.Restart(pageURL); err != nil {
			log.Printf("aggiornamento: %v", err)
		}
	}
}

func newServer(h http.Handler) *http.Server {
	return &http.Server{Handler: h, ReadHeaderTimeout: 10 * time.Second}
}
