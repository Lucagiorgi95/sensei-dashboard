package main

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"sync"
	"sync/atomic"
	"time"
)

// server espone i dati del Monitor alla dashboard.
type server struct {
	mon     *Monitor
	ollama  *ollamaClient
	sample  func() HWSample    // nil = niente campionamento hardware
	sensors func() *GPUSensors // nil = niente sensori della scheda video
	clients atomic.Int32       // dashboard collegate a /events

	quit     chan struct{} // chiuso da /quit: main termina il programma
	quitOnce sync.Once
	restart  atomic.Bool // dopo la chiusura avvia la nuova versione
	upd      *updater    // nil = aggiornamenti disattivati
	orch     *orchestratoreProc
}

func (s *server) routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /events", s.events)
	mux.HandleFunc("POST /unload", s.unload)
	mux.HandleFunc("POST /quit", s.shutdown)
	mux.HandleFunc("POST /update", s.update)
	mux.HandleFunc("POST /update/check", s.checkUpdate)
}

// run avvia i due cicli: modello ogni 2 s, hardware ogni secondo. Sono separati
// perché un Ollama lento non deve bloccare i grafici.
func (s *server) run() {
	go s.whileWatched(2, func() { s.mon.SetModel(s.ollama.Poll()) })
	if s.sample != nil {
		go s.whileWatched(1, func() { s.mon.AddHW(s.sample()) })
	}
}

// whileWatched chiama f ogni tot secondi, ma solo se c'è una dashboard aperta.
func (s *server) whileWatched(seconds int, f func()) {
	n := 0
	for range time.Tick(time.Second) {
		if s.clients.Load() == 0 {
			n = 0 // al prossimo collegamento aggiorna subito
			continue
		}
		if n%seconds == 0 {
			f()
		}
		n++
	}
}

func (s *server) events(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming non supportato", http.StatusInternalServerError)
		return
	}
	if s.clients.Add(1) == 1 {
		// Prima dashboard: i dati del modello sono vecchi o assenti, leggili subito.
		s.mon.SetModel(s.ollama.Poll())
	}
	defer s.clients.Add(-1)

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	var sent UpdateInfo
	for {
		if info := s.upd.Info(); info != sent {
			sent = info
			data, _ := json.Marshal(info)
			fmt.Fprintf(w, "event: update\ndata: %s\n\n", data)
		}
		if s.sensors != nil {
			if g := s.sensors(); g != nil {
				data, _ := json.Marshal(g)
				fmt.Fprintf(w, "event: gpu\ndata: %s\n\n", data)
			}
		}
		data, err := json.Marshal(s.mon.Snapshot())
		if err != nil {
			log.Printf("events: %v", err)
			return
		}
		if _, err := fmt.Fprintf(w, "data: %s\n\n", data); err != nil {
			return
		}
		flusher.Flush()
		select {
		case <-r.Context().Done():
			return
		case <-s.quit:
			return
		case <-tick.C:
		}
	}
}

// sameOrigin rifiuta i comandi inviati da un altro sito aperto nel browser.
func sameOrigin(w http.ResponseWriter, r *http.Request) bool {
	if o := r.Header.Get("Origin"); o != "" && o != "http://"+r.Host {
		http.Error(w, "origine non consentita", http.StatusForbidden)
		return false
	}
	return true
}

// shutdown spegne monitor e proxy. Ollama resta acceso.
func (s *server) shutdown(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(w, r) {
		return
	}
	w.WriteHeader(http.StatusNoContent)
	s.stop()
}

func (s *server) stop() { s.quitOnce.Do(func() { close(s.quit) }) }

// update installa la versione già scaricata e riavvia il programma.
func (s *server) update(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(w, r) {
		return
	}
	if s.upd.Info().Ready == "" {
		http.Error(w, "nessun aggiornamento pronto", http.StatusConflict)
		return
	}
	if err := s.upd.Install(); err != nil {
		log.Printf("aggiornamento: %v", err)
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
	s.restart.Store(true)
	s.stop()
}

// checkUpdate cerca subito una versione nuova, senza aspettare il controllo ogni 6 ore.
// Non installa: se la trova, la dashboard mostra "Aggiorna alla …".
func (s *server) checkUpdate(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(w, r) {
		return
	}
	if s.upd == nil {
		http.Error(w, "aggiornamenti disattivati", http.StatusConflict)
		return
	}
	if err := s.upd.Check(r.Context()); err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(s.upd.Info())
}

// updateIfUnused aggiorna da solo, ma solo se non si perde nulla: nessuna richiesta in
// corso, storico vuoto e orchestratore non acceso da qui. Altrimenti la dashboard mostra il pulsante "Aggiorna".
func (s *server) updateIfUnused() {
	if snap := s.mon.Snapshot(); snap.InFlight > 0 || len(snap.Requests) > 0 || s.orch != nil && s.orch.running() {
		return
	}
	if err := s.upd.Install(); err != nil {
		log.Printf("aggiornamento: %v", err)
		return
	}
	s.restart.Store(true)
	s.stop()
}

func (s *server) unload(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(w, r) {
		return
	}
	model := s.mon.Model()
	if !model.Loaded {
		http.Error(w, "nessun modello caricato", http.StatusConflict)
		return
	}
	if err := s.ollama.Unload(model.Name); err != nil {
		log.Printf("unload: %v", err)
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
