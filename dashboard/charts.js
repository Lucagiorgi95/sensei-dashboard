'use strict';

// Usa $, set, mark, fmt, tps e clock di app.js, ma solo dentro le funzioni (app.js è caricato dopo).

const SLOW_MS = 120000;
const HISTORY_LEN = 120; // come HistoryLen in types.go: un campione al secondo, 2 minuti
const sparks = {}; // id -> { values, format, live }, per il valore al passaggio del mouse

// top: fondo scala fisso (senza, il massimo dei valori).
// live: serie nel tempo, ancorata a destra, così il disegno scorre invece di stirarsi.
function drawSpark(id, values, { top, live = false, format = String } = {}) {
  const svg = $(id);
  if (!sparks[id]) {
    svg.addEventListener('pointermove', (e) => sparkTip(e, sparks[id]));
    svg.addEventListener('pointerleave', hideTip);
  }
  sparks[id] = { values, format, live };

  if (values.length < 2) {
    svg.replaceChildren();
    return;
  }
  const max = top > 0 ? top : Math.max(1, ...values);
  const slots = live ? Math.max(HISTORY_LEN, values.length) : values.length;
  const x = (i) => (((slots - values.length + i) / (slots - 1)) * 100).toFixed(2);
  const y = (v) => (40 - (Math.min(Math.max(v, 0), max) / max) * 38).toFixed(2);
  const points = values.map((v, i) => `${x(i)},${y(v)}`).join(' ');
  if (!svg.firstElementChild) {
    for (const tag of ['polygon', 'polyline']) svg.append(document.createElementNS('http://www.w3.org/2000/svg', tag));
  }
  svg.firstElementChild.setAttribute('points', `${x(0)},40 ${points} 100,40`);
  svg.lastElementChild.setAttribute('points', points);
}

// Accende le celle dell'indicatore fino a v su max. level: '' | 'warn' | 'bad'
function meter(id, v, max, level = '') {
  const share = max > 0 ? Math.min(1, Math.max(0, v / max)) : 0;
  $(id).style.setProperty('--v', share.toFixed(3));
  mark(id, level);
}

function sparkTip(e, { values, format, live }) {
  if (values.length < 2) return hideTip();
  const box = e.currentTarget.getBoundingClientRect();
  const slots = live ? Math.max(HISTORY_LEN, values.length) : values.length;
  const i = Math.round(((e.clientX - box.left) / box.width) * (slots - 1)) - (slots - values.length);
  if (i < 0) return hideTip();
  const k = Math.min(i, values.length - 1);
  const ago = values.length - 1 - k;
  showTip(e, format(values[k]) + (live ? (ago ? `\n${ago} s fa` : '\nadesso') : ''));
}

function showTip(e, text) {
  const tip = $('tip');
  tip.hidden = false;
  tip.textContent = text;
  tip.style.left = Math.max(8, Math.min(e.clientX + 12, innerWidth - tip.offsetWidth - 8)) + 'px';
  tip.style.top = Math.max(8, e.clientY - tip.offsetHeight - 10) + 'px';
}

function hideTip() { $('tip').hidden = true; }

let contextKey = null;
let contextSize = 0; // resta l'ultimo noto anche dopo aver scaricato il modello

// Una colonna per richiesta, dalla più vecchia alla più recente.
function drawContext(requests, size) {
  if (size > 0) contextSize = size;
  const key = JSON.stringify([requests.length, requests[0], contextSize]);
  if (key === contextKey) return;
  contextKey = key;
  hideTip();

  const last = requests[0];
  const known = Boolean(last && contextSize > 0);
  const top = contextSize || Math.max(1, ...requests.map((r) => r.prompt_tokens));
  setFigure('ctx-pct', known ? fmt((last.prompt_tokens / contextSize) * 100) + '%' : '–');
  set('ctx-detail', last ? fmt(last.prompt_tokens) + (known ? ` di ${fmt(contextSize)}` : '') + ' token' : '');
  set('ctx-half-label', `metà contesto, ${fmt(contextSize / 2)}`);
  set('ctx-range', !last ? '' : requests.length > 1 ? `dalle ${clock(requests.at(-1).time)} alle ${clock(last.time)}` : clock(last.time));
  $('ctx-half').hidden = !known;
  $('ctx-empty').hidden = Boolean(last);
  $('ctx-warning').hidden = !(known && last.prompt_tokens > contextSize / 2);

  $('ctx-bars').replaceChildren(...[...requests].reverse().map((r) => {
    const reused = Math.min(Math.max(r.reused_tokens, 0), r.prompt_tokens);
    const fresh = r.prompt_tokens - reused;
    const col = document.createElement('div');
    col.className = 'col';
    if (r.status >= 400) col.append(document.createElement('b'));
    for (const [name, tokens] of [['fresh', fresh], ['reused', reused]]) {
      if (tokens <= 0) continue;
      const part = document.createElement('i');
      part.className = name;
      part.style.height = Math.min(100, (tokens / top) * 100) + '%';
      col.append(part);
    }
    const text = [
      `${clock(r.time)}, prompt di ${fmt(r.prompt_tokens)} token`,
      r.reused_tokens < 0 ? 'uso della cache non noto' : `${fmt(reused)} già in cache, ${fmt(fresh)} da leggere`,
      r.status >= 400 && `fallita (${r.status})`,
    ].filter(Boolean).join('\n');
    col.addEventListener('pointermove', (e) => showTip(e, text));
    col.addEventListener('pointerleave', hideTip);
    return col;
  }));
}

let tableKey = null;

function drawTable(requests) {
  // Ricostruisce la tabella solo quando arriva una richiesta nuova.
  const key = JSON.stringify([requests.length, requests[0]]);
  if (key === tableKey) return;
  tableKey = key;

  const body = $('req-body');
  const wide = (text, name) => {
    const row = body.insertRow();
    const cell = row.insertCell();
    cell.colSpan = 9;
    cell.textContent = text;
    (name === 'empty' ? cell : row).className = name;
  };
  body.replaceChildren();
  if (!requests.length) {
    wide('Ancora nessuna richiesta. Passano da qui solo quelle inviate a http://127.0.0.1:11435', 'empty');
    return;
  }
  for (const r of requests) {
    const bad = r.status >= 400;
    const slow = !bad && r.total_ms > SLOW_MS;
    const row = body.insertRow();
    row.title = [r.endpoint, r.model].filter(Boolean).join(', ');
    const cells = [
      clock(r.time),
      bad ? `errore ${r.status}` : slow ? 'lenta' : 'ok',
      fmt(r.prompt_tokens),
      fmt(r.reused_tokens),
      fmt(r.output_tokens),
      tps(r.prefill_tps),
      tps(r.decode_tps),
      r.ttft_ms > 0 ? fmt(r.ttft_ms / 1000, 1) + ' s' : '–',
      fmt(r.total_ms / 1000, 1) + ' s',
    ];
    for (const text of cells) row.insertCell().textContent = text;
    if (!bad && !slow) row.cells[1].className = 'ok';
    else {
      for (const i of [1, 8]) row.cells[i].className = bad ? 'bad' : 'warn';
      row.cells[1].classList.add('flag');
    }
    if (bad && r.error) wide(r.error, 'reason');
  }
}

// Due clic invece di una finestra di conferma, che bloccherebbe la pagina.
// confirmLabel è una funzione: il testo può dipendere da cosa sta succedendo.
// needsConfirm falso: un clic solo.
function twoClicks(button, confirmLabel, action, needsConfirm = () => true) {
  let label = '';
  let timer = 0;
  const reset = () => {
    clearTimeout(timer);
    timer = 0;
    button.textContent = label;
    button.classList.remove('confirm');
  };
  button.addEventListener('click', () => {
    set('notice', '');
    if (!timer && !needsConfirm()) return action();
    if (timer) {
      reset();
      action();
      return;
    }
    label = button.textContent;
    button.textContent = confirmLabel();
    button.classList.add('confirm');
    timer = setTimeout(reset, 5000);
  });
}

// Invia un comando al monitor; se fallisce lo scrive in alto e restituisce false.
async function command(path, failed) {
  try {
    const resp = await fetch(path, { method: 'POST' });
    if (resp.ok) return true;
    set('notice', `${failed}: ${(await resp.text()).trim()}`);
  } catch (err) {
    set('notice', `${failed}: ${err.message}`);
  }
  return false;
}

twoClicks(document.getElementById('btn-unload'), () => 'Conferma: libera',
  () => command('/unload', 'VRAM non liberata'));

const BUSY = ['reading', 'generating', 'queued'];
const confirmStop = (text) => () =>
  (BUSY.includes($('state').dataset.state) ? 'Conferma: interrompe la risposta' : text);
twoClicks(document.getElementById('btn-quit'), confirmStop('Conferma: spegni tutto'),
  async () => { if (await command('/quit', 'Monitor non spento')) showOffline('stopped'); });
// Senza una versione pronta il pulsante cerca subito (un clic); con una versione pronta installa (due clic).
const updateButton = document.getElementById('btn-update');
twoClicks(updateButton, confirmStop('Conferma: aggiorna e riavvia'), async () => {
  if (updateButton.dataset.ready) {
    if (await command('/update', 'Aggiornamento non riuscito')) showOffline('updating');
    return;
  }
  updateButton.dataset.busy = '1';
  updateButton.disabled = true;
  updateButton.textContent = 'Controllo…';
  let info = null;
  try {
    const resp = await fetch('/update/check', { method: 'POST' });
    if (resp.ok) info = await resp.json();
    else set('notice', `Controllo non riuscito: ${(await resp.text()).trim()}`);
  } catch (err) {
    set('notice', `Controllo non riuscito: ${err.message}`);
  }
  updateButton.disabled = false;
  if (info && !info.ready) {
    updateButton.textContent = 'Nessuna versione nuova';
    await new Promise((r) => setTimeout(r, 3000));
  }
  delete updateButton.dataset.busy;
  renderUpdate(info ?? lastUpdate);
}, () => Boolean(updateButton.dataset.ready));
