package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"
)

// Aggiornamento automatico: legge l'ultima release su GitHub, scarica l'exe accanto a quello
// in uso, ne verifica lo SHA-256 e lo scambia. Windows permette di rinominare un exe in
// esecuzione, non di sovrascriverlo.

const (
	assetName        = "Sensei.exe"     // fino alla 1.4.1 era sensei-dashboard.exe: la release li allega tutti e due
	updateFirstCheck = 15 * time.Second // all'accesso la rete può non essere ancora pronta
	updateInterval   = 6 * time.Hour
	updateRetry      = 10 * time.Minute
	maxAssetBytes    = 64 << 20
)

// var e non const: nelle prove si cambia con -ldflags "-X main.releaseURL=...".
var releaseURL = "https://api.github.com/repos/Lucagiorgi95/sensei-dashboard/releases/latest"

// UpdateInfo è inviato alla dashboard come evento "update" di /events.
type UpdateInfo struct {
	Version string `json:"version"`           // versione in esecuzione
	Enabled bool   `json:"enabled"`           // false con -no-update
	Ready   string `json:"ready,omitempty"`   // versione scaricata e verificata, da installare
	Checked string `json:"checked,omitempty"` // ultimo controllo riuscito
	Error   string `json:"error,omitempty"`
}

type updater struct {
	url, exe string

	checking sync.Mutex // un controllo alla volta: due download scriverebbero lo stesso .new

	mu        sync.Mutex
	info      UpdateInfo
	installed bool
}

func newUpdater(url, exe string) *updater {
	return &updater{url: url, exe: exe, info: UpdateInfo{Version: version, Enabled: true}}
}

// Info funziona anche con u nil (aggiornamenti disattivati).
func (u *updater) Info() UpdateInfo {
	if u == nil {
		return UpdateInfo{Version: version}
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.info
}

// run controlla per sempre. Quando una versione è pronta chiama ready.
func (u *updater) run(ready func()) {
	time.Sleep(updateFirstCheck)
	os.Remove(u.exe + ".old") // resto dell'aggiornamento precedente
	for {
		err := u.Check(context.Background())
		if err != nil {
			log.Printf("aggiornamento: %v", err)
			time.Sleep(updateRetry)
			continue
		}
		if u.Info().Ready != "" {
			ready()
		}
		time.Sleep(updateInterval)
	}
}

// Check cerca una versione più nuova e, se c'è, la scarica e la verifica.
func (u *updater) Check(ctx context.Context) error {
	u.checking.Lock()
	defer u.checking.Unlock()
	ready, err := u.fetch(ctx)
	u.mu.Lock()
	defer u.mu.Unlock()
	if err != nil {
		u.info.Error = err.Error()
		return err
	}
	u.info.Error = ""
	u.info.Ready = ready
	u.info.Checked = time.Now().Format(time.RFC3339)
	return nil
}

func (u *updater) fetch(ctx context.Context) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	var rel struct {
		Tag    string `json:"tag_name"`
		Assets []struct {
			Name   string `json:"name"`
			URL    string `json:"browser_download_url"`
			Digest string `json:"digest"`
		} `json:"assets"`
	}
	resp, err := get(ctx, u.url)
	if err != nil {
		return "", err
	}
	err = json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&rel)
	resp.Body.Close()
	if err != nil {
		return "", fmt.Errorf("risposta di GitHub non valida: %w", err)
	}
	latest := strings.TrimPrefix(rel.Tag, "v")
	if !newer(latest, version) {
		return "", nil
	}
	if u.Info().Ready == latest {
		return latest, nil // già scaricata
	}
	for _, a := range rel.Assets {
		if a.Name != assetName {
			continue
		}
		sum, ok := strings.CutPrefix(a.Digest, "sha256:")
		if !ok {
			return "", errors.New("la release non ha lo SHA-256: non la installo")
		}
		return latest, u.download(ctx, a.URL, sum)
	}
	return "", fmt.Errorf("la release %s non contiene %s", rel.Tag, assetName)
}

func (u *updater) download(ctx context.Context, url, sum string) error {
	resp, err := get(ctx, url)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	path := u.exe + ".new"
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	h := sha256.New()
	_, err = io.Copy(io.MultiWriter(f, h), io.LimitReader(resp.Body, maxAssetBytes))
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil && !strings.EqualFold(hex.EncodeToString(h.Sum(nil)), sum) {
		err = errors.New("il file scaricato non corrisponde allo SHA-256 della release")
	}
	if err != nil {
		os.Remove(path)
	}
	return err
}

// Install mette il nuovo exe al posto di quello in uso, che resta come ".old".
func (u *updater) Install() error {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.installed {
		return nil
	}
	if u.info.Ready == "" {
		return errors.New("nessun aggiornamento pronto")
	}
	os.Remove(u.exe + ".old")
	if err := os.Rename(u.exe, u.exe+".old"); err != nil {
		return err
	}
	if err := os.Rename(u.exe+".new", u.exe); err != nil {
		return errors.Join(err, os.Rename(u.exe+".old", u.exe))
	}
	u.installed = true
	return nil
}

// Restart avvia il nuovo exe. Se entro 15 s non risponde su pageURL rimette quello vecchio.
// Va chiamato a porte già chiuse.
func (u *updater) Restart(pageURL string) error {
	cmd := exec.Command(u.exe, "-updated")
	err := cmd.Start()
	if err == nil {
		exited := make(chan error, 1)
		go func() { exited <- cmd.Wait() }()
		if err = waitPage(pageURL, exited); err == nil {
			return nil
		}
		cmd.Process.Kill()
		select { // finché è vivo, Windows non lascia cancellare il file
		case <-exited:
		case <-time.After(3 * time.Second):
		}
	}
	err = fmt.Errorf("la nuova versione non parte: %w", err)
	os.Remove(u.exe)
	if rerr := os.Rename(u.exe+".old", u.exe); rerr != nil {
		return errors.Join(err, rerr)
	}
	return errors.Join(err, exec.Command(u.exe, "-updated").Start())
}

func waitPage(url string, exited <-chan error) error {
	client := &http.Client{Timeout: time.Second}
	for deadline := time.Now().Add(15 * time.Second); time.Now().Before(deadline); {
		select {
		case err := <-exited:
			return fmt.Errorf("si è chiusa subito (%v)", err)
		case <-time.After(200 * time.Millisecond):
		}
		if resp, err := client.Get(url); err == nil {
			resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				return nil
			}
		}
	}
	return errors.New("non risponde")
}

func get(ctx context.Context, url string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, "GET", url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "sensei-dashboard")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		return nil, fmt.Errorf("%s: %s", req.URL.Host, resp.Status)
	}
	return resp, nil
}

// newer confronta due versioni "1.2.3". Una versione non valida non è mai più nuova.
func newer(a, b string) bool {
	va, oka := parseVersion(a)
	vb, okb := parseVersion(b)
	if !oka || !okb {
		return false
	}
	for i := range va {
		if va[i] != vb[i] {
			return va[i] > vb[i]
		}
	}
	return false
}

func parseVersion(s string) (v [3]int, ok bool) {
	n, err := fmt.Sscanf(s, "%d.%d.%d", &v[0], &v[1], &v[2])
	return v, err == nil && n == 3 && s == fmt.Sprintf("%d.%d.%d", v[0], v[1], v[2])
}
