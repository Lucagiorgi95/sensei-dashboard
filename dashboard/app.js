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

// Con il modello caricato la memoria condivisa è già ~1,0 GB: oltre questa soglia la VRAM è piena.
const SHARED_HIGH_MB = 1536;

// Limiti del punto più caldo: la RX 6700 rallenta da sola a 110 °C.
const HOT_WARN_C = 95;
const HOT_BAD_C = 105;

// Serie che il server non invia: si accumulano finché la pagina è aperta.
const ramHistory = [];
const tempHistory = [];
const powerHistory = [];
const fanHistory = [];

function keep(history, v) {
  if (v >= 0) history.push(v);
  if (history.length > HISTORY_LEN) history.shift();
}

function set(id, text) {
  const el = $(id);
  if (el.textContent !== text) el.textContent = text;
}

// Le cifre grandi senza dato diventano grigie: un trattino colorato sembrerebbe un errore.
function setFigure(id, text) {
  set(id, text);
  $(id).classList.toggle('none', text === '–');
}

// level: '' | 'warn' | 'bad'. Il simbolo di avviso accanto al valore lo mette style.css.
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

let gpuName = ''; // arriva con i sensori

function renderModel(m, st) {
  set('m-name', m.loaded ? m.name : 'nessun modello');
  set('m-backend', [gpuName, m.backend, m.ollama_version && 'Ollama ' + m.ollama_version].filter(Boolean).join(', '));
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
  set('offload', off === null ? '–' : pct(Math.floor(off)));
  mark('offload', !slow ? '' : off < 80 ? 'bad' : 'warn');
}

function renderSpeed(h, st) {
  const minmax = (lo, hi) => (hi > 0 ? `min ${tps(lo)}, max ${tps(hi)}` : 'nessuna misura');
  setFigure('sp-decode', tps(h.decode_tps.at(-1)));
  setFigure('sp-prefill', tps(h.prefill_tps.at(-1)));
  set('sp-decode-minmax', minmax(st.decode_min, st.decode_max));
  set('sp-prefill-minmax', minmax(st.prefill_min, st.prefill_max));
}

function renderHardware(hw) {
  const high = hw.shared_used_mb > SHARED_HIGH_MB;
  set('gpu-load', pct(hw.gpu_load_pct));
  set('vram-used', gb(hw.vram_used_mb));
  set('vram-total', gb(hw.vram_total_mb));
  set('vram-pct', hw.vram_used_mb < 0 ? 'n/d' : pct((hw.vram_used_mb / hw.vram_total_mb) * 100));
  set('vram-shared', gb(hw.shared_used_mb));
  mark('vram-shared', high ? 'bad' : '');
  set('cpu', pct(hw.cpu_pct));
  set('ram-used', gb(hw.ram_used_mb));
  set('ram-total', 'di ' + gb(hw.ram_total_mb));
  keep(ramHistory, hw.ram_used_mb);
  meter('mt-gpu', hw.gpu_load_pct, 100);
  meter('mt-vram', hw.vram_used_mb, hw.vram_total_mb, high ? 'bad' : '');
  meter('mt-cpu', hw.cpu_pct, 100);
  meter('mt-ram', hw.ram_used_mb, hw.ram_total_mb);
}

const celsius = (v) => unit(fmt(v), ' °C');
const watt = (v) => unit(fmt(v), ' W');
const spin = (v) => (v === 0 ? 'ferme' : fmt(v)); // sotto una certa temperatura le ventole si fermano

// Evento "gpu": arriva solo con una scheda AMD. Senza, i riquadri dei sensori restano nascosti.
function renderSensors(g) {
  if (!gpuName) for (const el of document.querySelectorAll('.sensor')) el.hidden = false;
  gpuName = g.name;
  keep(tempHistory, g.temp_c);
  keep(powerHistory, g.power_w);
  keep(fanHistory, g.fan_rpm);

  set('gpu-clock', unit(fmt(g.core_mhz), ' MHz'));
  set('gpu-volt', unit(fmt(g.voltage_mv < 0 ? -1 : g.voltage_mv / 1000, 2), ' V'));
  set('vram-load', pct(g.mem_load_pct));

  const level = g.hotspot_c >= HOT_BAD_C ? 'bad' : g.hotspot_c >= HOT_WARN_C ? 'warn' : '';
  set('temp', celsius(g.temp_c));
  set('temp-hot', celsius(g.hotspot_c));
  mark('temp-hot', level);
  set('temp-mem', celsius(g.mem_temp_c));
  $('temp-mem').title = g.mem_temp_c < 0 ? 'Il driver di questa scheda non la fornisce.' : '';

  const known = powerHistory.length > 0;
  set('power', watt(g.power_w));
  set('power-avg', known ? watt(powerHistory.reduce((a, b) => a + b) / powerHistory.length) : 'n/d');
  set('power-max', known ? watt(Math.max(...powerHistory)) : 'n/d');

  set('fan', spin(g.fan_rpm));
  $('fan-unit').hidden = g.fan_rpm <= 0;
  set('fan-pct', pct(g.fan_pct));
  set('fan-max', fanHistory.length ? spin(Math.max(...fanHistory)) : 'n/d');

  // Fondo scala fisso, che cresce solo se i valori lo superano.
  const maxPower = Math.max(200, ...powerHistory);
  meter('mt-temp', g.temp_c, 110, level);
  meter('mt-power', g.power_w, maxPower);
  meter('mt-fan', g.fan_pct, 100);
  drawSpark('spark-temp', tempHistory, { top: 110, live: true, format: celsius });
  drawSpark('spark-power', powerHistory, { top: maxPower, live: true, format: watt });
  drawSpark('spark-fan', fanHistory, { top: Math.max(3000, ...fanHistory), live: true, format: spin });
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
  stopped: ['Monitor spento', 'Per riaccenderlo avvia Sensei.exe: questa pagina si ricollega da sola.'],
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
let lastUpdate = {};

function renderUpdate(u) {
  // Dopo un aggiornamento questa pagina è quella vecchia.
  if (pageVersion && pageVersion !== u.version) return location.reload();
  pageVersion = u.version;
  lastUpdate = u;
  set('m-version', u.version);
  set('m-update', !u.enabled ? 'disattivati'
    : u.ready ? `pronta la ${u.ready}`
    : u.error ? 'controllo non riuscito'
    : u.checked ? `controllati alle ${clock(u.checked)}` : 'primo controllo in arrivo');
  $('m-update').title = u.error || '';
  mark('m-update', u.enabled && !u.ready && u.error ? 'warn' : '');
  const button = $('btn-update');
  button.hidden = !u.enabled;
  button.dataset.ready = u.ready || '';
  button.classList.toggle('update', Boolean(u.ready)); // colore d'accento solo se c'è da installare
  if (button.dataset.busy || button.classList.contains('confirm')) return;
  button.disabled = false;
  set('btn-update', u.ready ? `Aggiorna alla ${u.ready}` : 'Controlla aggiornamenti');
}

const source = new EventSource('/events');
source.onopen = () => { offlineWhy = 'offline'; };
source.addEventListener('update', (e) => renderUpdate(JSON.parse(e.data)));
source.addEventListener('gpu', (e) => renderSensors(JSON.parse(e.data)));
source.onmessage = (e) => render(JSON.parse(e.data));
source.onerror = () => showOffline();
