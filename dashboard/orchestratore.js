// Tab "Orchestratore". Usa $, set, fmt e clock di app.js e twoClicks di charts.js.
// Ciò che arriva dall'orchestratore entra nella pagina solo come testo, mai come HTML.
// I nomi dei campi che il contratto non fissa sono elencati in mock/orchestratore.mjs.

const MAX_ITEMS = 200; // messaggi ed eventi tenuti in pagina
const MAX_RUNS = 20;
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

let prefs = { run: 'live', closed: [] };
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

const busy = () => run && ['planning', 'running', 'waiting_approval'].includes(run.stato);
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
let picked = null; // passo scelto con un clic: resta finché non cambia il run
let loading = false;
let stale = false;

function onEvent(msg) {
  const ev = JSON.parse(msg.data);
  if (ev.type === 'chat.message') return chatEvent(ev.data);
  if (ev.type === 'step.output') return appendOutput(ev);
  grow($('o-events'), () => {
    const step = run?.passi.find((p) => p.id === ev.step_id);
    $('o-events').append(make('li', '', [clock(ev.ts), EVENTS[ev.type] ?? ev.type, step?.titolo ?? ev.run_id].filter(Boolean).join(' · ')));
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
      renderRuns(runs.slice(0, MAX_RUNS));
      const id = prefs.run === 'live' ? runs[0]?.id : prefs.run;
      const next = id ? await api(`/api/runs/${encodeURIComponent(id)}`) : null;
      if (next?.id !== run?.id) picked = null;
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

function renderStats(s) {
  for (const name of Object.keys(EXECUTORS)) set(`o-n-${name}`, fmt(s.passi_per_executor?.[name] ?? 0));
  set('o-n-filter', fmt(total(s.sostituzioni)));
  set('o-n-time', duration(s.tempo_medio_ms) || '–');
}

const total = (counts) => Object.values(counts ?? {}).reduce((a, b) => a + b, 0);

let runsKey = '';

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
}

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
  set('o-request', run?.richiesta_redatta ?? '');
  $('o-cancel').hidden = !run || !['planning', 'running', 'waiting_approval'].includes(run.stato);
  drawGraph(run?.passi ?? []);
  renderStep();

  const approval = run?.approvazioni?.[0];
  if (approval && approval.id !== announced) {
    announced = approval.id;
    announce(`Serve la tua approvazione: ${run.passi.find((p) => p.id === approval.step_id)?.titolo ?? ''}`);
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

const NODE = { w: 264, h: 84, dx: 24, dy: 36, pad: 6 };
const nodes = new Map();
let graphKey = '';

const svg = (tag, attrs) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};

function drawGraph(steps) {
  const key = JSON.stringify(steps.map((s) => [s.id, s.titolo, s.executor, s.depends_on]));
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
  const rows = [];
  const place = new Map();
  for (const s of steps) {
    const y = level.get(s.id);
    rows[y] = (rows[y] ?? 0) + 1;
    place.set(s.id, { x: NODE.pad + (rows[y] - 1) * (NODE.w + NODE.dx), y: NODE.pad + y * (NODE.h + NODE.dy), row: y });
  }

  const lines = [];
  const boxes = [];
  for (const s of steps) {
    const to = place.get(s.id);
    for (const d of s.depends_on ?? []) {
      const from = place.get(d);
      if (!from) continue;
      const [x1, y1, x2, y2] = [from.x + NODE.w / 2, from.y + NODE.h, to.x + NODE.w / 2, to.y];
      // Se salta un livello passa di lato, altrimenti sparirebbe dietro i nodi in mezzo.
      const side = to.row - from.row > 1 ? NODE.w * 0.75 : 0;
      lines.push(svg('path', { d: `M${x1} ${y1}C${x1 + side} ${y1 + NODE.dy} ${x2 + side} ${y2 - NODE.dy} ${x2} ${y2}` }));
    }
    const [letter, name] = EXECUTORS[s.executor] ?? ['?', s.executor];
    const button = make('button', 'node');
    button.type = 'button';
    const badge = make('span', 'badge', name);
    badge.dataset.executor = s.executor;
    badge.dataset.letter = letter;
    const state = make('span', 'state');
    button.append(badge, make('span', 'title', s.titolo), state);
    button.title = s.titolo;
    button.addEventListener('click', () => {
      picked = s.id;
      drawGraph(run.passi);
      renderStep();
    });
    nodes.set(s.id, { button, state });
    const box = svg('foreignObject', { x: to.x, y: to.y, width: NODE.w, height: NODE.h });
    box.append(button);
    boxes.push(box);
  }
  const width = NODE.pad * 2 + Math.max(1, ...rows.map((n) => n ?? 0)) * (NODE.w + NODE.dx) - NODE.dx;
  const height = NODE.pad * 2 + rows.length * (NODE.h + NODE.dy) - NODE.dy;
  const graph = $('o-graph');
  graph.setAttribute('width', width);
  graph.setAttribute('height', Math.max(0, height));
  graph.replaceChildren(...lines, ...boxes);
}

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

// Testo con i segnaposto (<GCS_BUCKET>) in evidenza. Se non è cambiato non lo tocca, così resta la selezione.
function fill(id, text) {
  const el = $(id);
  if (el.textContent === text) return;
  el.replaceChildren(...text.split(/(<[A-Z][A-Z0-9_]*>)/).map((part, i) => (i % 2 ? make('mark', '', part) : part)));
}

function renderStep() {
  const s = currentStep();
  $('o-step').hidden = !s;
  $('o-step-empty').hidden = Boolean(s);
  if (!s) return;
  set('o-step-title', s.titolo);
  const [letter, name] = EXECUTORS[s.executor] ?? ['?', s.executor];
  $('o-step-badge').dataset.executor = s.executor;
  $('o-step-badge').dataset.letter = letter;
  set('o-step-badge', name);
  $('o-step-state').dataset.state = s.stato;
  set('o-step-state', STEP_STATE[s.stato] ?? s.stato);
  set('o-step-time', duration(s.durata_ms) || '–');
  set('o-step-tokens', s.token_in == null && s.token_out == null ? 'n/d' : `${fmt(s.token_in)} letti, ${fmt(s.token_out)} scritti`);

  // Un passo cloud in coda o bloccato dal filtro non è ancora stato inviato: non va detto il contrario.
  const sent = s.prompt_inviato != null && !['pending', 'waiting'].includes(s.stato);
  $('o-cloud').hidden = s.executor !== 'cloud';
  $('o-cloud').classList.toggle('sent', sent);
  set('o-cloud', sent ? 'Questo è esattamente ciò che è stato inviato al cloud' : 'Non ancora inviato al cloud');
  fill('o-prompt', s.prompt_inviato || '–');
  fill('o-output', s.output_filtrato || '–');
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
    const row = make('tr');
    const head = make('th', '', label);
    head.scope = 'row';
    row.append(head, make('td', '', fmt(a)), make('td', '', fmt(b)));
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
  fill('o-approval-text', a.contenuto ?? '');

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
  li.append(make('b', '', who), make('p', '', text));
  grow($('o-log'), () => $('o-log').append(li));
  return li;
}

function chatEvent(d) {
  if (d.role === 'user') return; // già in pagina
  let li = openReplies.get(d.message_id);
  if (!li) openReplies.set(d.message_id, li = addMessage('Orchestratore', ''));
  grow($('o-log'), () => {
    if (d.testo != null) li.lastElementChild.textContent = d.testo;
    else li.lastElementChild.append(d.delta ?? '');
  });
  if (d.fine) {
    openReplies.delete(d.message_id);
    li.classList.remove('cut');
    announce(`Orchestratore: ${li.lastElementChild.textContent}`);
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
  try {
    const reply = await api('/api/chat', { conversation_id: conversation, message });
    conversation = reply.conversation_id ?? conversation;
    if (reply.risposta) {
      addMessage('Orchestratore', reply.risposta);
      announce(`Orchestratore: ${reply.risposta}`);
    }
    if (reply.run_id) choose('live');
    return true;
  } catch (err) {
    mine.remove();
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
