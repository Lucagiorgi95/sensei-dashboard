//go:build windows

package main

import (
	"embed"
	"flag"
	"io/fs"
	"log"
	"net"
	"net/http"
	"runtime/debug"
	"time"
)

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
	srv := &server{mon: mon, ollama: newOllamaClient(OllamaURL)}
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

	go func() { log.Fatal(serve(proxyListener, newProxy(OllamaURL, mon))) }()
	log.Printf("Dashboard su http://%s, proxy su http://%s", DashboardAddr, ProxyAddr)
	log.Fatal(serve(dashboardListener, dashMux))
}

func serve(l net.Listener, h http.Handler) error {
	return (&http.Server{Handler: h, ReadHeaderTimeout: 10 * time.Second}).Serve(l)
}
