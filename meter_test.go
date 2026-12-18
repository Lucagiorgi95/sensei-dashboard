package main

import (
	"bytes"
	"io"
	"math"
	"net/http"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// fakeObserver conta gli eventi e raccoglie i record.
type fakeObserver struct {
	started, first atomic.Int32
	done           chan RequestRecord
}

func newFakeObserver() *fakeObserver {
	return &fakeObserver{done: make(chan RequestRecord, 4)}
}

func (o *fakeObserver) RequestStarted()             { o.started.Add(1) }
func (o *fakeObserver) FirstToken()                 { o.first.Add(1) }
func (o *fakeObserver) RequestDone(r RequestRecord) { o.done <- r }

// waitRecord aspetta un record e controlla che la richiesta sia stata segnalata una volta sola.
func waitRecord(t *testing.T, obs *fakeObserver) RequestRecord {
	t.Helper()
	var rec RequestRecord
	select {
	case rec = <-obs.done:
	case <-time.After(3 * time.Second):
		t.Fatal("RequestDone non chiamato")
	}
	select {
	case extra := <-obs.done:
		t.Fatalf("RequestDone chiamato due volte: %+v", extra)
	case <-time.After(50 * time.Millisecond):
	}
	if n := obs.started.Load(); n != 1 {
		t.Fatalf("RequestStarted chiamato %d volte", n)
	}
	return rec
}

// meterStream fa passare gli spezzoni dal proxy, con una pausa prima di ciascuno.
func meterStream(t *testing.T, path, ctype string, pause time.Duration, chunks ...string) ([]byte, RequestRecord) {
	t.Helper()
	obs := newFakeObserver()
	url := startProxy(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", ctype)
		for _, c := range chunks {
			time.Sleep(pause)
			io.WriteString(w, c)
			w.(http.Flusher).Flush()
		}
	}, obs)

	resp, err := http.Post(url+path, "application/json", strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	rec := waitRecord(t, obs)
	if n := obs.first.Load(); n > 1 || (n == 1) != (rec.TTFTms > 0) {
		t.Fatalf("FirstToken chiamato %d volte, TTFTms=%d", n, rec.TTFTms)
	}
	return body, rec
}

const sse = "text/event-stream"

func TestMeter_Anthropic(t *testing.T) {
	data, err := os.ReadFile("testdata/anthropic_stream.txt")
	if err != nil {
		t.Fatal(err)
	}
	// Taglio a metà di una riga, prima del primo delta: prova anche la riga parziale.
	cut := bytes.Index(data, []byte("content_block_start"))
	end := bytes.Index(data, []byte("event: content_block_stop"))
	body, rec := meterStream(t, "/v1/messages?beta=true", sse, 30*time.Millisecond, string(data[:cut]), string(data[cut:end]), string(data[end:]))

	if !bytes.Equal(body, data) {
		t.Fatalf("byte modificati: %d invece di %d", len(body), len(data))
	}
	if rec.PromptTok != 1699 || rec.OutputTok != 3 || rec.Model != "qwen3.5:9b-cc" ||
		rec.Status != 200 || rec.ReusedTok != -1 || rec.Error != "" || rec.Endpoint != "/v1/messages" {
		t.Fatalf("record %+v", rec)
	}
	if rec.TTFTms < 50 || rec.TotalMs < rec.TTFTms+20 || rec.PrefillTPS <= 0 || rec.DecodeTPS <= 0 {
		t.Fatalf("tempi %+v", rec)
	}
}

// Valori reali di Ollama 0.40.24: stima in message_start, conteggi veri in message_delta.
func TestMeter_CacheAndLongLine(t *testing.T) {
	stream := `data: {"type":"message_start","message":{"model":"m","usage":{"input_tokens":1565,"output_tokens":0}}}` + "\n" +
		"data: " + strings.Repeat("x", 3*maxLine) + "\n" +
		`data: {"type":"message_delta","usage":{"input_tokens":4,"cache_read_input_tokens":1573,"output_tokens":7}}` // senza '\n' finale
	body, rec := meterStream(t, "/v1/messages", sse, 0, stream)
	if string(body) != stream {
		t.Fatal("byte modificati")
	}
	if rec.ReusedTok != 1573 || rec.PromptTok != 1577 || rec.OutputTok != 7 {
		t.Fatalf("record %+v", rec)
	}
}

func TestMeter_ClientDisconnect(t *testing.T) {
	obs := newFakeObserver()
	url := startProxy(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, `data: {"type":"message_start","message":{"model":"m","usage":{"input_tokens":5}}}`+"\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}, obs)

	resp, err := http.Get(url + "/v1/messages")
	if err != nil {
		t.Fatal(err)
	}
	io.ReadFull(resp.Body, make([]byte, 10))
	resp.Body.Close()
	if rec := waitRecord(t, obs); rec.PromptTok != 5 || rec.Model != "m" {
		t.Fatalf("record %+v", rec)
	}
}

func TestMeter_Ollama(t *testing.T) {
	data, err := os.ReadFile("testdata/ollama_chat.ndjson")
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.SplitAfter(strings.TrimSpace(string(data)), "\n")
	last := lines[len(lines)-1]

	check := func(t *testing.T, rec RequestRecord) {
		t.Helper()
		if rec.Model != "qwen3.5:9b-cc" || rec.PromptTok != 1699 || rec.OutputTok != 115 || rec.ReusedTok != -1 ||
			math.Abs(rec.PrefillTPS-849.5) > 0.01 || math.Abs(rec.DecodeTPS-40) > 0.01 {
			t.Fatalf("record %+v", rec)
		}
	}
	t.Run("stream", func(t *testing.T) {
		body, rec := meterStream(t, "/api/chat", "application/x-ndjson", 20*time.Millisecond, lines...)
		if string(body) != strings.Join(lines, "") {
			t.Fatal("byte modificati")
		}
		check(t, rec)
		if rec.TTFTms < 15 || rec.TotalMs < rec.TTFTms+15 {
			t.Fatalf("tempi %+v", rec)
		}
	})
	t.Run("cache", func(t *testing.T) { // valori reali di Ollama 0.40.24
		_, rec := meterStream(t, "/api/chat", "application/x-ndjson", 0,
			`{"model":"m","done":true,"prompt_eval_count":1577,"prompt_eval_cached_count":1573,"prompt_eval_duration":80000000}`)
		if rec.PromptTok != 1577 || rec.ReusedTok != 1573 || math.Abs(rec.PrefillTPS-50) > 0.01 {
			t.Fatalf("record %+v", rec)
		}
	})
	t.Run("risposta unica", func(t *testing.T) {
		_, rec := meterStream(t, "/api/generate", "application/json; charset=utf-8", 0, last)
		check(t, rec)
		if rec.TTFTms != 0 {
			t.Fatalf("TTFT %d, doveva restare sconosciuto", rec.TTFTms)
		}
	})
}
