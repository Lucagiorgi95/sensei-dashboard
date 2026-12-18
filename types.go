package main

// CONTRATTO DATI — non cambiare nomi o tag JSON senza aggiornare anche
// dashboard/app.js e testdata/snapshot.json.
// Backend e interfaccia comunicano SOLO tramite Snapshot (endpoint /events).

import "time"

const (
	ProxyAddr     = "127.0.0.1:11435"
	DashboardAddr = "127.0.0.1:8090"
	OllamaURL     = "http://127.0.0.1:11434"
	MaxRequests   = 50  // richieste tenute nello storico
	HistoryLen    = 120 // campioni per ogni sparkline
	VRAMTotalMB   = 10240.0
)

// Stati possibili di Snapshot.State
const (
	StateIdle       = "idle"
	StateUnloaded   = "unloaded"
	StateReading    = "reading"    // prefill in corso (nessun token di output ancora)
	StateGenerating = "generating" // sta producendo token
	StateQueued     = "queued"     // più di una richiesta in corso
	StateError      = "error"      // l'ultima richiesta è fallita
)

// RequestRecord descrive una richiesta passata dal proxy.
type RequestRecord struct {
	Time       time.Time `json:"time"`
	Model      string    `json:"model"`
	Endpoint   string    `json:"endpoint"`
	Status     int       `json:"status"` // codice HTTP
	Error      string    `json:"error,omitempty"`
	PromptTok  int       `json:"prompt_tokens"`
	ReusedTok  int       `json:"reused_tokens"` // -1 se non noto
	OutputTok  int       `json:"output_tokens"`
	TTFTms     int64     `json:"ttft_ms"`
	TotalMs    int64     `json:"total_ms"`
	PrefillTPS float64   `json:"prefill_tps"`
	DecodeTPS  float64   `json:"decode_tps"`
}

// ModelInfo arriva da /api/ps e /api/version di Ollama.
type ModelInfo struct {
	Name          string `json:"name"`
	Loaded        bool   `json:"loaded"`
	SizeBytes     int64  `json:"size_bytes"`
	VRAMBytes     int64  `json:"vram_bytes"`
	ContextLength int    `json:"context_length"`
	ExpiresAt     string `json:"expires_at"`
	OllamaVersion string `json:"ollama_version"`
	Backend       string `json:"backend"` // "Vulkan"
}

// HWSample è un campione hardware. -1 significa "non disponibile".
type HWSample struct {
	GPULoadPct   float64 `json:"gpu_load_pct"`
	VRAMUsedMB   float64 `json:"vram_used_mb"`
	VRAMTotalMB  float64 `json:"vram_total_mb"`
	SharedUsedMB float64 `json:"shared_used_mb"` // > 512 = VRAM piena, dati spostati in RAM
	GPUTempC     float64 `json:"gpu_temp_c"`
	PowerW       float64 `json:"power_w"`
	CPUPct       float64 `json:"cpu_pct"`
	RAMUsedMB    float64 `json:"ram_used_mb"`
	RAMTotalMB   float64 `json:"ram_total_mb"`
}

// Stats sono calcolate sulle richieste dall'avvio del programma.
type Stats struct {
	Since      time.Time `json:"since"`
	Count      int       `json:"count"`
	DecodeAvg  float64   `json:"decode_avg"`
	DecodeMin  float64   `json:"decode_min"`
	DecodeMax  float64   `json:"decode_max"`
	PrefillAvg float64   `json:"prefill_avg"`
	PrefillMin float64   `json:"prefill_min"`
	PrefillMax float64   `json:"prefill_max"`
	AvgIn      float64   `json:"avg_in"`
	AvgOut     float64   `json:"avg_out"`
	ReusedPct  float64   `json:"reused_pct"`
}

// History contiene le serie per le sparkline, dalla più vecchia alla più recente.
type History struct {
	GPULoad []float64 `json:"gpu_load"`
	VRAMMB  []float64 `json:"vram_mb"`
	CPU     []float64 `json:"cpu"`
	Decode  []float64 `json:"decode_tps"`
	Prefill []float64 `json:"prefill_tps"`
}

// Snapshot è l'unico messaggio inviato alla dashboard, una volta al secondo.
type Snapshot struct {
	Time     time.Time       `json:"time"`
	State    string          `json:"state"`
	InFlight int             `json:"in_flight"`
	Model    ModelInfo       `json:"model"`
	HW       HWSample        `json:"hw"`
	History  History         `json:"history"`
	Requests []RequestRecord `json:"requests"` // la più recente per prima
	Stats    Stats           `json:"stats"`
}
