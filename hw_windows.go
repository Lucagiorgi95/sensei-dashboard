//go:build windows

package main

import (
	"fmt"
	"log"
	"strings"
	"sync/atomic"
	"time"
)

// hwSampler legge i contatori di Windows (PDH) e i sensori AMD (ADL).
// Va usato da una sola goroutine, tranne Sensors.
type hwSampler struct {
	q                              pdhQuery
	gpuEng, dedicated, shared, cpu pdhCounter // 0 = contatore non disponibile
	buf                            []byte     // riusato tra le chiamate

	adl     *adlGPU // nil = sensori non disponibili
	sensors atomic.Pointer[GPUSensors]
}

func newHWSampler() (*hwSampler, error) {
	q, err := pdhOpen()
	if err != nil {
		return nil, fmt.Errorf("pdh: %w", err)
	}
	h := &hwSampler{q: q}
	for _, c := range []struct {
		dst  *pdhCounter
		path string
	}{
		{&h.gpuEng, `\GPU Engine(*)\Utilization Percentage`},
		{&h.dedicated, `\GPU Adapter Memory(*)\Dedicated Usage`},
		{&h.shared, `\GPU Adapter Memory(*)\Shared Usage`},
		{&h.cpu, `\Processor(_Total)\% Processor Time`},
	} {
		if *c.dst, err = pdhAdd(q, c.path); err != nil {
			log.Printf("pdh: %s: %v", c.path, err)
		}
	}
	if h.adl, err = newADL(); err != nil {
		log.Printf("sensori della scheda video non disponibili: %v", err)
	} else {
		h.sensors.Store(h.adl.Read())
	}
	// Prima raccolta: i contatori di tipo "rate" ne richiedono due.
	if err := pdhCollect(q); err != nil {
		log.Printf("pdh: prima raccolta: %v", err)
	}
	return h, nil
}

// read restituisce i valori per istanza, nil se il contatore non è disponibile.
func (h *hwSampler) read(c pdhCounter) map[string]float64 {
	if c == 0 {
		return nil
	}
	vals, err := pdhArray(c, &h.buf)
	if err != nil || len(vals) == 0 {
		return nil
	}
	return vals
}

// Sensors restituisce l'ultima lettura dei sensori, nil se non disponibili.
func (h *hwSampler) Sensors() *GPUSensors { return h.sensors.Load() }

// Sample restituisce un campione; -1 nei campi non disponibili.
func (h *hwSampler) Sample() HWSample {
	s := HWSample{GPULoadPct: -1, VRAMUsedMB: -1, VRAMTotalMB: VRAMTotalMB, SharedUsedMB: -1,
		GPUTempC: -1, PowerW: -1, CPUPct: -1}
	s.RAMUsedMB, s.RAMTotalMB = ramMB()
	if h.adl != nil {
		g := h.adl.Read()
		h.sensors.Store(g)
		if g != nil {
			s.GPUTempC, s.PowerW = float64(g.TempC), float64(g.PowerW)
		}
	}
	if pdhCollect(h.q) != nil {
		return s
	}
	if v := h.read(h.gpuEng); v != nil {
		s.GPULoadPct = gpuLoad(v)
	}
	if v, ok := h.read(h.cpu)["_Total"]; ok {
		s.CPUPct = min(v, 100)
	}
	// La scheda con più VRAM occupata è la RX 6700; la memoria condivisa è la sua.
	card, best := "", -1.0
	for name, v := range h.read(h.dedicated) {
		if v > best {
			card, best = name, v
		}
	}
	if card != "" {
		s.VRAMUsedMB = best / 1048576
		if v, ok := h.read(h.shared)[card]; ok {
			s.SharedUsedMB = v / 1048576
		}
	}
	return s
}

// gpuLoad somma i processi per tipo di motore (3D, Compute_0, ...) e prende il
// tipo più carico, come fa Gestione attività.
func gpuLoad(engines map[string]float64) float64 {
	byType := make(map[string]float64)
	load := 0.0
	for name, v := range engines {
		if _, typ, ok := strings.Cut(name, "engtype_"); ok {
			byType[typ] += v
			load = max(load, byType[typ])
		}
	}
	return min(load, 100)
}

// runHWTest stampa 5 campioni a un secondo di distanza (flag -hwtest).
func runHWTest() error {
	h, err := newHWSampler()
	if err != nil {
		return err
	}
	for range 5 {
		time.Sleep(time.Second)
		s := h.Sample()
		fmt.Printf("GPU %5.1f%%  VRAM %6.0f/%.0f MB  condivisa %5.0f MB  CPU %5.1f%%  RAM %6.0f/%.0f MB\n",
			s.GPULoadPct, s.VRAMUsedMB, s.VRAMTotalMB, s.SharedUsedMB, s.CPUPct, s.RAMUsedMB, s.RAMTotalMB)
		if g := h.Sensors(); g != nil {
			fmt.Printf("    %+v\n", *g)
		}
	}
	return nil
}
