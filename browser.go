package main

import (
	"io"
	"log"
	"net/http"
	"os/exec"
	"strings"
	"time"
)

// openBrowser apre la pagina nel browser predefinito. Se non riesce il programma continua.
func openBrowser(url string) {
	if err := exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start(); err != nil {
		log.Printf("apertura del browser: %v", err)
	}
}

// isDashboard dice se su url risponde già sensei-dashboard, e non un altro programma.
func isDashboard(url string) bool {
	client := &http.Client{Timeout: 2 * time.Second}
	resp, err := client.Get(url)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	page, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	return strings.Contains(string(page), "<title>sensei-dashboard</title>")
}
