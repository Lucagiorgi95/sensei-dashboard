package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sync"
	"time"
)

// ollamaClient interroga Ollama direttamente, senza passare dal proxy.
type ollamaClient struct {
	base string
	http http.Client

	mu      sync.Mutex // un Poll alla volta
	version string     // letta una volta
}

func newOllamaClient(base string) *ollamaClient {
	return &ollamaClient{base: base, http: http.Client{Timeout: 3 * time.Second}}
}

func (c *ollamaClient) getJSON(path string, v any) error {
	resp, err := c.http.Get(c.base + path)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("%s: %s", path, resp.Status)
	}
	return json.NewDecoder(resp.Body).Decode(v)
}

// Poll legge il modello caricato. Se Ollama non risponde o non ha modelli, Loaded è false.
func (c *ollamaClient) Poll() ModelInfo {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.version == "" { // riprova finché Ollama non è acceso
		var v struct {
			Version string `json:"version"`
		}
		if c.getJSON("/api/version", &v) == nil {
			c.version = v.Version
		}
	}
	info := ModelInfo{OllamaVersion: c.version, Backend: "Vulkan"}

	var ps struct {
		Models []struct {
			Name          string `json:"name"`
			Size          int64  `json:"size"`
			SizeVRAM      int64  `json:"size_vram"`
			ContextLength int    `json:"context_length"`
			ExpiresAt     string `json:"expires_at"`
		} `json:"models"`
	}
	if c.getJSON("/api/ps", &ps) == nil && len(ps.Models) > 0 {
		p := ps.Models[0]
		info.Name, info.Loaded = p.Name, true
		info.SizeBytes, info.VRAMBytes = p.Size, p.SizeVRAM
		info.ContextLength, info.ExpiresAt = p.ContextLength, p.ExpiresAt
	}
	return info
}

// Unload chiede a Ollama di scaricare il modello dalla memoria.
func (c *ollamaClient) Unload(model string) error {
	body, err := json.Marshal(map[string]any{"model": model, "keep_alive": 0})
	if err != nil {
		return err
	}
	resp, err := c.http.Post(c.base+"/api/generate", "application/json", bytes.NewReader(body))
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	io.Copy(io.Discard, resp.Body)
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("unload: %s", resp.Status)
	}
	return nil
}
