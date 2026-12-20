//go:build windows

package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"syscall"
	"unsafe"
)

// Sensori delle schede AMD, letti dalla libreria installata con il driver (ADL, sola lettura).
// Windows da solo non fornisce temperature, consumo e ventole.

// GPUSensors è inviato alla dashboard come evento "gpu" di /events. -1 = non disponibile.
type GPUSensors struct {
	Name       string `json:"name"`
	TempC      int32  `json:"temp_c"`     // chip
	HotspotC   int32  `json:"hotspot_c"`  // punto più caldo del chip
	MemTempC   int32  `json:"mem_temp_c"` // la RX 6700 non la fornisce
	PowerW     int32  `json:"power_w"`    // solo il chip, non tutta la scheda
	FanRPM     int32  `json:"fan_rpm"`    // 0 = ferme
	FanPct     int32  `json:"fan_pct"`
	CoreMHz    int32  `json:"core_mhz"`
	VoltageMV  int32  `json:"voltage_mv"`
	MemLoadPct int32  `json:"mem_load_pct"` // quanto lavora la memoria, non quanta è occupata
}

// Posizioni in adlPMLog.Sensors (enum ADLSensorType dell'SDK ADL).
const (
	adlCoreClock   = 1
	adlTempEdge    = 8
	adlTempMem     = 9
	adlFanRPM      = 14
	adlFanPct      = 15
	adlMemActivity = 20
	adlCoreVoltage = 21
	adlPower       = 23
	adlTempHotspot = 27
)

// adlAdapterInfo è AdapterInfo dell'SDK ADL (1572 byte).
type adlAdapterInfo struct {
	Size, Index                    int32
	UDID                           [256]byte
	Bus, Device, Function, Vendor  int32
	Name, Display                  [256]byte
	Present, Exist                 int32
	DriverPath, DriverPathExt, PNP [256]byte
	OSDisplayIndex                 int32
}

// adlPMLog è ADLPMLogDataOutput dell'SDK ADL (2052 byte).
type adlPMLog struct {
	Size    int32
	Sensors [256]struct{ Supported, Value int32 }
}

func (l *adlPMLog) value(i int) int32 {
	if s := l.Sensors[i]; s.Supported != 0 {
		return s.Value
	}
	return -1
}

// adlGPU è la scheda AMD letta. Va usata da una sola goroutine.
type adlGPU struct {
	ctx   uintptr
	index int32
	name  string
	query *syscall.LazyProc
	log   adlPMLog // riusato tra le chiamate
}

// newADL apre la prima scheda che risponde. Dà errore se manca il driver AMD.
func newADL() (*adlGPU, error) {
	dll := syscall.NewLazyDLL(filepath.Join(os.Getenv("SystemRoot"), "System32", "atiadlxx.dll"))
	create := dll.NewProc("ADL2_Main_Control_Create")
	count := dll.NewProc("ADL2_Adapter_NumberOfAdapters_Get")
	infos := dll.NewProc("ADL2_Adapter_AdapterInfo_Get")
	g := &adlGPU{query: dll.NewProc("ADL2_New_QueryPMLogData_Get")}
	for _, p := range []*syscall.LazyProc{create, count, infos, g.query} {
		if err := p.Find(); err != nil {
			return nil, err
		}
	}

	// ADL chiede a chi la usa una funzione per allocare memoria.
	localAlloc := syscall.NewLazyDLL("kernel32.dll").NewProc("LocalAlloc")
	alloc := syscall.NewCallback(func(size uintptr) uintptr {
		p, _, _ := localAlloc.Call(0x40, uintptr(uint32(size))) // LPTR: memoria azzerata
		return p
	})
	if r, _, _ := create.Call(alloc, 1, uintptr(unsafe.Pointer(&g.ctx))); int32(r) < 0 {
		return nil, fmt.Errorf("adl: avvio: errore %d", int32(r))
	}
	var n int32
	if r, _, _ := count.Call(g.ctx, uintptr(unsafe.Pointer(&n))); int32(r) < 0 || n <= 0 {
		return nil, errors.New("adl: nessuna scheda")
	}
	list := make([]adlAdapterInfo, n)
	size := uintptr(n) * unsafe.Sizeof(list[0])
	if r, _, _ := infos.Call(g.ctx, uintptr(unsafe.Pointer(&list[0])), size); int32(r) < 0 {
		return nil, fmt.Errorf("adl: elenco schede: errore %d", int32(r))
	}
	for i := range list {
		g.index, g.name = list[i].Index, cString(list[i].Name[:])
		if g.Read() != nil {
			return g, nil
		}
	}
	return nil, errors.New("adl: nessuna scheda fornisce i sensori")
}

// Read restituisce i sensori, nil se la lettura fallisce.
func (g *adlGPU) Read() *GPUSensors {
	if r, _, _ := g.query.Call(g.ctx, uintptr(g.index), uintptr(unsafe.Pointer(&g.log))); int32(r) < 0 {
		return nil
	}
	return g.log.sensors(g.name)
}

func (l *adlPMLog) sensors(name string) *GPUSensors {
	return &GPUSensors{
		Name:       name,
		TempC:      l.value(adlTempEdge),
		HotspotC:   l.value(adlTempHotspot),
		MemTempC:   l.value(adlTempMem),
		PowerW:     l.value(adlPower),
		FanRPM:     l.value(adlFanRPM),
		FanPct:     l.value(adlFanPct),
		CoreMHz:    l.value(adlCoreClock),
		VoltageMV:  l.value(adlCoreVoltage),
		MemLoadPct: l.value(adlMemActivity),
	}
}

func cString(b []byte) string {
	for i, c := range b {
		if c == 0 {
			return string(b[:i])
		}
	}
	return string(b)
}
