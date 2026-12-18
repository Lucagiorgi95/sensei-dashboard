package main

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"time"
)

// startKey è la chiave del context con l'ora di inizio della richiesta.
type startKey struct{}

// requestObserver riceve gli eventi delle richieste di generazione. A ogni
// RequestStarted corrisponde un solo RequestDone, anche con errori o client
// disconnesso; FirstToken arriva al massimo una volta tra i due.
type requestObserver interface {
	RequestStarted()
	FirstToken()
	RequestDone(RequestRecord)
}

// isGeneration dice se il path fa lavorare il modello. Le altre chiamate (versione,
// count_tokens che risponde sempre 404, ...) sono inoltrate ma non misurate.
func isGeneration(path string) bool {
	switch strings.TrimSuffix(path, "/") {
	case "/v1/messages", "/api/chat", "/api/generate":
		return true
	}
	return false
}

// newProxy inoltra tutto a target senza modificare i byte e segnala a obs le
// richieste di generazione.
// Nessun timeout: con contesti lunghi il prefill può durare diversi minuti.
func newProxy(target string, obs requestObserver) http.Handler {
	u, err := url.Parse(target)
	if err != nil {
		log.Fatalf("parse target: %v", err)
	}

	rp := httputil.NewSingleHostReverseProxy(u)
	rp.FlushInterval = -1 // flush immediato per lo streaming

	rp.ModifyResponse = func(resp *http.Response) error {
		if start, ok := startOf(resp.Request); ok {
			resp.Body = newMeterBody(resp, start, obs)
		}
		return nil
	}

	// Ollama irraggiungibile, oppure client andato via prima della risposta.
	rp.ErrorHandler = func(w http.ResponseWriter, r *http.Request, err error) {
		log.Printf("proxy: %s %s: %v", r.Method, r.URL.Path, err)
		if start, ok := startOf(r); ok {
			obs.RequestDone(RequestRecord{
				Time:      start,
				Endpoint:  r.URL.Path,
				Status:    http.StatusBadGateway,
				Error:     err.Error(),
				ReusedTok: -1,
				TotalMs:   time.Since(start).Milliseconds(),
			})
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadGateway)
		json.NewEncoder(w).Encode(map[string]string{"error": err.Error()})
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if isGeneration(r.URL.Path) {
			obs.RequestStarted()
			r = r.WithContext(context.WithValue(r.Context(), startKey{}, time.Now()))
		}
		rp.ServeHTTP(w, r)
	})
}

// startOf restituisce l'ora di inizio; ok=false se la richiesta non va misurata.
func startOf(r *http.Request) (t time.Time, ok bool) {
	t, ok = r.Context().Value(startKey{}).(time.Time)
	return t, ok
}
