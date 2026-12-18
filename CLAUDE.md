# Regole per questo progetto (sensei-dashboard)

## Come si lavora: UN compito per sessione
1. Leggi `PROGRESS.md` (è corto): trovi il compito attuale, es. `T03`.
2. Leggi SOLO `tasks/T03.md` e i file che quella scheda elenca in "Leggi".
   Non leggere altre schede, non esplorare il progetto, non leggere SPEC.md.
3. Scrivi solo i file elencati in "Scrivi", entro le righe indicate.
4. Esegui la "Verifica". Se fallisce, correggi e riprova.
5. Quando la verifica passa: aggiorna `PROGRESS.md` e scrivi all'utente
   "Compito Txx completato: fai /clear e poi scrivi: continua".
6. Se dopo 3 tentativi la verifica fallisce ancora: scrivi il problema in
   `PROGRESS.md` sotto "Bloccato" e fermati.

## Perché (contesto limitato)
- Il modello locale ha 131k token nominali, ma la sessione parte già da ~25k
  (istruzioni di Claude Code) e oltre ~40-50k ogni rilettura completa supera
  i 5 minuti e la richiesta fallisce. Ogni compito è pensato per stare sotto ~45k.
- Leggi i file a pezzi (offset/limit) o con grep quando ti serve solo una parte.
- Mai leggere i log di Ollama interi: al massimo le ultime 50 righe.

## Sistema
- Windows 10. Lo strumento Bash è Git Bash: per taskkill usa `//IM` e `//F`.
- Lavora SOLO in questa cartella, con percorsi relativi. Codice Go nella radice.
- Niente graffe `{a,b}`, niente variabili d'ambiente nei percorsi (`%USERPROFILE%`, `$env:`, `~`).
- Prima di ricompilare, ferma l'exe se è in esecuzione (Windows blocca il file).
- La tua sessione resta su Ollama 11434: non farla MAI passare dal proxy 11435.

## File da non modificare
- `types.go` (contratto dati condiviso), `pdh_windows.go`, `mem_windows.go`
  (già pronti e compilati), `testdata/*`.

## Onestà sullo stato
Segna ✅ in `PROGRESS.md` solo dopo che la verifica è passata davvero.
