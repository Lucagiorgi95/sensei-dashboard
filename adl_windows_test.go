//go:build windows

package main

import (
	"testing"
	"unsafe"
)

// Se le dimensioni non coincidono con quelle dell'SDK, il driver scrive fuori dalla memoria.
func TestADL_Layout(t *testing.T) {
	if n := unsafe.Sizeof(adlAdapterInfo{}); n != 1572 {
		t.Errorf("adlAdapterInfo: %d byte", n)
	}
	if n := unsafe.Sizeof(adlPMLog{}); n != 2052 {
		t.Errorf("adlPMLog: %d byte", n)
	}
}

func TestADL_Sensors(t *testing.T) {
	var l adlPMLog
	l.Sensors[adlTempEdge] = struct{ Supported, Value int32 }{1, 43}
	l.Sensors[adlFanRPM] = struct{ Supported, Value int32 }{1, 0} // ferme, ma disponibili
	s := l.sensors("scheda")
	if s.Name != "scheda" || s.TempC != 43 || s.FanRPM != 0 || s.MemTempC != -1 || s.PowerW != -1 {
		t.Errorf("sensori: %+v", *s)
	}
}
