# SPEC — sensei-dashboard (riferimento per l'utente)

> Il modello NON deve leggere questo file: tutto ciò che serve a ogni compito è in `tasks/Txx.md`.

## Obiettivo
Dashboard locale per Ollama usato da Claude Code, con consumo minimo di RAM, VRAM e CPU.

## Architettura
- Un solo binario Go, solo libreria standard. Ascolta solo su 127.0.0.1.
- Proxy 11435 → Ollama 11434: trasparente, streaming immediato, nessun timeout; misura
  ogni richiesta (token, TTFT, prefill t/s, decode t/s). Non deve mai rompere Claude Code.
- Dashboard 8090: file statici incorporati (`index.html`, `style.css`, `app.js`, `charts.js`,
  vanilla, niente CDN), `/events` (SSE, uno Snapshot al secondo), `/unload`.
- Campionamento hardware (PDH) e polling di `/api/ps` solo con la dashboard aperta.
- Memoria limitata: `SetMemoryLimit(32 MiB)`, storici in ring buffer fissi
  (120 campioni, 50 richieste). Obiettivo: < 25 MB di RAM, ~0% CPU a dashboard chiusa.

## Perché il lavoro è diviso così
- Il modello locale (Qwen3.5 9B) parte da ~25k token di istruzioni di Claude Code e
  diventa troppo lento oltre ~45k: ogni compito sta in una sessione corta.
- File piccoli e test con dati finti (`testdata/`): il modello verifica da solo senza
  rileggere tutto il progetto.
- `types.go` è il contratto tra backend e interfaccia: chi lavora sul JS non deve
  leggere il Go, gli basta `testdata/snapshot.json`.
- Le parti più difficili (chiamate PDH e memoria di Windows) sono già scritte e compilate.

## Mappa dei file (a fine progetto)
main.go · proxy.go · meter.go · ring.go · state.go · ollama.go · server.go ·
hw_windows.go · pdh_windows.go · mem_windows.go · types.go · *_test.go ·
dashboard/index.html · dashboard/style.css · dashboard/app.js · dashboard/charts.js · testdata/
