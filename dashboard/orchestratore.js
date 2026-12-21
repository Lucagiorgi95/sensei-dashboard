// Tab "Orchestratore". Usa $, set, fmt e clock di app.js e twoClicks di charts.js.
// Ciò che arriva dall'orchestratore entra nella pagina solo come testo, mai come HTML.
// I nomi dei campi che il contratto non fissa sono elencati in mock/orchestratore.mjs.

const MAX_ITEMS = 200; // messaggi ed eventi tenuti in pagina
const MAX_RUNS = 20;
const OPEN = ['planning', 'running', 'waiting_approval']; // run non ancora chiusi
const RETRY_S = [2, 5, 10, 30];

const EXECUTORS = { local: ['L', 'Locale'], cloud: ['C', 'Cloud'], mechanical: ['M', 'Meccanico'], human: ['U', 'Umano'] };
const STEP_STATE = { pending: 'in coda', running: 'in corso', done: 'fatto', failed: 'fallito', waiting: 'in attesa' };
const RUN_STATE = {
  planning: 'prepara il piano', running: 'in corso', waiting_approval: 'aspetta la tua approvazione',
  done: 'completato', failed: 'fallito', cancelled: 'annullato',
};
const CATEGORIES = {
  ip: 'Indirizzi IP', email: 'Email', token: 'Token e chiavi', nomi_cliente: 'Nomi cliente',
  denylist: 'Valori da denylist', strutturati: 'Campi strutturati',
};
const EVENTS = {
  'run.created': 'Run creato', 'plan.created': 'Piano pronto', 'step.started': 'Passo iniziato', 'step.output': 'Output',
  'step.finished': 'Passo finito', 'step.failed': 'Passo fallito', 'filter.applied': 'Filtro applicato',
  'approval.requested': 'Approvazione richiesta', 'approval.resolved': 'Approvazione decisa',
  'chat.message': 'Messaggio', 'session.health': 'Stato delle sessioni',
};

function make(tag, className = '', text = '') {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
}

function duration(ms) {
  if (ms == null) return '';
  if (ms < 1000) return `${fmt(ms)} ms`;
  if (ms < 60000) return `${fmt(ms / 1000, 1)} s`;
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)} min ${s % 60} s`;
}

const announce = (text) => { $('o-live').textContent = text; };

// Aggiunge in fondo a un elenco: toglie i più vecchi e segue la fine solo se ci si era già.
function grow(list, change) {
  const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  change();
  while (list.children.length > MAX_ITEMS) list.firstElementChild.remove();
  if (atEnd) list.scrollTop = list.scrollHeight;
}

/* ---- Preferenze: solo run scelto e zone ripiegate, mai contenuti ---- */

let prefs = { run: 'live', closed: [], clearedUpTo: '' }; // clearedUpTo: data dell'ultimo run nascosto
try { prefs = { ...prefs, ...JSON.parse(localStorage.getItem('orchestratore')) }; } catch { /* si parte dai valori iniziali */ }
function savePrefs() {
  try { localStorage.setItem('orchestratore', JSON.stringify(prefs)); } catch { /* solo per questa visita */ }
}

const zones = [...document.querySelectorAll('details[data-zone]')];
for (const zone of zones) {
  zone.open = !prefs.closed.includes(zone.dataset.zone);
  zone.addEventListener('toggle', () => {
    prefs.closed = zones.filter((z) => !z.open).map((z) => z.dataset.zone);
    savePrefs();
  });
}

/* ---- Collegamento ---- */

async function api(path, body) {
  const resp = await fetch(path, body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!resp.ok) throw new Error(resp.status === 502 ? 'orchestratore non raggiungibile' : `errore ${resp.status}`);
  const text = await resp.text();
  return text ? JSON.parse(text) : null;
}

let active = false; // tab scelto e finestra visibile
let stream = null;
let timer = 0;
let attempt = 0;
let turn = 0; // cambia a ogni collegamento o chiusura: chi aspettava una risposta vecchia la scarta

function sync() {
  const here = location.hash === '#orchestratore';
  $('view-monitor').hidden = here;
  $('view-orch').hidden = !here;
  for (const a of document.querySelectorAll('.tabs a')) {
    if ((a.hash === '#orchestratore') === here) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  const now = here && !document.hidden;
  if (now === active) return;
  active = now;
  if (active) connect();
  else disconnect();
}

function disconnect() {
  turn++;
  clearTimeout(timer);
  stream?.close();
  stream = null;
  for (const li of openReplies.values()) li.classList.add('cut');
  waiting('');
}

async function connect() {
  const mine = ++turn;
  try {
    await loadHealth();
  } catch (err) {
    if (mine === turn) retry(err);
    return;
  }
  if (mine !== turn) return;
  stream = new EventSource('/api/stream');
  stream.onopen = () => {
    attempt = 0;
    $('o-offline').hidden = true;
    $('o-body').hidden = $('o-stats').hidden = $('o-stop').hidden = false;
    refresh();
  };
  stream.onerror = () => retry();
  stream.onmessage = onEvent;
  for (const type of Object.keys(EVENTS)) stream.addEventListener(type, onEvent); // se l'SSE usa "event: <tipo>"
}

function retry(err) {
  disconnect();
  const seconds = RETRY_S[Math.min(attempt++, RETRY_S.length - 1)];
  // fetch fallisce con TypeError solo se non risponde nemmeno questo programma.
  const monitorDown = err instanceof TypeError;
  set('o-offline-title', monitorDown ? 'Monitor non raggiungibile' : 'Orchestratore non raggiungibile');
  $('o-offline-hint').hidden = !monitorDown;
  $('o-start').hidden = monitorDown;
  set('o-retry', `Riprovo da solo tra ${seconds} secondi.`);
  $('o-offline').hidden = false;
  $('o-body').hidden = $('o-stats').hidden = $('o-stop').hidden = true;
  renderHealth({}, false);
  timer = setTimeout(connect, seconds * 1000);
}

$('o-start').addEventListener('click', async () => {
  const button = $('o-start');
  button.disabled = true;
  button.textContent = 'Accensione in corso…';
  set('o-start-error', '');
  try {
    const resp = await fetch('/orchestratore/avvia', { method: 'POST' });
    if (!resp.ok) throw new Error((await resp.text()).trim());
    attempt = 0;
    disconnect();
    if (active) connect();
  } catch (err) {
    set('o-start-error', `Non si è acceso: ${err.message}`);
  }
  button.disabled = false;
  button.textContent = 'Accendi orchestratore';
});

const busy = () => run && OPEN.includes(run.stato);
twoClicks($('o-stop'), () => (busy() ? 'Conferma: interrompe il run' : 'Conferma: spegni'), async () => {
  set('o-notice', '');
  try {
    const resp = await fetch('/orchestratore/spegni', { method: 'POST' });
    if (!resp.ok) throw new Error((await resp.text()).trim());
    retry();
  } catch (err) {
    set('o-notice', `Orchestratore non spento: ${err.message}`);
  }
});

async function loadHealth() {
  renderHealth(await api('/api/health'), true);
}

function renderHealth(h, up) {
  const all = { orch: up, ollama: h.ollama, local: h.sessione_locale, cloud: h.sessione_cloud };
  for (const [name, ok] of Object.entries(all)) {
    $(`o-h-${name}`).dataset.ok = ok ?? '';
    set(`o-h-${name}-text`, ok == null ? 'n/d' : ok ? 'su' : 'giù');
  }
  $('o-h-orch').title = [h.versione && `Versione ${h.versione}`, h.modello_planner && `planner ${h.modello_planner}`].filter(Boolean).join(', ');
}

/* ---- Eventi e lettura dello stato ---- */

let run = null;
let tabella = {}; // segnaposto -> valore vero del run mostrato; solo in memoria, dall'orchestratore su questo PC
let picked = null; // passo scelto con un clic: resta finché non cambia il run
let loading = false;
let stale = false;

function onEvent(msg) {
  const ev = JSON.parse(msg.data);
  if (ev.type === 'chat.message') return chatEvent(ev.data);
  if (ev.type === 'step.output') return appendOutput(ev);
  grow($('o-events'), () => {
    const step = run?.passi.find((p) => p.id === ev.step_id);
    $('o-events').append(make('li', '', [clock(ev.ts), EVENTS[ev.type] ?? ev.type, vero(step?.titolo) || ev.run_id].filter(Boolean).join(' · ')));
  });
  if (ev.type === 'session.health') return loadHealth().catch(showError);
  if (ev.type === 'approval.requested' && ev.run_id !== run?.id) announce('Un altro run aspetta la tua approvazione.');
  refresh();
}

const showError = (err) => set('o-notice', `Aggiornamento non riuscito: ${err.message}`);

// Rilegge lo stato e tocca solo ciò che è cambiato. Gli eventi arrivati durante la lettura ne chiedono un'altra sola.
async function refresh() {
  if (loading) { stale = true; return; }
  loading = true;
  try {
    do {
      stale = false;
      const [runs, stats] = await Promise.all([api('/api/runs'), api('/api/stats')]);
      renderStats(stats);
      // Nascosti solo nella pagina: l'orchestratore li conserva tutti nel suo storico.
      const shown = runs.filter((r) => r.creato > prefs.clearedUpTo || OPEN.includes(r.stato));
      newest = runs[0]?.creato ?? '';
      renderRuns(shown.slice(0, MAX_RUNS));
      const id = prefs.run === 'live' ? shown[0]?.id : prefs.run;
      const next = id ? await api(`/api/runs/${encodeURIComponent(id)}`) : null;
      if (next?.id !== run?.id) picked = null;
      tabella = next ? await valori(next.id) : {};
      run = next;
      renderRun();
    } while (stale);
    set('o-notice', '');
  } catch (err) {
    showError(err);
  } finally {
    loading = false;
  }
}

// Valori veri dietro i segnaposto di un run o di una risposta. Senza (run di prima del riavvio) restano i segnaposto.
async function valori(id) {
  try {
    const resp = await fetch(`/api/valori/${encodeURIComponent(id)}`, { cache: 'no-store' });
    return resp.ok ? (await resp.json()).valori ?? {} : {};
  } catch {
    return {};
  }
}

const SEGNAPOSTO = /<[A-Z][A-Z0-9_]*>/g;
const vero = (text, t = tabella) => (text ?? '').replace(SEGNAPOSTO, (p) => t[p] ?? p);

function renderStats(s) {
  for (const name of Object.keys(EXECUTORS)) set(`o-n-${name}`, fmt(s.passi_per_executor?.[name] ?? 0));
  set('o-n-filter', fmt(total(s.sostituzioni)));
  set('o-n-time', duration(s.tempo_medio_ms) || '–');
}

const total = (counts) => Object.values(counts ?? {}).reduce((a, b) => a + b, 0);

let runsKey = '';
let newest = '';

function renderRuns(runs) {
  if (prefs.run !== 'live' && !runs.some((r) => r.id === prefs.run)) prefs.run = 'live';
  const labels = runs.map((r) => [r.id,
    [r.creato && clock(r.creato), RUN_STATE[r.stato] ?? r.stato, duration(r.durata_ms), r.richiesta_redatta].filter(Boolean).join(' · ')]);
  const key = JSON.stringify(labels);
  if (key !== runsKey) {
    runsKey = key;
    $('o-select').replaceChildren(new Option('Live: segue l\'ultimo run', 'live'), ...labels.map(([id, text]) => new Option(text, id)));
  }
  $('o-select').value = prefs.run;
  $('o-clear').hidden = !runs.some((r) => !OPEN.includes(r.stato));
}

twoClicks($('o-clear'), () => 'Conferma: pulisci', () => {
  prefs.clearedUpTo = newest;
  prefs.run = 'live';
  savePrefs();
  $('o-events').replaceChildren();
  refresh();
});

function choose(id) {
  prefs.run = id;
  savePrefs();
  refresh();
}
$('o-select').addEventListener('change', (e) => choose(e.target.value));

let announced = '';

function renderRun() {
  $('o-empty').hidden = Boolean(run?.passi.length);
  set('o-empty', run ? 'Il piano non è ancora pronto.' : 'Nessun run. Scrivi una richiesta nella chat qui sotto.');
  set('o-run-state', run ? RUN_STATE[run.stato] ?? run.stato : '');
  $('o-run-state').dataset.state = { planning: 'running', running: 'running', waiting_approval: 'waiting', done: 'done', failed: 'failed' }[run?.stato] ?? '';
  fill($('o-request'), run?.richiesta_redatta ?? '', tabella);
  $('o-cancel').hidden = !run || !OPEN.includes(run.stato);
  drawGraph(run?.passi ?? []);
  renderStep();

  const approval = run?.approvazioni?.[0];
  if (approval && approval.id !== announced) {
    announced = approval.id;
    announce(`Serve la tua approvazione: ${vero(run.passi.find((p) => p.id === approval.step_id)?.titolo)}`);
  }
}

// Il run va fissato al primo clic: in modalità Live può cambiare prima della conferma.
let toCancel = '';
twoClicks($('o-cancel'), () => { toCancel = run.id; return 'Conferma: annulla'; }, async () => {
  try {
    await api(`/api/runs/${encodeURIComponent(toCancel)}/cancel`, {});
    refresh();
  } catch (err) {
    set('o-notice', `Run non annullato: ${err.message}`);
  }
});

/* ---- Grafo: una riga per livello di dipendenza ---- */

const NODE = { h: 84, dx: 16, dy: 36, pad: 8, gap: 48, label: 28 }; // gap: spazio del confine, label: righe "Questo PC" e "Cloud"
const nodes = new Map();
let graphKey = '';

const svg = (tag, attrs) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};

function drawGraph(steps) {
  const key = JSON.stringify(steps.map((s) => [s.id, vero(s.titolo), s.executor, s.depends_on]));
  if (key !== graphKey) {
    graphKey = key;
    buildGraph(steps);
  }
  const current = currentStep();
  for (const s of steps) {
    const { button, state } = nodes.get(s.id);
    button.dataset.state = s.stato;
    button.setAttribute('aria-pressed', s === current);
    const text = [STEP_STATE[s.stato] ?? s.stato, duration(s.durata_ms)].filter(Boolean).join(' · ');
    if (state.textContent !== text) state.textContent = text;
  }
}

function buildGraph(steps) {
  nodes.clear();
  const level = new Map(steps.map((s) => [s.id, 0]));
  // Al massimo un giro per passo: un piano con dipendenze circolari non blocca la pagina.
  for (let i = 0; i < steps.length; i++) {
    for (const s of steps) for (const d of s.depends_on ?? []) {
      if (level.has(d)) level.set(s.id, Math.min(steps.length - 1, Math.max(level.get(s.id), level.get(d) + 1)));
    }
  }
  // Due colonne: a sinistra i passi su questo PC, a destra quelli del cloud. Il confine mostra quando un testo esce.
  const sideOf = (s) => (s.executor === 'cloud' ? 1 : 0);
  const split = steps.some((s) => sideOf(s) === 1);
  const count = [new Map(), new Map()]; // per lato: livello -> passi
  for (const s of steps) count[sideOf(s)].set(level.get(s.id), (count[sideOf(s)].get(level.get(s.id)) ?? 0) + 1);
  const most = count.map((m) => Math.max(1, ...m.values()));
  const cols = split ? most[0] + most[1] : most[0];
  const room = $('o-graph').parentElement.clientWidth || 560;
  const w = Math.round(Math.min(320, Math.max(200, (room - NODE.pad * 2 - (split ? NODE.gap : 0) - (cols - (split ? 2 : 1)) * NODE.dx) / cols)));
  const left = most[0] * (w + NODE.dx) - NODE.dx;
  const border = NODE.pad + left + NODE.gap / 2;
  const top = NODE.pad + (split ? NODE.label : 0);
  const used = new Map();
  const place = new Map();
  for (const s of steps) {
    const y = level.get(s.id);
    const key = `${sideOf(s)}:${y}`;
    const k = used.get(key) ?? 0;
    used.set(key, k + 1);
    const x = (sideOf(s) ? border + NODE.gap / 2 : NODE.pad) + k * (w + NODE.dx);
    place.set(s.id, { x, y: top + y * (NODE.h + NODE.dy), row: y });
  }
  const rows = Math.max(0, ...level.values()) + 1;
  const right = Math.max(...[...place.values()].map((p) => p.x + w));
  let width = right + NODE.pad;
  const height = top + rows * (NODE.h + NODE.dy) - NODE.dy + NODE.pad;

  // Una freccia già implicita in un percorso più lungo non si disegna (riduzione transitiva).
  const deps = new Map(steps.map((s) => [s.id, s.depends_on ?? []]));
  const reaches = (from, to, seen = new Set()) =>
    (deps.get(from) ?? []).some((d) => d === to || (!seen.has(d) && seen.add(d) && reaches(d, to, seen)));
  const lines = [];
  const boxes = [];
  for (const s of steps) {
    const to = place.get(s.id);
    for (const d of s.depends_on ?? []) {
      const from = place.get(d);
      if (!from || (s.depends_on ?? []).some((e) => e !== d && reaches(e, d))) continue;
      const [x1, y1, x2, y2] = [from.x + w / 2, from.y + NODE.h, to.x + w / 2, to.y];
      // Se in mezzo c'è un altro passo nella stessa colonna, la freccia gli passa di lato.
      const blocked = [...place.values()].some((p) => p.x === from.x && p.row > from.row && p.row < to.row);
      const bend = blocked ? w * 0.75 : 0;
      if (blocked) width = Math.max(width, from.x + w / 2 + bend * 0.75 + NODE.pad);
      const cross = sideOf(steps.find((x) => x.id === d) ?? s) !== sideOf(s);
      lines.push(svg('path', { d: `M${x1} ${y1}C${x1 + bend} ${y1 + NODE.dy} ${x2 + bend} ${y2 - NODE.dy} ${x2} ${y2}`, class: cross ? 'cross' : '' }));
    }
    const [letter, name] = EXECUTORS[s.executor] ?? ['?', s.executor];
    const button = make('button', 'node');
    button.type = 'button';
    const badge = make('span', 'badge', name);
    badge.dataset.executor = s.executor;
    badge.dataset.letter = letter;
    const state = make('span', 'state');
    button.append(badge, make('span', 'title', vero(s.titolo)), state);
    button.title = vero(s.titolo);
    button.addEventListener('click', () => {
      picked = s.id;
      drawGraph(run.passi);
      renderStep();
    });
    nodes.set(s.id, { button, state });
    const box = svg('foreignObject', { x: to.x, y: to.y, width: w, height: NODE.h });
    box.append(button);
    boxes.push(box);
  }
  const frame = [];
  if (split) {
    const label = (x, text) => Object.assign(svg('text', { x, y: NODE.pad + 14 }), { textContent: text });
    frame.push(svg('rect', { class: 'side', x: border, y: 0, width: Math.max(0, width - border), height, rx: 10 }),
      svg('line', { class: 'border', x1: border, y1: 0, x2: border, y2: height }),
      label(NODE.pad, 'Questo PC'), label(border + NODE.gap / 2, 'Cloud'));
  }
  const graph = $('o-graph');
  graph.setAttribute('width', steps.length ? width : 0);
  graph.setAttribute('height', steps.length ? height : 0);
  graph.replaceChildren(...frame, ...lines, ...boxes);
}

// La larghezza dei passi segue il pannello.
let graphWidth = 0;
new ResizeObserver(([entry]) => {
  const width = Math.round(entry.contentRect.width);
  if (!width || width === graphWidth) return;
  graphWidth = width;
  graphKey = '';
  if (run) drawGraph(run.passi);
}).observe($('o-graph').parentElement);

/* ---- Dettaglio del passo ---- */

// Senza una scelta segue il lavoro: prima ciò che aspetta l'utente, poi ciò che è in corso, poi l'ultimo passo svolto.
function currentStep() {
  const steps = run?.passi ?? [];
  return steps.find((s) => s.id === picked)
    ?? steps.find((s) => s.stato === 'waiting')
    ?? steps.find((s) => s.stato === 'running')
    ?? steps.findLast((s) => s.stato !== 'pending')
    ?? steps[0];
}

// Testo con i valori riservati in evidenza: il valore vero se l'orchestratore lo ha in memoria, se no il segnaposto
// (<GCS_BUCKET>). Se non è cambiato non lo tocca, così resta la selezione.
const filled = new WeakMap();
function fill(el, text, t = {}) {
  const key = `${text}\u0000${Object.keys(t).length}`;
  if (filled.get(el) === key && el.textContent) return;
  filled.set(el, key);
  el.replaceChildren(...text.split(/(<[A-Z][A-Z0-9_]*>)/).map((part, i) => {
    if (!(i % 2)) return part;
    if (!(part in t)) return make('mark', '', part);
    const mark = make('mark', 'real', t[part]);
    mark.title = `Valore riservato, visibile solo su questo PC. Fuori dal PC è ${part}`;
    return mark;
  }));
}

function renderStep() {
  const s = currentStep();
  $('o-step').hidden = !s;
  $('o-step-empty').hidden = Boolean(s);
  if (!s) return;
  set('o-step-title', vero(s.titolo));
  const [letter, name] = EXECUTORS[s.executor] ?? ['?', s.executor];
  $('o-step-badge').dataset.executor = s.executor;
  $('o-step-badge').dataset.letter = letter;
  set('o-step-badge', name);
  $('o-step-state').dataset.state = s.stato;
  set('o-step-state', STEP_STATE[s.stato] ?? s.stato);
  set('o-step-time', duration(s.durata_ms) || '–');
  set('o-step-tokens', s.token_in == null && s.token_out == null ? '–' : `${fmt(s.token_in)} letti, ${fmt(s.token_out)} scritti`);

  // Un passo cloud in coda o bloccato dal filtro non è ancora stato inviato: non va detto il contrario.
  const sent = s.prompt_inviato != null && !['pending', 'waiting'].includes(s.stato);
  $('o-cloud').hidden = s.executor !== 'cloud';
  $('o-cloud').classList.toggle('sent', sent);
  // I valori veri sono solo in questa pagina: al cloud è arrivato il segnaposto, e va detto.
  const covered = (s.prompt_inviato?.match(SEGNAPOSTO) ?? []).some((p) => p in tabella);
  set('o-cloud', !sent ? 'Non ancora inviato al cloud'
    : covered ? 'Inviato al cloud. I valori evidenziati sono arrivati come segnaposto: passa il mouse per vederli'
      : 'Questo è esattamente ciò che è stato inviato al cloud');
  fill($('o-prompt'), s.prompt_inviato || '–', tabella);
  fill($('o-output'), s.output_filtrato || '–', tabella);
  renderFilter(s.filtro ?? {}, run.filtro ?? {});
  renderApproval(run.approvazioni?.find((a) => a.step_id === s.id));
}

function appendOutput(ev) {
  if (loading) { stale = true; return; }
  const s = ev.run_id === run?.id && run.passi.find((p) => p.id === ev.step_id);
  if (!s) return;
  const first = !s.output_filtrato;
  s.output_filtrato = (s.output_filtrato ?? '') + ev.data.testo;
  if (s !== currentStep()) return;
  if (first) $('o-output').textContent = '';
  $('o-output').append(ev.data.testo);
}

let filterKey = '';

function renderFilter(step, all) {
  const key = JSON.stringify([step, all]);
  if (key === filterKey) return;
  filterKey = key;
  const names = [...new Set([...Object.keys(CATEGORIES), ...Object.keys(all)])];
  $('o-filter').replaceChildren(...[...names.map((n) => [CATEGORIES[n] ?? n, step[n] ?? 0, all[n] ?? 0]), ['Totale', total(step), total(all)]].map(([label, a, b]) => {
    const row = make('tr', label === 'Totale' ? 'total' : '');
    const head = make('th', '', label);
    head.scope = 'row';
    row.append(head, make('td', a ? '' : 'zero', fmt(a)), make('td', b ? '' : 'zero', fmt(b)));
    return row;
  }));
}

let approvalKey = '';

// Ricostruito a ogni richiesta diversa: i pulsanti valgono solo per il testo che si sta leggendo.
function renderApproval(a) {
  const key = a ? JSON.stringify(a) : '';
  if (key === approvalKey) return;
  approvalKey = key;
  const box = $('o-approval');
  box.hidden = !a;
  box.replaceChildren();
  if (!a) return;

  const content = make('pre');
  content.id = 'o-approval-text';
  content.tabIndex = 0;
  const approve = make('button', 'btn', 'Approva');
  const reject = make('button', 'btn', 'Rifiuta');
  const buttons = make('div', 'o-buttons');
  buttons.append(approve, reject);
  box.append(make('h3', '', 'Serve la tua approvazione'), make('p', 'muted', a.motivo ?? ''), content, buttons);
  fill(content, a.contenuto ?? '', tabella);

  const decide = async (decision) => {
    approve.disabled = reject.disabled = true;
    try {
      await api(`/api/approvals/${encodeURIComponent(a.id)}`, { decision });
      refresh();
    } catch (err) {
      approve.disabled = reject.disabled = false;
      set('o-notice', `Decisione non inviata: ${err.message}`);
    }
  };
  // Un doppio clic o Invio tenuto premuto non valgono come conferma.
  approve.addEventListener('click', (e) => { if (e.detail > 1) e.stopImmediatePropagation(); });
  approve.addEventListener('keydown', (e) => { if (e.repeat) e.preventDefault(); });
  twoClicks(approve, () => 'Conferma: approva', () => decide('approve'));
  reject.addEventListener('click', () => decide('reject'));
}

/* ---- Chat ---- */

const openReplies = new Map(); // risposte ancora in arrivo: message_id -> <li>
let conversation;
let sending = false;

function addMessage(who, text) {
  const li = make('li', who === 'Tu' ? 'mine' : '');
  const p = make('p');
  fill(p, text);
  li.append(make('b', '', who), p);
  grow($('o-log'), () => $('o-log').append(li));
  return li;
}

// Riga sotto la chat: cosa si aspetta e da quanti secondi. Si legge, non si annuncia ogni secondo.
let waitText = '';
let waitSince = 0;
let waitTimer = 0;
function waiting(text) {
  waitText = text;
  if (!text) {
    clearInterval(waitTimer);
    waitTimer = waitSince = 0;
    $('o-wait').hidden = true;
    return;
  }
  if (!waitSince) {
    waitSince = Date.now();
    waitTimer = setInterval(showWait, 1000);
  }
  showWait();
}
function showWait() {
  $('o-wait').hidden = false;
  set('o-wait', `${waitText}… ${Math.round((Date.now() - waitSince) / 1000)} s`);
}

let expecting = false; // inviato un messaggio, risposta non ancora finita

function chatEvent(d) {
  if (d.role === 'user') return; // già in pagina
  if (d.fine) {
    expecting = false;
    waiting('');
  } else if (d.attesa) waiting(d.attesa);
  else if (d.delta) waiting('Sta scrivendo');
  let li = openReplies.get(d.message_id);
  if (!li) openReplies.set(d.message_id, li = addMessage('Orchestratore', ''));
  grow($('o-log'), () => {
    if (d.testo != null) fill(li.lastElementChild, d.testo);
    else li.lastElementChild.append(d.delta ?? '');
  });
  if (d.fine) {
    openReplies.delete(d.message_id);
    li.classList.remove('cut');
    announce(`Orchestratore: ${li.lastElementChild.textContent}`);
    if (/<[A-Z][A-Z0-9_]*>/.test(d.testo ?? "")) valori(d.message_id).then((t) => fill(li.lastElementChild, d.testo, t));
  }
}

function hint(text) {
  set('o-hint', text);
  $('o-input').setAttribute('aria-invalid', Boolean(text));
}

async function send(message) {
  if (sending) return false;
  if (!message.trim()) {
    hint('Scrivi un messaggio prima di inviare.');
    return false;
  }
  hint('');
  sending = $('o-send').disabled = true;
  const mine = addMessage('Tu', message); // subito: la risposta può arrivare prima della fine della POST
  $('o-log').scrollTop = $('o-log').scrollHeight;
  expecting = true;
  waiting('Capisco la richiesta');
  try {
    const reply = await api('/api/chat', { conversation_id: conversation, message });
    conversation = reply.conversation_id ?? conversation;
    if (reply.run_id || reply.risposta) {
      expecting = false;
      waiting('');
    } else if (expecting && waitText === 'Capisco la richiesta') waiting('Preparo la risposta');
    if (reply.risposta) {
      addMessage('Orchestratore', reply.risposta);
      announce(`Orchestratore: ${reply.risposta}`);
    }
    if (reply.run_id) choose('live');
    return true;
  } catch (err) {
    mine.remove();
    expecting = false;
    waiting('');
    hint(`Messaggio non inviato: ${err.message}`);
    return false;
  } finally {
    sending = $('o-send').disabled = false;
  }
}

$('o-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('o-input');
  const text = input.value;
  if (await send(text) && input.value === text) input.value = ''; // nel frattempo si può aver scritto altro
});
$('o-input').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  $('o-form').requestSubmit();
});
$('o-input').addEventListener('input', () => hint(''));
for (const chip of document.querySelectorAll('.o-chips button')) chip.addEventListener('click', () => send(chip.textContent));

window.addEventListener('hashchange', sync);
document.addEventListener('visibilitychange', sync);
sync();
