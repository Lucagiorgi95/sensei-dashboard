package main

import (
	"slices"
	"testing"
)

func TestRing(t *testing.T) {
	tests := []struct {
		name string
		push int // inserisce 1..push in un ring da 5
		want []int
	}{
		{"vuoto", 0, []int{}},
		{"parziale", 3, []int{1, 2, 3}},
		{"pieno esatto", 5, []int{1, 2, 3, 4, 5}},
		{"sovrascritto", 7, []int{3, 4, 5, 6, 7}},
		{"molti giri", 203, []int{199, 200, 201, 202, 203}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			r := NewRing[int](5)
			for i := 1; i <= tc.push; i++ {
				r.Push(i)
			}
			if got := r.Items(); got == nil || !slices.Equal(got, tc.want) {
				t.Errorf("Items() = %v, want %v", got, tc.want)
			}
			if r.Len() != len(tc.want) {
				t.Errorf("Len() = %d, want %d", r.Len(), len(tc.want))
			}
			if v, ok := r.Last(); v != tc.push || ok != (tc.push > 0) {
				t.Errorf("Last() = %d, %v", v, ok)
			}
			if len(r.buf) != 5 {
				t.Errorf("buf è cresciuto: %d", len(r.buf))
			}
		})
	}
}

func TestRingItemsCopia(t *testing.T) {
	r := NewRing[int](5)
	r.Push(1)
	r.Items()[0] = 99
	if v, _ := r.Last(); v != 1 {
		t.Errorf("Items() non è una copia: Last() = %d", v)
	}
}
