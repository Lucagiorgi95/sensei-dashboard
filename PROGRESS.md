# PROGRESS — sensei-dashboard

**PROGETTO FINITO**: tutti i compiti sono completati (18/12/2026).

| Compito | Cosa | Stato |
|---|---|---|
| T00 | Preparazione ambiente (Go, Node) | ✅ |
| T01 | Scheletro main.go (due server, embed) | ✅ |
| T02 | Proxy puro + test | ✅ |
| T03 | Ring buffer + test | ✅ |
| T04 | Metriche /v1/messages + test | ✅ |
| T05 | Metriche /api/chat e /api/generate + test | ✅ |
| T06 | Monitor: stato e statistiche + test | ✅ |
| T07 | Polling Ollama, /events, /unload | ✅ |
| T08 | GPU via PDH, flag -hwtest | ✅ |
| T09 | CPU, RAM, campionamento solo con client | ✅ |
| T10 | HTML + CSS | ✅ |
| T11 | app.js: valori e stato | ✅ |
| T12 | charts.js: grafici, tabella, pulsanti | ✅ |
| T13 | Prova reale e misure di consumo | ✅ |
| T14 | Build finale e avvio automatico | ✅ |

## Già pronto (preparato e compilato per Windows il 18/12)
- `types.go`: contratto dati (Snapshot e costanti). Non modificarlo.
- `pdh_windows.go`: chiamate PDH (contatori GPU/CPU) con la sola libreria standard. Non modificarlo.
- `mem_windows.go`: `ramMB()`. Non modificarlo.
- `testdata/`: stream di esempio Anthropic e Ollama, `snapshot.json` di esempio.
- `main.go`: due `http.Server` (proxy su 11435, dashboard su 8090), `embed.FS` per `dashboard/`,
  flag `-hwtest`, `ReadHeaderTimeout: 10s` su entrambi i server.
- `proxy.go`: `newProxy(target, obs)` con `httputil.NewSingleHostReverseProxy` e `FlushInterval = -1`.
- `meter.go`: `meterBody`, avvolge il body delle risposte di generazione e avvisa il Monitor.
- `proxy_test.go`: 5 test (`GetVersion`, `PostBody`, `404`, `Streaming`, `UpstreamDown`) tutti verdi.
- Nessuna dipendenza esterna: solo la libreria standard di Go.

## Note dai compiti
- **T00**: verificato Go 1.27.5 e Node 22.23.0; `go vet .` e `go build` completano senza errori.
- **T01**: `main.go` compilato con `//go:embed dashboard`, due `ServeMux`
  (`dashMux` e `proxyMux`), due `http.Server`, flag `-hwtest`, proxy in goroutine, dashboard in main.
  `debug.SetMemoryLimit(32<<20)` aggiunto durante T07.
- **T02**: `proxy.go` e `proxy_test.go` verdi. Proxy inoltra tutto (inclusi 404), flush immediato,
  `ErrorHandler` 502. Test: GET `/api/version` (body esatto), POST con body,
  404 upstream → 404 client, streaming: primo byte in <200ms.
- **T03**: `ring.go` (`NewRing`, `Push`, `Items`, `Last`, `Len`, con mutex) e `ring_test.go` verdi.
  `Items()` restituisce una copia mai nil (JSON `[]`, non `null`). `NewRing(n)` richiede n > 0.
- **T04**: `proxy.go` riscritto (il tentativo precedente non compilava, aveva un timeout di 5 minuti e
  teneva in memoria le risposte). Sono misurate solo `/v1/messages`, `/api/chat`, `/api/generate`
  (`isGeneration`): il 404 normale di `count_tokens` non deve dare stato "error".
- **T05**: PromptTok è il prompt TOTALE, cache compresa. Verificato su Ollama 0.40.24: in `/v1/messages`
  i valori veri arrivano in `message_delta` e `input_tokens` ESCLUDE la cache; nelle API native
  `prompt_eval_count` la COMPRENDE (`prompt_eval_cached_count`). Il "thinking" conta come primo token.
- **T06**: `state.go`. Il proxy parla con il Monitor tramite l'interfaccia `requestObserver`.
- **T07**: `ollama.go`, `server.go`, `server_test.go`. Due cicli separati (modello 2 s, hardware 1 s),
  fermi con 0 client. `/unload` rifiuta le richieste da altri siti.
- **T08/T09**: `hw_windows.go`. La memoria condivisa è quella della scheda con più VRAM usata.
  Valori plausibili con `-hwtest` (VRAM 1,6 GB a vuoto, 8,5-8,9 GB con il modello; GPU 93% mentre genera).
  Non confrontati a occhio con Gestione attività.
- **T10-T12**: dashboard provata in Edge headless con dati finti e reali: stati, grafici, tabella, tema,
  scaricamento del modello, "offline". Nessun errore JS.
- **T13**: decode ~46 t/s, prefill ~530 t/s (1697 token senza cache). Consumi dell'exe finale:
  chiusa 17-21 MB e 0,004 s CPU/min; aperta 21,5 MB e 0,11 s CPU/min (cicli del processo, perché
  `Get-Process` segnava 0). Obiettivi (< 25 MB, < 1 s/min) raggiunti.
  Con il modello caricato la memoria condivisa è ~1,0 GB: la soglia dell'avviso, prima 512 MB
  e quindi sempre rossa, è ora 1,5 GB (`SHARED_HIGH_MB` in `app.js`; dalla 1.3.0).
- **T14**: README aggiornato. Avvio automatico con collegamento in Esecuzione automatica invece di
  `schtasks` (virgolette non valide in PowerShell, diritti di amministratore, arresto dopo 72 ore).
- **Revisione grafica (18/12)**: `dashboard/` riscritta, tutta in italiano. In alto attività, velocità e
  contesto per richiesta (cache / da leggere); poi hardware con scale fisse; poi tabella e medie.
  Provata in Edge headless con dati finti: 5 stati, due temi, 480-1440 px, tooltip, conferma a due clic, offline.
- **Versione 1.1.0 (18/12)**: pulsante "Spegni" (`POST /quit`, due clic, solo dalla stessa origine) e `GET /version`.
  Provato con l'exe vero in Edge: il processo esce con codice 0 e la pagina si ricollega al riavvio.
- **Versione 1.2.0 (18/12)**: aggiornamento automatico da GitHub (`updater.go`, `POST /update`, evento "update" in
  `/events`; sostituisce `GET /version`). Provato con exe veri: da solo, con il pulsante, ripristino se non parte.
- **Sensori della scheda video (20/12)**: `adl_windows.go` legge il driver AMD (ADL). I dati viaggiano nell'evento "gpu"
  di `/events`, così `types.go` non cambia. La RX 6700 non fornisce temperatura di memoria e VRM (verificato con
  l'elenco dei sensori del driver). Provato con l'exe vero: a riposo 43 °C, 8 W, ventole ferme; mentre genera
  70 °C (75 nel punto più caldo), 150 W, 1.400 giri/min. Pagina aperta: ~24 MB, 0,15-0,21 s CPU/min
  (prima, con lo stesso metodo: ~20,5 MB, 0,13-0,15 s). A pagina chiusa non rimisurato.
- **Versione 1.3.0 (20/12), grafica a pannello di strumenti**: nero, verde e rosso (scartate dall'utente la versione tutta rosso e oro
  e quella con l'oro sulla base blu). Schede staccate, indicatori a celle (`meter` in `charts.js`), alone del riquadro
  attività secondo lo stato, CPU e RAM accanto alla tabella. `theme.js`: interruttore 3D con luna e sole a particelle,
  disegnato solo durante il passaggio (0,85 s); rispetta "riduci animazioni". Provata in Edge headless con dati finti:
  scrittura, errore, avvisi, senza modello, offline; due temi, 480-1440 px.
- **Versione 1.3.1 (20/12)**: il pulsante "Scarica modello" ora si chiama "Libera VRAM" (sembrava un download);
  tema chiaro predefinito.
- **Versione 1.4.0 (20/12)**: all'avvio si apre la dashboard nel browser predefinito (`browser.go`); se il programma è già
  in esecuzione, riavviarlo apre solo la pagina. Dopo un aggiornamento non si apre una seconda scheda.
- **Versione 1.4.1 (20/12)**: icona dell'exe con il sigillo della testata (`icon.ico`, `icon_windows_amd64.syso`).
  Sotto i 48 px c'è solo 先, come nella scheda del browser: con due caratteri non si leggerebbe.
- **Versione 1.4.2 (20/12)**: l'exe si chiama `Sensei.exe`. La release allega anche `sensei-dashboard.exe` (stesso file),
  che è il nome cercato dalle versioni fino alla 1.4.1.
- **Rifinitura grafica (21/12, versione 1.5.0)**: verde solo per velocità, token da leggere, celle e stato attivo;
  andamenti in grigio; in tabella risaltano solo errori e richieste lente. Icone Lucide come maschere in `style.css`.
  Provata in Edge headless con dati finti: 5 stati, due temi, 500-1440 px. Provata anche con l'exe vero e Ollama (in scrittura e pronto).
- **Tab Orchestratore (21/12, versione 1.5.0)**: `orchestratore.go` (inoltro di `/api/`), `dashboard/orchestratore.js`,
  `mock/`. Provato in Edge headless con il mock e in Chrome headless con l'orchestratore vero (21/12). I campi elencati in
  `mock/orchestratore.mjs` sono confermati dall'utente (21/12): deve rispettarli. Pagina con 200 eventi: 61 MB (35 MB con il solo Monitor), heap JS 1,2 MB.
- **Pulsante "Accendi orchestratore" (21/12, versione 1.5.0)**: `POST /orchestratore/avvia` in `orchestratore.go`.
  Provato in Chrome headless con l'orchestratore vero: accensione in ~4 s, run fino all'approvazione, "Spegni" chiude entrambi.
- **Versione 1.5.1 (21/12)**: l'orchestratore si cerca in `Desktop\Progetti\ACN\orchestratore` della cartella utente.
  Prima era `..\ACN` rispetto all'exe, che non funzionava con l'exe sul Desktop.
- **Versione 1.5.2 (21/12)**: pulsante "Spegni orchestratore" nel tab (solo per quello acceso da Sensei). L'orchestratore
  acceso dal pulsante riceve `ORCHESTRATORE_OLLAMA_URL=http://127.0.0.1:11435`: piano e sessione locale passano dal proxy e
  compaiono nel Monitor. Provato con l'orchestratore vero: 1 richiesta `/api/chat` e 3 `/v1/messages` misurate.
- **Versione 1.5.3 (21/12)**: pulsante "Pulisci elenco" accanto ai run. Nasconde i run chiusi fino a quel momento (data
  salvata nel browser); non cancella nulla nell'orchestratore e non nasconde i run in corso. Provato in Chrome headless.
  Pulsante rapido "Chiedi al cloud" nella chat: manda il testo all'orchestratore, che gira al cloud l'ultima domanda generale.
  Rifinitura del tab (unslop, 21/12): due colonne "Questo PC" e "Cloud" nel grafo con le frecce che attraversano il confine
  in azzurro; segnaposto come omissis tratteggiati, uguali in richiesta, prompt, output, approvazioni e chat; bordi dei passi
  neutri (lo stato è nell'icona); "Spegni" accanto allo stato dell'orchestratore; zeri del filtro smorzati. Provata in Chrome
  headless con il mock: chiaro, scuro, 900 px.
  Riga di attesa sotto la chat ("Capisco la richiesta… 2 s"): la fase arriva dal campo facoltativo `attesa` di `chat.message`.
- **Versione 1.5.4 (21/12)**: il tab mostra i valori veri al posto dei segnaposto, presi da `GET /api/valori/<id>`
  dell'orchestratore (solo stessa origine, tabella solo in memoria; senza, restano i segnaposto). Sotto il prompt una nota dice
  che al cloud sono arrivati i segnaposto, visibili passando il mouse sul valore. Il grafo non disegna le frecce già implicite
  in un percorso più lungo (con il passo "Verifica i file scritti" il piano resta una catena). Provato in Chrome headless con
  l'orchestratore in modalità finta.
- Più schede e più modelli: non gestiti, rimandato dall'utente (20/12).

## Bloccato
(vuoto)

## Ambiente
- Windows 10 Pro 19045. GPU AMD RX 6700 10 GB, backend Vulkan. RAM 16 GB.
- Ollama 0.40.23 su http://127.0.0.1:11434, avviato con `ollama serve` (log: `server-cli.log`).
- Modello qwen3.5:9b-cc, num_ctx 131072, flash attention + cache q8_0 (~7,3 GB di VRAM).
- Claude Code usa `/v1/messages?beta=true`; `/v1/messages/count_tokens` risponde 404 (normale).
- **Versione 1.5.5 (22/12)**: barra in alto del tab Orchestratore allineata: ogni voce è alta quanto il pulsante
  "Spegni" e centrata, così i contatori non stanno più 4 px sopra gli indicatori quando la finestra è larga, e "Spegni"
  usa la stessa dimensione di testo delle altre scritte. "Passi locali" diventa "Passi: locali", così i quattro
  contatori dei passi si leggono come un gruppo. Misurato in Chrome headless a 900, 1280, 1700 e 2100 px.
- **Versione 1.5.6 (22/12)**: pulsante "Controlla aggiornamenti" sempre in alto (con gli aggiornamenti attivi):
  `POST /update/check` cerca subito su GitHub, senza installare; se trova una versione il pulsante diventa
  "Aggiorna alla …" (due clic). Un controllo alla volta, così due download non scrivono lo stesso `.new`.
  I file della pagina hanno `Cache-Control: no-cache`: prima, dopo l'aggiornamento alla 1.5.5 il browser
  poteva tenere il CSS vecchio. Provato in Chrome headless con un server finto (nessuna novità, versione trovata, conferma).
