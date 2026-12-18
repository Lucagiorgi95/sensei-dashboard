//go:build windows

package main

import (
	"context"
	"embed"
	"flag"
	"io/fs"
	"log"
	"net"
	"net/http"
	"runtime/debug"
	"time"
)

// version è mostrata nella dashboard: aggiornala prima di creare il tag della release.
const version = "1.1.0"

//go:embed dashboard
var embedFS embed.FS

func main() {
	hwtest := flag.Bool("hwtest", false, "stampa 5 campioni hardware ed esce")
	flag.Parse()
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
		srv.sample = hw.Sample
	}

	pages, err := fs.Sub(embedFS, "dashboard")
	if err != nil {
		log.Fatal(err)
	}
	dashMux := http.NewServeMux()
	dashMux.Handle("/", http.FileServer(http.FS(pages)))
	srv.routes(dashMux)

	dashboardListener, err := net.Listen("tcp", DashboardAddr)
	if err != nil {
		log.Fatalf("dashboard listener: %v", err)
	}
	proxyListener, err := net.Listen("tcp", ProxyAddr)
	if err != nil {
		log.Fatalf("proxy listener: %v", err)
	}
	srv.run()

	proxy, dashboard := newServer(newProxy(OllamaURL, mon)), newServer(dashMux)
	go func() { log.Fatal(proxy.Serve(proxyListener)) }()
	go func() {
		if err := dashboard.Serve(dashboardListener); err != http.ErrServerClosed {
			log.Fatal(err)
		}
	}()
	log.Printf("Dashboard su http://%s, proxy su http://%s", DashboardAddr, ProxyAddr)

	// Pulsante "Spegni": il tempo di rispondere alla pagina, poi il processo finisce.
	// Le risposte ancora in corso nel proxy vengono interrotte.
	<-srv.quit
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := dashboard.Shutdown(ctx); err != nil {
		log.Printf("spegnimento: %v", err)
	}
}

func newServer(h http.Handler) *http.Server {
	return &http.Server{Handler: h, ReadHeaderTimeout: 10 * time.Second}
}
