# sensei-dashboard

Proxy trasparente e dashboard leggera per monitorare Ollama (usato da Claude Code) su Windows.
Un solo eseguibile Go, senza dipendenze esterne, raggiungibile solo da questo PC.

## Porte
- Proxy: http://127.0.0.1:11435 → Ollama 11434
- Dashboard: http://127.0.0.1:8090

Nella dashboard compaiono solo le richieste che passano dal proxy (`/v1/messages`, `/api/chat`,
`/api/generate`).

Temperature, consumo, ventole, frequenza e tensione della GPU arrivano dalla libreria del driver AMD
(`atiadlxx.dll`, sola lettura). Il consumo è quello del chip, non dell'intera scheda. La RX 6700 non fornisce la
temperatura della memoria ("n/d"). Senza driver AMD questi riquadri non compaiono.

## Tab Orchestratore
Mostra piano, passi, ciò che è stato inviato al cloud, approvazioni e chat dell'orchestratore, che è un programma separato
(porta 8765). Il pulsante "Accendi orchestratore" lo avvia senza finestra da `Desktop\Progetti\ACN\orchestratore` nella cartella
dell'utente, ovunque sia l'exe (si cambia con `ORCHESTRATORE_DIR`); "Spegni orchestratore" (o "Spegni") chiude quello acceso così.
"Pulisci elenco" nasconde i run chiusi solo nella pagina (nel browser): l'orchestratore li tiene nel suo storico.
L'orchestratore acceso dal pulsante parla con Qwen attraverso il proxy (11435): le sue richieste compaiono nel Monitor. La pagina parla solo con la dashboard, che inoltra `/api/` a
`ORCHESTRATORE_URL` (predefinito `http://127.0.0.1:8765`; sono ammessi solo indirizzi `http://127.0.0.1`).

Per provarlo senza orchestratore serve Node: `node mock/orchestratore.mjs` avvia dati finti sulla stessa porta.
In cima a quel file ci sono i nomi dei campi che completano il contratto: l'orchestratore vero deve usare gli stessi.
Prova automatica in Edge, con la dashboard accesa e il mock spento: `node mock/prova.mjs`.

## Build e avvio
```powershell
Stop-Process -Name Sensei -ErrorAction SilentlyContinue   # Windows blocca l'exe in uso
go build -ldflags="-s -w -H=windowsgui" -o Sensei.exe .
.\Sensei.exe
```
Parte senza finestra e apre la dashboard nel browser predefinito. Se è già in esecuzione, riavviarlo apre solo
la pagina. Per spegnerlo usa il pulsante "Spegni" della dashboard (due clic): ferma monitor e
proxy, interrompe le risposte in corso e lascia acceso Ollama. La prima riga serve solo prima di ricompilare.
Se non parte, controlla che le due porte siano
libere. Per vedere i messaggi d'errore: `go run .`

L'icona dell'exe è `icon.ico`; `go build` la prende da `icon_windows_amd64.syso`. Se la cambi, rigenera il secondo:
`go run github.com/akavel/rsrc@v0.10.2 -ico icon.ico -arch amd64 -o icon_windows_amd64.syso`

Test: `go test .` · Prova dei contatori hardware: `go run . -hwtest`

## Aggiornamenti automatici
All'avvio e poi ogni 6 ore l'app chiede a GitHub (`api.github.com`) qual è l'ultima release: è l'unico
collegamento a internet, e non invia dati. Se ce n'è una più nuova la scarica e ne verifica lo SHA-256.
- Nessuna richiesta nella sessione: si installa e si riavvia da sola.
- Altrimenti compare il pulsante "Aggiorna alla …", perché il riavvio svuota lo storico.
- "Controlla aggiornamenti", in alto, cerca subito senza aspettare le 6 ore. Non installa: se trova una versione, il pulsante diventa "Aggiorna alla …".
- I file della pagina sono serviti con `Cache-Control: no-cache`: dopo un aggiornamento il browser non tiene la versione vecchia.
- Se la nuova versione non parte, torna da sola quella precedente.

Le release allegano l'exe due volte, come `Sensei.exe` e come `sensei-dashboard.exe` (il nome fino alla 1.4.1), così anche
le copie vecchie si aggiornano. L'aggiornamento non cambia il nome del file: una copia vecchia va rinominata a mano, a programma spento.

Per disattivarli avvia l'exe con `-no-update` (nel collegamento: `$s.Arguments = "-no-update"`).

## Pubblicare una release
Un tag `v*` fa partire `.github/workflows/release.yml`: test, build e release con l'exe allegato.
Prima aggiorna `version` in `main.go`: se non coincide con il tag, la release si ferma.
```powershell
git tag v1.5.6
git push origin v1.5.6
```

## Avvio automatico all'accesso
Crea un collegamento nella cartella Esecuzione automatica (non servono diritti di amministratore):
```powershell
$s = (New-Object -ComObject WScript.Shell).CreateShortcut("$([Environment]::GetFolderPath('Startup'))\sensei-dashboard.lnk")
$s.TargetPath = "C:\Users\lucag\Desktop\Progetti\sensei-dashboard\Sensei.exe"
$s.Save()
```
Per toglierlo:
```powershell
Remove-Item "$([Environment]::GetFolderPath('Startup'))\sensei-dashboard.lnk"
```

## Claude Code attraverso il proxy
Imposta la variabile nella finestra da cui avvii Claude Code, prima di avviarlo:
```powershell
$env:ANTHROPIC_BASE_URL="http://127.0.0.1:11435"   # con il monitor acceso
$env:ANTHROPIC_BASE_URL="http://127.0.0.1:11434"   # per tornare indietro, o se il monitor è spento
```
Con 11435 impostato e il monitor spento, Claude Code non raggiunge Ollama.

## Consumi misurati (18/12/2026)
| | RAM (working set) | CPU in 60 s |
|---|---|---|
| Dashboard chiusa | 17–21 MB | 0,004 s |
| Dashboard aperta | 21,5 MB (24,7 MB dopo un controllo aggiornamenti, v1.2.0) | 0,11 s |
| Aperta con i sensori della GPU (20/12/2026) | 24,1–24,4 MB | 0,15–0,21 s |

La CPU è ricavata dai cicli del processo. Con la dashboard chiusa non viene campionato nulla.
