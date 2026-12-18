package main

import (
	"slices"
	"sync"
	"time"
)

// Monitor raccoglie tutto ciò che finisce nello Snapshot. Implementa requestObserver.
type Monitor struct {
	mu sync.Mutex

	inFlight  int
	withToken int // richieste in corso che hanno già prodotto il primo token
	lastError bool

	model ModelInfo
	hw    HWSample

	reqs                                 *Ring[RequestRecord]
	decodeH, prefillH, gpuH, vramH, cpuH *Ring[float64]

	since                    time.Time
	count                    int
	sumIn, sumOut            int
	sumReused, sumReusedBase int
	decode, prefill          accum
}

// accum calcola media, minimo e massimo dei soli valori > 0.
type accum struct {
	n             int
	sum, min, max float64
}

func (a *accum) add(v float64) {
	if a.n == 0 {
		a.min, a.max = v, v
	}
	a.n++
	a.sum += v
	a.min = min(a.min, v)
	a.max = max(a.max, v)
}

func (a *accum) avg() float64 { return ratio(a.sum, float64(a.n)) }

func ratio(a, b float64) float64 {
	if b == 0 {
		return 0
	}
	return a / b
}

func NewMonitor() *Monitor {
	return &Monitor{
		since: time.Now(),
		// -1 = non disponibile, finché non arriva il primo campione.
		hw: HWSample{GPULoadPct: -1, VRAMUsedMB: -1, VRAMTotalMB: VRAMTotalMB, SharedUsedMB: -1,
			GPUTempC: -1, PowerW: -1, CPUPct: -1, RAMUsedMB: -1, RAMTotalMB: -1},
		reqs:     NewRing[RequestRecord](MaxRequests),
		decodeH:  NewRing[float64](HistoryLen),
		prefillH: NewRing[float64](HistoryLen),
		gpuH:     NewRing[float64](HistoryLen),
		vramH:    NewRing[float64](HistoryLen),
		cpuH:     NewRing[float64](HistoryLen),
	}
}

func (m *Monitor) RequestStarted() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.inFlight++
}

func (m *Monitor) FirstToken() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.withToken++
}

func (m *Monitor) RequestDone(rec RequestRecord) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.inFlight--
	if rec.TTFTms > 0 { // per questa richiesta era arrivato FirstToken
		m.withToken--
	}
	m.lastError = rec.Status >= 400
	m.reqs.Push(rec)

	m.count++
	m.sumIn += rec.PromptTok
	m.sumOut += rec.OutputTok
	if rec.ReusedTok >= 0 {
		m.sumReused += rec.ReusedTok
		m.sumReusedBase += rec.PromptTok
	}
	if m.lastError {
		return
	}
	if rec.DecodeTPS > 0 {
		m.decode.add(rec.DecodeTPS)
		m.decodeH.Push(rec.DecodeTPS)
	}
	if rec.PrefillTPS > 0 {
		m.prefill.add(rec.PrefillTPS)
		m.prefillH.Push(rec.PrefillTPS)
	}
}

func (m *Monitor) SetModel(mi ModelInfo) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.model = mi
}

func (m *Monitor) Model() ModelInfo {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.model
}

func (m *Monitor) AddHW(hw HWSample) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.hw = hw
	// I valori non disponibili (-1) non entrano nei grafici.
	for _, s := range []struct {
		ring *Ring[float64]
		v    float64
	}{{m.gpuH, hw.GPULoadPct}, {m.vramH, hw.VRAMUsedMB}, {m.cpuH, hw.CPUPct}} {
		if s.v >= 0 {
			s.ring.Push(s.v)
		}
	}
}

// state va chiamata con il lock già preso.
func (m *Monitor) state() string {
	switch {
	case m.inFlight > 1:
		return StateQueued
	case m.inFlight == 1 && m.withToken > 0:
		return StateGenerating
	case m.inFlight == 1:
		return StateReading
	case !m.model.Loaded:
		return StateUnloaded
	case m.lastError:
		return StateError
	}
	return StateIdle
}

func (m *Monitor) Snapshot() Snapshot {
	m.mu.Lock()
	defer m.mu.Unlock()
	reqs := m.reqs.Items()
	slices.Reverse(reqs)
	n := float64(m.count)
	return Snapshot{
		Time:     time.Now(),
		State:    m.state(),
		InFlight: m.inFlight,
		Model:    m.model,
		HW:       m.hw,
		History: History{
			GPULoad: m.gpuH.Items(),
			VRAMMB:  m.vramH.Items(),
			CPU:     m.cpuH.Items(),
			Decode:  m.decodeH.Items(),
			Prefill: m.prefillH.Items(),
		},
		Requests: reqs,
		Stats: Stats{
			Since:      m.since,
			Count:      m.count,
			DecodeAvg:  m.decode.avg(),
			DecodeMin:  m.decode.min,
			DecodeMax:  m.decode.max,
			PrefillAvg: m.prefill.avg(),
			PrefillMin: m.prefill.min,
			PrefillMax: m.prefill.max,
			AvgIn:      ratio(float64(m.sumIn), n),
			AvgOut:     ratio(float64(m.sumOut), n),
			ReusedPct:  100 * ratio(float64(m.sumReused), float64(m.sumReusedBase)),
		},
	}
}
