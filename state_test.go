package main

import (
	"math"
	"testing"
)

func TestMonitor_States(t *testing.T) {
	m := NewMonitor()
	want := func(state string) {
		t.Helper()
		if got := m.Snapshot().State; got != state {
			t.Fatalf("stato %q, atteso %q", got, state)
		}
	}
	want(StateUnloaded)
	m.SetModel(ModelInfo{Name: "m", Loaded: true})
	want(StateIdle)

	m.RequestStarted()
	want(StateReading)
	m.FirstToken()
	want(StateGenerating)
	m.RequestStarted()
	want(StateQueued)
	m.RequestDone(RequestRecord{Status: 200, TTFTms: 10})
	want(StateReading) // resta la seconda, ancora senza token
	m.FirstToken()
	want(StateGenerating)
	m.RequestDone(RequestRecord{Status: 200, TTFTms: 10})
	want(StateIdle)

	m.RequestStarted()
	m.RequestDone(RequestRecord{Status: 500})
	want(StateError)
	m.RequestStarted()
	want(StateReading)
	m.RequestDone(RequestRecord{Status: 200})
	want(StateIdle)
	m.SetModel(ModelInfo{})
	want(StateUnloaded)
}

func TestMonitor_Stats(t *testing.T) {
	m := NewMonitor()
	if s := m.Snapshot(); s.Requests == nil || s.History.Decode == nil || s.Stats.DecodeAvg != 0 {
		t.Fatalf("snapshot vuoto: %+v", s)
	}
	for _, r := range []RequestRecord{
		{Model: "a", Status: 200, PromptTok: 100, ReusedTok: 50, OutputTok: 10, DecodeTPS: 40, PrefillTPS: 200},
		{Model: "b", Status: 200, PromptTok: 300, ReusedTok: -1, OutputTok: 20, DecodeTPS: 20, PrefillTPS: 0},
		{Model: "c", Status: 500, PromptTok: 200, ReusedTok: 25, OutputTok: 0, DecodeTPS: 999, PrefillTPS: 999},
	} {
		m.RequestStarted()
		m.RequestDone(r)
	}
	s := m.Snapshot()
	if len(s.Requests) != 3 || s.Requests[0].Model != "c" || s.Requests[2].Model != "a" {
		t.Fatalf("ordine richieste: %+v", s.Requests)
	}
	st := s.Stats
	if st.Count != 3 || st.DecodeAvg != 30 || st.DecodeMin != 20 || st.DecodeMax != 40 ||
		st.PrefillAvg != 200 || st.PrefillMin != 200 || st.PrefillMax != 200 ||
		st.AvgIn != 200 || st.AvgOut != 10 || math.Abs(st.ReusedPct-25) > 1e-9 {
		t.Fatalf("stats %+v", st)
	}
	if len(s.History.Decode) != 2 || len(s.History.Prefill) != 1 {
		t.Fatalf("history %+v", s.History)
	}
}
