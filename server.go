package main

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"sync/atomic"
	"time"
)

// server espone i dati del Monitor alla dashboard.
type server struct {
	mon     *Monitor
	ollama  *ollamaClient
	sample  func() HWSample // nil = niente campionamento hardware
	clients atomic.Int32    // dashboard collegate a /events
}

func (s *server) routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /events", s.events)
	mux.HandleFunc("POST /unload", s.unload)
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
	for {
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
		case <-tick.C:
		}
	}
}

func (s *server) unload(w http.ResponseWriter, r *http.Request) {
	// Un altro sito aperto nel browser non deve poter scaricare il modello.
	if o := r.Header.Get("Origin"); o != "" && o != "http://"+r.Host {
		http.Error(w, "origine non consentita", http.StatusForbidden)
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
