//go:build windows

package main

import (
	"os"
	"path/filepath"
	"syscall"
	"unsafe"
)

// pdh.dll caricata dal percorso completo di System32.
var (
	modPdh                      = syscall.NewLazyDLL(filepath.Join(os.Getenv("SystemRoot"), "System32", "pdh.dll"))
	procPdhOpenQuery            = modPdh.NewProc("PdhOpenQueryW")
	procPdhAddEnglishCounter    = modPdh.NewProc("PdhAddEnglishCounterW")
	procPdhCollectQueryData     = modPdh.NewProc("PdhCollectQueryData")
	procPdhGetFormattedCtrArray = modPdh.NewProc("PdhGetFormattedCounterArrayW")
)

const (
	pdhFmtDouble = 0x00000200
	pdhMoreData  = 0x800007D2
)

// Elemento restituito da PdhGetFormattedCounterArrayW con PDH_FMT_DOUBLE (24 byte su amd64).
type pdhItemDouble struct {
	Name    *uint16
	CStatus uint32
	_       uint32 // padding
	Value   float64
}

type pdhQuery uintptr
type pdhCounter uintptr

func pdhOpen() (pdhQuery, error) {
	var q pdhQuery
	r, _, _ := procPdhOpenQuery.Call(0, 0, uintptr(unsafe.Pointer(&q)))
	if r != 0 {
		return 0, syscall.Errno(r)
	}
	return q, nil
}

// pdhAdd aggiunge un contatore con il nome inglese, es. `\GPU Engine(*)\Utilization Percentage`.
func pdhAdd(q pdhQuery, path string) (pdhCounter, error) {
	var c pdhCounter
	p, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return 0, err
	}
	r, _, _ := procPdhAddEnglishCounter.Call(uintptr(q), uintptr(unsafe.Pointer(p)), 0, uintptr(unsafe.Pointer(&c)))
	if r != 0 {
		return 0, syscall.Errno(r)
	}
	return c, nil
}

// pdhCollect raccoglie un campione. I contatori "rate" (es. % CPU) richiedono due raccolte
// distanziate prima di dare un valore valido.
func pdhCollect(q pdhQuery) error {
	r, _, _ := procPdhCollectQueryData.Call(uintptr(q))
	if r != 0 {
		return syscall.Errno(r)
	}
	return nil
}

// pdhArray restituisce nome istanza -> valore. buf viene riusato tra le chiamate per non allocare.
func pdhArray(c pdhCounter, buf *[]byte) (map[string]float64, error) {
	var size, count uint32
	r, _, _ := procPdhGetFormattedCtrArray.Call(uintptr(c), pdhFmtDouble,
		uintptr(unsafe.Pointer(&size)), uintptr(unsafe.Pointer(&count)), 0)
	if uint32(r) != pdhMoreData {
		if r == 0 {
			return map[string]float64{}, nil
		}
		return nil, syscall.Errno(r)
	}
	if cap(*buf) < int(size) {
		*buf = make([]byte, size)
	}
	b := (*buf)[:size]
	r, _, _ = procPdhGetFormattedCtrArray.Call(uintptr(c), pdhFmtDouble,
		uintptr(unsafe.Pointer(&size)), uintptr(unsafe.Pointer(&count)), uintptr(unsafe.Pointer(&b[0])))
	if r != 0 {
		return nil, syscall.Errno(r)
	}
	items := unsafe.Slice((*pdhItemDouble)(unsafe.Pointer(&b[0])), count)
	out := make(map[string]float64, count)
	for _, it := range items {
		out[utf16PtrToString(it.Name)] = it.Value
	}
	return out, nil
}

func utf16PtrToString(p *uint16) string {
	if p == nil {
		return ""
	}
	n := 0
	for ptr := unsafe.Pointer(p); *(*uint16)(ptr) != 0; n++ {
		ptr = unsafe.Add(ptr, 2)
	}
	return syscall.UTF16ToString(unsafe.Slice(p, n))
}
