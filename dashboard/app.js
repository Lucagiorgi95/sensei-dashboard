'use strict';

const $ = (id) => document.getElementById(id);

// Formattazione: -1 o valore mancante = "n/d".
const fmt = (v, dec = 0) =>
  v == null || v < 0 ? 'n/d'
    : v.toLocaleString('it-IT', { useGrouping: 'always', minimumFractionDigits: dec, maximumFractionDigits: dec });
const unit = (text, u) => (text === 'n/d' || text === '–' ? text : text + u);
const pct = (v) => unit(fmt(v), '%');
const gb = (mb) => unit(fmt(mb < 0 ? -1 : mb / 1024, 1), ' GB');
const tps = (v) => (v > 0 ? fmt(v, 1) : '–'); // 0 = nessuna misura
const clock = (iso) => new Date(iso).toLocaleTimeString('it-IT', { hour12: false });

const STATE_TEXT = {
  idle: 'Pronto',
  unloaded: 'Nessun modello in memoria',
  reading: 'Legge il prompt',
  generating: 'Scrive la risposta',
  queued: 'Più richieste insieme',
  error: 'Ultima richiesta fallita',
};

const ramHistory = []; // il server non la invia: si accumula finché la pagina è aperta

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
  const text = STATE_TEXT[s.state] || s.state;
  let detail = '';
  if (s.state === 'error') detail = (last && last.error) || '';
  else if (s.state === 'queued') detail = `${fmt(s.in_flight)} in corso: si rallentano a vicenda`;
  else if (last && last.status >= 400) detail = `La richiesta delle ${clock(last.time)} è fallita`;
  else if (last) detail = `Ultima risposta: ${fmt(last.output_tokens)} token, richiesta delle ${clock(last.time)}`;
  $('state').dataset.state = s.state;
  set('state-text', text);
  set('state-detail', detail);
  document.title = `${text} · sensei`;
  document.body.classList.remove('offline');
  $('btn-unload').disabled = !s.model.loaded;
  $('btn-quit').disabled = false;
}

function renderModel(m, st) {
  set('m-name', m.loaded ? m.name : 'nessun modello');
  set('m-backend', [m.backend, m.ollama_version && 'Ollama ' + m.ollama_version].filter(Boolean).join(', '));
  set('m-since', clock(st.since));
  set('m-count', fmt(st.count));
  set('m-decode-avg', unit(tps(st.decode_avg), ' t/s'));
  set('m-prefill-avg', unit(tps(st.prefill_avg), ' t/s'));
  set('m-avg-in', st.count ? fmt(st.avg_in) + ' token' : '–');
  set('m-avg-out', st.count ? fmt(st.avg_out) + ' token' : '–');
  set('m-reused', st.reused_pct > 0 ? pct(st.reused_pct) : '–');
  set('m-ctx', m.loaded ? fmt(m.context_length) + ' token' : '–');

  // Quanta parte del modello sta in VRAM: sotto il 100% rallenta.
  const off = m.loaded && m.size_bytes > 0 ? (m.vram_bytes / m.size_bytes) * 100 : null;
  const slow = off !== null && off < 100;
  set('m-size', off === null ? '–' : gb(m.size_bytes / 2 ** 20));
  set('offload', off === null ? '–' : (slow ? '⚠ ' : '') + pct(Math.floor(off)));
  mark('offload', !slow ? '' : off < 80 ? 'bad' : 'warn');
}

function renderSpeed(h, st) {
  const minmax = (lo, hi) => (hi > 0 ? `min ${tps(lo)}, max ${tps(hi)}` : 'nessuna misura');
  set('sp-decode', tps(h.decode_tps.at(-1)));
  set('sp-prefill', tps(h.prefill_tps.at(-1)));
  set('sp-decode-minmax', minmax(st.decode_min, st.decode_max));
  set('sp-prefill-minmax', minmax(st.prefill_min, st.prefill_max));
}

function renderHardware(hw) {
  const high = hw.shared_used_mb > 512;
  set('gpu-load', pct(hw.gpu_load_pct));
  // Windows di norma non fornisce temperatura e consumo: si mostrano solo se ci sono.
  set('gpu-extra', [
    hw.gpu_temp_c >= 0 && fmt(hw.gpu_temp_c) + ' °C',
    hw.power_w >= 0 && fmt(hw.power_w) + ' W',
  ].filter(Boolean).join(', ') || 'ultimi 2 minuti');
  set('vram-used', gb(hw.vram_used_mb));
  set('vram-total', gb(hw.vram_total_mb));
  set('vram-shared', (high ? '⚠ ' : '') + gb(hw.shared_used_mb));
  mark('vram-shared', high ? 'bad' : '');
  set('cpu', pct(hw.cpu_pct));
  set('ram-used', gb(hw.ram_used_mb));
  set('ram-total', gb(hw.ram_total_mb));
  if (hw.ram_used_mb >= 0) ramHistory.push(hw.ram_used_mb);
  if (ramHistory.length > HISTORY_LEN) ramHistory.shift();
}

function render(s) {
  renderState(s);
  renderModel(s.model, s.stats);
  renderSpeed(s.history, s.stats);
  renderHardware(s.hw);
  drawContext(s.requests, s.model.context_length);
  drawSpark('spark-decode', s.history.decode_tps, { format: (v) => fmt(v, 1) + ' token/s' });
  drawSpark('spark-gpu', s.history.gpu_load, { top: 100, live: true, format: pct });
  drawSpark('spark-vram', s.history.vram_mb, { top: s.hw.vram_total_mb, live: true, format: gb });
  drawSpark('spark-cpu', s.history.cpu, { top: 100, live: true, format: pct });
  drawSpark('spark-ram', ramHistory, { top: s.hw.ram_total_mb, live: true, format: gb });
  drawTable(s.requests);
}

const OFFLINE_TEXT = {
  offline: ['Monitor non raggiungibile', 'I valori in pagina sono gli ultimi ricevuti. Riprovo da solo.'],
  stopped: ['Monitor spento', 'Per riaccenderlo avvia sensei-dashboard.exe: questa pagina si ricollega da sola.'],
  updating: ['Aggiornamento in corso', 'Il monitor si riavvia e questa pagina si ricarica da sola.'],
};
let offlineWhy = 'offline'; // resta il motivo scelto con un pulsante finché non ci si ricollega

function showOffline(why = offlineWhy) {
  offlineWhy = why;
  const [text, detail] = OFFLINE_TEXT[why];
  $('state').dataset.state = why;
  set('state-text', text);
  set('state-detail', detail);
  document.title = `${text} · sensei`;
  document.body.classList.add('offline');
  for (const id of ['btn-unload', 'btn-quit', 'btn-update']) $(id).disabled = true;
}

let pageVersion = '';

function renderUpdate(u) {
  // Dopo un aggiornamento questa pagina è quella vecchia.
  if (pageVersion && pageVersion !== u.version) return location.reload();
  pageVersion = u.version;
  set('m-version', u.version);
  set('m-update', !u.enabled ? 'disattivati'
    : u.ready ? `pronta la ${u.ready}`
    : u.error ? '⚠ controllo non riuscito'
    : u.checked ? `controllati alle ${clock(u.checked)}` : 'primo controllo in arrivo');
  $('m-update').title = u.error || '';
  const button = $('btn-update');
  button.hidden = !u.ready;
  button.disabled = false;
  if (u.ready && !button.classList.contains('confirm')) set('btn-update', `Aggiorna alla ${u.ready}`);
}

const source = new EventSource('/events');
source.onopen = () => { offlineWhy = 'offline'; };
source.addEventListener('update', (e) => renderUpdate(JSON.parse(e.data)));
source.onmessage = (e) => render(JSON.parse(e.data));
source.onerror = () => showOffline();
