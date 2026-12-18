'use strict';

const $ = (id) => document.getElementById(id);

// Formattazione: -1 o valore mancante = "n/d".
const fmt = (v, dec = 0) =>
  v == null || v < 0 ? 'n/d'
    : v.toLocaleString('it-IT', { minimumFractionDigits: dec, maximumFractionDigits: dec });
const unit = (text, u) => (text === 'n/d' ? text : text + u);
const pct = (v) => unit(fmt(v), '%');
const gb = (mb) => unit(fmt(mb < 0 ? -1 : mb / 1024, 1), ' GB');
const tps = (v) => (v > 0 ? fmt(v, 1) : '–'); // 0 = nessuna misura
const clock = (iso) => new Date(iso).toLocaleTimeString('it-IT', { hour12: false });

const STATE_TEXT = {
  idle: 'pronto, nessuna richiesta in corso',
  unloaded: 'nessun modello in memoria',
  reading: 'sta leggendo il prompt',
  generating: 'sta generando la risposta',
  queued: 'più richieste in corso',
  error: "l'ultima richiesta è fallita",
};

function set(id, text) {
  const el = $(id);
  if (el.textContent !== text) el.textContent = text;
}

// level: '' | 'warn' | 'bad'
function mark(id, level) {
  $(id).classList.toggle('warn', level === 'warn');
  $(id).classList.toggle('bad', level === 'bad');
}

function renderState(s) {
  const last = s.requests[0];
  set('state-badge', s.state);
  for (const pill of $('state-pills').children) {
    pill.classList.toggle('active', pill.dataset.state === s.state);
  }
  let text = STATE_TEXT[s.state] || s.state;
  if (s.state === 'queued') text += ` (${s.in_flight})`;
  if (s.state === 'error' && last && last.error) text += ': ' + last.error;
  set('state-text', text);
  set('state-last', last ? `last: ${fmt(last.output_tokens)} tokens at ${tps(last.decode_tps)} tok/s` : '–');
  $('btn-unload').disabled = !s.model.loaded;
}

function renderModel(m, st) {
  set('m-name', m.loaded ? m.name : 'nessun modello');
  set('m-ctx', m.loaded ? fmt(m.context_length) : '–');
  set('m-backend', [m.backend, m.ollama_version].filter(Boolean).join(' · ') || '–');
  set('m-decode-avg', unit(tps(st.decode_avg), ' t/s'));
  set('m-prefill-avg', unit(tps(st.prefill_avg), ' t/s'));
  set('m-per-req', st.count ? `${fmt(st.avg_in)} / ${fmt(st.avg_out)}` : '–');
  set('m-reused', st.reused_pct > 0 ? pct(st.reused_pct) : '–');
  set('m-since', `${clock(st.since)} (${fmt(st.count)} req)`);

  // Quanta parte del modello sta in VRAM: sotto il 100% rallenta.
  const off = m.loaded && m.size_bytes > 0 ? (m.vram_bytes / m.size_bytes) * 100 : null;
  set('offload', off === null ? '–' : pct(Math.floor(off)));
  set('offload-detail', off === null ? '–' : `${gb(m.vram_bytes / 2 ** 20)} di ${gb(m.size_bytes / 2 ** 20)} in VRAM`);
  mark('offload', off === null || off >= 100 ? '' : off < 80 ? 'bad' : 'warn');
}

function renderSpeed(h, st) {
  const minmax = (lo, hi) => (hi > 0 ? `min ${tps(lo)} · max ${tps(hi)}` : '–');
  set('sp-decode', tps(h.decode_tps.at(-1)));
  set('sp-prefill', tps(h.prefill_tps.at(-1)));
  set('sp-decode-minmax', minmax(st.decode_min, st.decode_max));
  set('sp-prefill-minmax', minmax(st.prefill_min, st.prefill_max));
}

function renderHardware(hw) {
  set('gpu-load', pct(hw.gpu_load_pct));
  set('vram-used', gb(hw.vram_used_mb));
  set('vram-total', gb(hw.vram_total_mb));
  set('vram-shared', gb(hw.shared_used_mb));
  mark('vram-shared', hw.shared_used_mb > 512 ? 'bad' : '');
  set('gpu-temp', unit(fmt(hw.gpu_temp_c), ' °C'));
  set('power', unit(fmt(hw.power_w), ' W'));
  set('pcie', 'n/d'); // Windows non espone questo dato
  set('cpu', pct(hw.cpu_pct));
  set('ram-used', gb(hw.ram_used_mb));
  set('ram-total', gb(hw.ram_total_mb));
}

function renderContext(s) {
  const last = s.requests[0];
  const size = s.model.context_length;
  const known = Boolean(last && size > 0);
  $('ctx-warning').hidden = !(known && last.prompt_tokens > size / 2);
  set('ctx-detail', known ? `${fmt(last.prompt_tokens)} di ${fmt(size)} token` : '–');
  if (typeof drawRing === 'function') drawRing(known ? (last.prompt_tokens / size) * 100 : 0);
}

function render(s) {
  renderState(s);
  renderModel(s.model, s.stats);
  renderSpeed(s.history, s.stats);
  renderHardware(s.hw);
  renderContext(s);
  if (typeof drawSpark === 'function') {
    drawSpark('spark-decode', s.history.decode_tps, (v) => fmt(v, 1) + ' tok/s');
    drawSpark('spark-gpu', s.history.gpu_load, pct);
    drawSpark('spark-vram', s.history.vram_mb, gb);
    drawSpark('spark-cpu', s.history.cpu, pct);
  }
  if (typeof drawTable === 'function') drawTable(s.requests);
}

const source = new EventSource('/events');
source.onmessage = (e) => render(JSON.parse(e.data));
source.onerror = () => {
  set('state-text', 'monitor non raggiungibile');
  set('state-badge', 'offline');
};
