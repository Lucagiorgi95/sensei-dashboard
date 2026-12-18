'use strict';

// Usa $, fmt, tps e clock di app.js, ma solo dentro le funzioni (app.js è caricato dopo).

const SLOW_MS = 120000;
const sparks = {}; // id -> { values, format }, per il valore al passaggio del mouse

function drawSpark(id, values, format = String) {
  const svg = document.getElementById(id);
  if (!sparks[id]) {
    svg.addEventListener('pointermove', (e) => showTip(e, sparks[id]));
    svg.addEventListener('pointerleave', () => { document.getElementById('tip').hidden = true; });
  }
  sparks[id] = { values, format };

  if (values.length < 2) {
    svg.replaceChildren();
    return;
  }
  const top = Math.max(1, ...values);
  const points = values.map((v, i) =>
    `${((i / (values.length - 1)) * 100).toFixed(2)},${(29 - (v / top) * 27).toFixed(2)}`);
  let line = svg.firstElementChild;
  if (!line) {
    line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    svg.append(line);
  }
  line.setAttribute('points', points.join(' '));
}

function showTip(e, { values, format }) {
  const tip = document.getElementById('tip');
  tip.hidden = values.length < 2;
  if (tip.hidden) return;
  const box = e.currentTarget.getBoundingClientRect();
  const x = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
  tip.textContent = format(values[Math.round(x * (values.length - 1))]);
  tip.style.left = Math.min(e.clientX + 12, innerWidth - tip.offsetWidth - 8) + 'px';
  tip.style.top = e.clientY - 32 + 'px';
}

function drawRing(pct) {
  const c = 2 * Math.PI * 40;
  const p = Math.min(100, Math.max(0, pct));
  const ring = document.getElementById('ctx-ring-fg');
  ring.style.strokeDasharray = c;
  ring.style.strokeDashoffset = c * (1 - p / 100);
  document.getElementById('ctx-pct').textContent = Math.round(pct) + '%';
}

let tableKey = null;

function drawTable(requests) {
  // Ricostruisce la tabella solo quando arriva una richiesta nuova.
  const key = JSON.stringify([requests.length, requests[0]]);
  if (key === tableKey) return;
  tableKey = key;

  const body = document.getElementById('req-body');
  body.replaceChildren();
  if (!requests.length) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = 8;
    cell.className = 'empty';
    cell.textContent = 'Nessuna richiesta: usa il proxy http://127.0.0.1:11435';
    return;
  }
  for (const r of requests) {
    const bad = r.status >= 400;
    const slow = !bad && r.total_ms > SLOW_MS;
    const row = body.insertRow();
    row.className = bad ? 'bad' : slow ? 'warn' : '';
    row.title = [r.endpoint, r.model, r.error, `totale ${fmt(r.total_ms / 1000, 1)} s`].filter(Boolean).join(' · ');
    const cells = [
      clock(r.time),
      (bad ? '✕ ' : slow ? '⚠ ' : '') + r.status,
      fmt(r.prompt_tokens),
      fmt(r.reused_tokens),
      fmt(r.output_tokens),
      tps(r.prefill_tps),
      tps(r.decode_tps),
      r.ttft_ms > 0 ? fmt(r.ttft_ms / 1000, 1) + ' s' : '–',
    ];
    for (const text of cells) row.insertCell().textContent = text;
  }
}

document.getElementById('btn-unload').addEventListener('click', async () => {
  if (!confirm('Scaricare il modello dalla memoria? La prossima richiesta dovrà ricaricarlo.')) return;
  try {
    const resp = await fetch('/unload', { method: 'POST' });
    if (!resp.ok) alert('Non riuscito: ' + (await resp.text()));
  } catch (err) {
    alert('Non riuscito: ' + err.message);
  }
});

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem('theme', theme); } catch { /* solo per questa visita */ }
}

try { setTheme(localStorage.getItem('theme') || 'dark'); } catch { /* resta il tema scuro */ }
document.getElementById('btn-theme').addEventListener('click', () =>
  setTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'));
