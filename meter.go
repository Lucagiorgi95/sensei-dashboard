package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

// maxLine è la lunghezza massima di una riga analizzata; oltre viene scartata
// (solo dall'analisi: al client arriva comunque tutto).
const maxLine = 64 * 1024

// meterBody passa i byte invariati al client e intanto li analizza riga per
// riga. Tiene in memoria solo la riga parziale, mai l'intera risposta.
type meterBody struct {
	body  io.ReadCloser
	start time.Time
	rec   RequestRecord
	obs   requestObserver
	once  sync.Once

	parse    func(line []byte) // nil = registra solo status e tempi
	line     []byte            // riga parziale
	skip     bool              // riga troppo lunga: ignora fino al prossimo '\n'
	gotToken bool              // primo token già visto
	hasTPS   bool              // velocità già fornite da Ollama: non ricalcolarle
}

func newMeterBody(resp *http.Response, start time.Time, obs requestObserver) *meterBody {
	path := resp.Request.URL.Path
	m := &meterBody{
		body:  resp.Body,
		start: start,
		obs:   obs,
		rec: RequestRecord{
			Time:      start,
			Endpoint:  path,
			Status:    resp.StatusCode,
			ReusedTok: -1,
		},
	}
	if resp.StatusCode >= 400 {
		m.rec.Error = resp.Status
	}
	ctype := resp.Header.Get("Content-Type")
	switch {
	case strings.HasPrefix(path, "/v1/messages") && strings.HasPrefix(ctype, "text/event-stream"):
		m.parse = m.parseAnthropic
	case strings.HasPrefix(path, "/api/") &&
		(strings.HasPrefix(ctype, "application/x-ndjson") || strings.HasPrefix(ctype, "application/json")):
		m.parse = m.parseOllama // application/json = risposta unica con "stream": false
	}
	return m
}

func (m *meterBody) Read(p []byte) (int, error) {
	n, err := m.body.Read(p)
	if m.parse != nil && n > 0 {
		m.feed(p[:n])
	}
	if err != nil {
		m.finish()
	}
	return n, err
}

// Close arriva anche quando il client si disconnette a metà risposta.
func (m *meterBody) Close() error {
	err := m.body.Close()
	m.finish()
	return err
}

// feed divide i byte in righe e le passa a parse.
func (m *meterBody) feed(b []byte) {
	for len(b) > 0 {
		chunk, rest, complete := bytes.Cut(b, []byte{'\n'})
		b = rest
		if !m.skip {
			if len(m.line)+len(chunk) > maxLine {
				m.skip = true
				m.line = nil
			} else {
				m.line = append(m.line, chunk...)
			}
		}
		if complete {
			if !m.skip {
				m.parse(m.line)
			}
			m.line = m.line[:0]
			m.skip = false
		}
	}
}

// anthropicEvent contiene solo i campi che servono dagli eventi SSE.
type anthropicEvent struct {
	Type    string `json:"type"`
	Message struct {
		Model string         `json:"model"`
		Usage anthropicUsage `json:"usage"`
	} `json:"message"`
	Usage anthropicUsage `json:"usage"`
}

type anthropicUsage struct {
	InputTokens     int  `json:"input_tokens"` // ESCLUSI quelli letti dalla cache
	CacheReadTokens *int `json:"cache_read_input_tokens"`
	OutputTokens    int  `json:"output_tokens"`
}

// setPrompt aggiorna i token del prompt. PromptTok è il totale, cache compresa.
// Ollama manda una stima in message_start e i valori veri in message_delta.
func (m *meterBody) setPrompt(u anthropicUsage) {
	if u.CacheReadTokens != nil {
		m.rec.ReusedTok = *u.CacheReadTokens
		m.rec.PromptTok = u.InputTokens + *u.CacheReadTokens
	} else if u.InputTokens > 0 {
		m.rec.PromptTok = u.InputTokens
	}
}

func (m *meterBody) parseAnthropic(line []byte) {
	data, ok := bytes.CutPrefix(line, []byte("data:"))
	if !ok {
		return
	}
	var ev anthropicEvent
	if json.Unmarshal(data, &ev) != nil {
		return
	}
	switch ev.Type {
	case "message_start":
		m.rec.Model = ev.Message.Model
		m.setPrompt(ev.Message.Usage)
	case "content_block_delta":
		m.firstToken()
	case "message_delta":
		m.rec.OutputTok = ev.Usage.OutputTokens
		m.setPrompt(ev.Usage)
	}
}

// ollamaChunk contiene solo i campi che servono da /api/chat e /api/generate.
type ollamaChunk struct {
	Model    string `json:"model"`
	Response string `json:"response"` // /api/generate
	Thinking string `json:"thinking"`
	Message  struct {
		Content  string `json:"content"` // /api/chat
		Thinking string `json:"thinking"`
	} `json:"message"`
	Done           bool  `json:"done"`
	PromptCount    int   `json:"prompt_eval_count"` // cache COMPRESA
	PromptCached   *int  `json:"prompt_eval_cached_count"`
	PromptDuration int64 `json:"prompt_eval_duration"` // nanosecondi
	EvalCount      int   `json:"eval_count"`
	EvalDuration   int64 `json:"eval_duration"` // nanosecondi
}

func (m *meterBody) parseOllama(line []byte) {
	var c ollamaChunk
	if json.Unmarshal(line, &c) != nil {
		return
	}
	if !c.Done {
		// Anche il "thinking" è output: come per /v1/messages, conta come primo token.
		if c.Response != "" || c.Thinking != "" || c.Message.Content != "" || c.Message.Thinking != "" {
			m.firstToken()
		}
		return
	}
	m.rec.Model = c.Model
	m.rec.PromptTok = c.PromptCount
	m.rec.OutputTok = c.EvalCount
	if c.PromptCached != nil {
		m.rec.ReusedTok = *c.PromptCached
	}
	m.rec.PrefillTPS = tps(c.PromptCount-max(m.rec.ReusedTok, 0), c.PromptDuration, 1e9)
	m.rec.DecodeTPS = tps(c.EvalCount, c.EvalDuration, 1e9)
	m.hasTPS = true
}

// firstToken segna l'arrivo del primo token (almeno 1 ms: 0 significa "mai arrivato").
func (m *meterBody) firstToken() {
	if !m.gotToken {
		m.gotToken = true
		m.rec.TTFTms = max(time.Since(m.start).Milliseconds(), 1)
		m.obs.FirstToken()
	}
}

// finish completa il record e chiama RequestDone, una volta sola.
func (m *meterBody) finish() {
	m.once.Do(func() {
		if m.parse != nil && !m.skip && len(m.line) > 0 {
			m.parse(m.line) // ultima riga senza '\n'
		}
		m.line = nil
		m.rec.TotalMs = time.Since(m.start).Milliseconds()
		if !m.hasTPS {
			m.rec.PrefillTPS = tps(m.rec.PromptTok-max(m.rec.ReusedTok, 0), m.rec.TTFTms, 1000)
			m.rec.DecodeTPS = tps(m.rec.OutputTok, m.rec.TotalMs-m.rec.TTFTms, 1000)
		}
		m.obs.RequestDone(m.rec)
	})
}

// tps calcola i token al secondo; 0 se il dato non ha senso.
// perSecond dice quante unità di elapsed ci sono in un secondo.
func tps(tokens int, elapsed, perSecond int64) float64 {
	if tokens <= 0 || elapsed <= 0 {
		return 0
	}
	return float64(tokens) * float64(perSecond) / float64(elapsed)
}
