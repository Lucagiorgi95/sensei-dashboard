package main

import (
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestNewer(t *testing.T) {
	for _, c := range []struct {
		a, b string
		want bool
	}{
		{"1.2.0", "1.1.9", true}, {"1.10.0", "1.9.0", true}, {"2.0.0", "1.9.9", true},
		{"1.1.0", "1.1.0", false}, {"1.0.9", "1.1.0", false},
		{"", "1.1.0", false}, {"1.2", "1.1.0", false}, {"9.0.0-beta", "1.1.0", false},
	} {
		if got := newer(c.a, c.b); got != c.want {
			t.Errorf("newer(%q, %q) = %v", c.a, c.b, got)
		}
	}
}

func TestUpdater(t *testing.T) {
	const body = "nuovo exe"
	good := fmt.Sprintf("sha256:%x", sha256.Sum256([]byte(body)))
	for _, c := range []struct {
		name, tag, digest string
		ready, fails      bool
	}{
		{"nuova", "v99.0.0", good, true, false},
		{"uguale", "v" + version, good, false, false},
		{"più vecchia", "v0.0.1", good, false, false},
		{"impronta sbagliata", "v99.0.0", "sha256:00", false, true},
		{"senza impronta", "v99.0.0", "", false, true},
	} {
		t.Run(c.name, func(t *testing.T) {
			mux := http.NewServeMux()
			ts := httptest.NewServer(mux)
			defer ts.Close()
			mux.HandleFunc("/latest", func(w http.ResponseWriter, r *http.Request) {
				fmt.Fprintf(w, `{"tag_name":%q,"assets":[{"name":"altro.txt"},{"name":%q,"browser_download_url":"%s/exe","digest":%q}]}`,
					c.tag, assetName, ts.URL, c.digest)
			})
			mux.HandleFunc("/exe", func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, body) })

			exe := filepath.Join(t.TempDir(), assetName)
			os.WriteFile(exe, []byte("vecchio exe"), 0o755)
			u := newUpdater(ts.URL+"/latest", exe)
			if err := u.Check(context.Background()); (err != nil) != c.fails {
				t.Fatalf("Check: %v", err)
			}
			if got := u.Info(); (got.Ready != "") != c.ready || (got.Error != "") != c.fails {
				t.Fatalf("info %+v", got)
			}
			if err := u.Install(); (err == nil) != c.ready {
				t.Fatalf("Install: %v", err)
			}
			want, old := "vecchio exe", ""
			if c.ready {
				want, old = body, "vecchio exe"
			}
			if b, _ := os.ReadFile(exe); string(b) != want {
				t.Fatalf("exe = %q", b)
			}
			if b, _ := os.ReadFile(exe + ".old"); string(b) != old {
				t.Fatalf("exe.old = %q", b)
			}
			if _, err := os.Stat(exe + ".new"); err == nil {
				t.Fatal("resta il file .new")
			}
		})
	}
}
