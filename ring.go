package main

import "sync"

// Ring è un buffer circolare a dimensione fissa, sicuro tra goroutine.
// buf viene allocato una volta sola in NewRing (n deve essere > 0).
type Ring[T any] struct {
	mu   sync.Mutex
	buf  []T
	next int // prossima posizione da scrivere
	full bool
}

func NewRing[T any](n int) *Ring[T] { return &Ring[T]{buf: make([]T, n)} }

// Push aggiunge v; se il ring è pieno sovrascrive l'elemento più vecchio.
func (r *Ring[T]) Push(v T) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.buf[r.next] = v
	r.next++
	if r.next == len(r.buf) {
		r.next, r.full = 0, true
	}
}

// Items restituisce una copia, dal più vecchio al più recente (mai nil).
func (r *Ring[T]) Items() []T {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]T, 0, r.size())
	if r.full {
		out = append(out, r.buf[r.next:]...)
	}
	return append(out, r.buf[:r.next]...)
}

// Last restituisce l'elemento più recente, ok=false se il ring è vuoto.
func (r *Ring[T]) Last() (v T, ok bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.size() == 0 {
		return v, false
	}
	return r.buf[(r.next-1+len(r.buf))%len(r.buf)], true
}

func (r *Ring[T]) Len() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.size()
}

// size va chiamata con il lock già preso.
func (r *Ring[T]) size() int {
	if r.full {
		return len(r.buf)
	}
	return r.next
}
