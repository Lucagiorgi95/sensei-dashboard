package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestIsDashboard(t *testing.T) {
	ours := httptest.NewServer(http.FileServer(http.Dir("dashboard")))
	defer ours.Close()
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, "<title>altro programma</title>")
	}))
	defer other.Close()
	closed := httptest.NewServer(nil)
	closed.Close()

	if !isDashboard(ours.URL) {
		t.Error("la nostra pagina non è riconosciuta")
	}
	if isDashboard(other.URL) {
		t.Error("un altro programma è scambiato per la dashboard")
	}
	if isDashboard(closed.URL) {
		t.Error("una porta chiusa è scambiata per la dashboard")
	}
}
