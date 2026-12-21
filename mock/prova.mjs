// Prova del tab in Edge headless contro il mock. Serve la dashboard accesa su 8090 e la porta 8765 libera.
// Avvio: node mock/prova.mjs [cartella per le schermate]
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PAGE = 'http://127.0.0.1:8090/#orchestratore';
const shots = process.argv[2];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const mockFile = path.join(import.meta.dirname, 'orchestratore.mjs');

let mock;
async function startMock() {
  mock = spawn(process.execPath, [mockFile], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((ready, fail) => { mock.stdout.once('data', ready); mock.once('exit', () => fail(new Error('mock non partito'))); });
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'prova-orch-'));
const edge = spawn(EDGE, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--enable-precise-memory-info', '--window-size=1440,1300', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const browserURL = await new Promise((done) => {
  let text = '';
  edge.stderr.on('data', (d) => { const m = (text += d).match(/ws:\/\/\S+/); if (m) done(m[0]); });
});

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((done) => { ws.onopen = done; });
  let n = 0;
  const waiting = new Map();
  const log = [];
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) { waiting.get(m.id)(m); waiting.delete(m.id); } else log.push(m);
  };
  const send = (method, params = {}) => new Promise((done, fail) => {
    waiting.set(++n, (m) => (m.error ? fail(new Error(`${method}: ${m.error.message}`)) : done(m.result)));
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  return { send, log };
}

const browser = await connect(browserURL);
const targets = await (await fetch(browserURL.replace('ws:', 'http:').replace(/\/devtools.*/, '/json'))).json();
const page = await connect(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
for (const domain of ['Page', 'Runtime', 'Network', 'Performance']) await page.send(`${domain}.enable`);

async function js(expression) {
  const r = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
async function until(what, expression, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await js(expression)) return console.log('ok ', what);
  throw new Error(`mai vero: ${what}`);
}
const text = (id) => js(`document.getElementById('${id}').textContent`);
const click = (selector) => js(`document.querySelector(${JSON.stringify(selector)}).click()`);
const key = async (name, code, extra = {}) => {
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code: name, windowsVirtualKeyCode: code, ...extra });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: code });
};
const enter = (extra) => key('Enter', 13, { text: '\r', ...extra });
async function shot(name) {
  if (!shots) return;
  const { data } = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(data, 'base64'));
}
async function memory(label) {
  await page.send('HeapProfiler.collectGarbage');
  const { processInfo } = await browser.send('SystemInfo.getProcessInfo');
  const ids = processInfo.filter((p) => p.type === 'renderer').map((p) => p.id);
  const sizes = execFileSync('powershell', ['-NoProfile', '-Command', `Get-Process -Id ${ids} | ForEach-Object { $_.PrivateMemorySize64 }`], { encoding: 'utf8' });
  const mb = Math.max(...sizes.trim().split(/\s+/).map(Number)) / 2 ** 20; // l'altro renderer è quello di riserva di Edge
  const { metrics } = await page.send('Performance.getMetrics');
  const get = (n) => metrics.find((m) => m.name === n).value;
  console.log(`mem ${label}: processo della pagina ${mb.toFixed(0)} MB, heap JS ${(get('JSHeapUsedSize') / 2 ** 20).toFixed(1)} MB, nodi DOM ${get('Nodes')}`);
}

try {
  // Spento: messaggio e attese crescenti.
  await page.send('Page.navigate', { url: PAGE.split('#')[0] });
  await until('Monitor all\'apertura', `document.getElementById('view-orch')?.hidden && document.getElementById('m-version').textContent !== '–'`);
  await sleep(2000);
  await memory('solo Monitor');
  await shot('monitor');
  await js(`location.hash = '#orchestratore'`);
  await until('mock spento: stato vuoto', `!document.getElementById('o-offline').hidden && document.getElementById('o-body').hidden`);
  assert.match(await text('o-offline'), /Orchestratore non raggiungibile[^]*python -m orchestratore serve/);
  for (const s of [2, 5, 10]) await until(`attesa di ${s} s`, `document.getElementById('o-retry').textContent.includes(' ${s} secondi')`);
  await shot('spento');
  await startMock();
  await until('si ricollega da solo', `!document.getElementById('o-body').hidden`);

  // Piano, dettaglio, iniezione.
  await until('grafo con 4 nodi e 3 archi', `document.querySelectorAll('.node').length === 4 && document.querySelectorAll('#o-graph path').length === 3`);
  assert.equal(await js(`[...document.querySelectorAll('.node .badge')].map((b) => b.dataset.letter).join('')`), 'LCMU');
  assert.match(await text('o-approval'), /terraform apply/);
  await shot('approvazione');
  await js(`document.querySelectorAll('.node')[1].focus()`);
  await enter();
  await until('nodo aperto da tastiera', `document.getElementById('o-cloud').classList.contains('sent')`);
  assert.equal(await js(`document.querySelectorAll('#o-prompt mark').length`), 5);
  assert.equal(await js(`document.querySelectorAll('#view-orch img').length`), 0);
  assert.match(await text('o-output'), /<img src=x/);
  await shot('cloud');

  // Chat: vuoto, Maiusc+Invio, streaming.
  await js(`document.getElementById('o-input').focus()`);
  await enter();
  assert.match(await text('o-hint'), /Scrivi un messaggio/);
  await page.send('Input.insertText', { text: 'a' });
  await enter({ modifiers: 8 });
  assert.equal(await js(`document.getElementById('o-input').value`), 'a\n');
  await js(`document.getElementById('o-input').value = ''`);
  await click('.o-chips button');
  const seen = new Set();
  for (let i = 0; i < 40; i++) { seen.add(await js(`document.querySelector('#o-log li:last-child p').textContent.length`)); await sleep(50); }
  assert.ok(seen.size > 5, `testo in streaming: ${seen.size} lunghezze diverse`);
  await until('risposta annunciata', `document.getElementById('o-live').textContent.startsWith('Orchestratore: Ci sono 2 run')`);

  // Approvazione: il primo clic non basta, il doppio clic nemmeno.
  await js(`document.querySelectorAll('.node')[3].click()`);
  const button = await js(`(() => { const b = document.querySelector('.o-buttons button'); b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { x: r.x + 20, y: r.y + 10 }; })()`);
  for (const clickCount of [1, 2]) for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, ...button, button: 'left', clickCount });
  await sleep(300);
  assert.equal(await js(`document.querySelector('.o-buttons button').textContent`), 'Conferma: approva');
  await click('.o-buttons button');
  await until('approvato', `document.getElementById('o-run-state').textContent === 'completato' && document.getElementById('o-approval').hidden`);

  // Nuovo run dalla chat: Live lo segue. Una sola SSE, chiusa fuori dal tab.
  await js(`document.getElementById('o-input').focus()`);
  await page.send('Input.insertText', { text: 'Crea un altro bucket' });
  await enter();
  await until('Live passa al nuovo run', `document.getElementById('o-request').textContent === 'Crea un altro bucket'`);
  await until('passo in corso', `document.querySelector('.node[data-state="running"]') !== null`);
  await js(`document.querySelectorAll('.node')[0].dataset.prova = '1'`);
  await click('.tabs a');
  await until('Monitor visibile', `!document.getElementById('view-monitor').hidden && document.getElementById('view-orch').hidden`);
  await sleep(500);
  const streams = () => {
    const open = new Set();
    for (const m of page.log) {
      if (m.method === 'Network.requestWillBeSent' && m.params.request.url.endsWith('/api/stream')) open.add(m.params.requestId);
      if (['Network.loadingFailed', 'Network.loadingFinished'].includes(m.method)) open.delete(m.params.requestId);
    }
    return open.size;
  };
  assert.equal(streams(), 0, 'SSE chiusa nel tab Monitor');
  await click('.tabs a:last-child');
  await until('al ritorno recupera lo stato', `document.querySelectorAll('.node')[3]?.dataset.state === 'waiting'`, 20000);
  assert.equal(streams(), 1, 'una sola SSE');
  assert.equal(await js(`document.querySelectorAll('.node')[0].dataset.prova`), '1', 'i nodi non vengono ricreati');

  // Memoria con 200 eventi.
  await memory('prima');
  for (let i = 0; i < 22; i++) await fetch('http://127.0.0.1:8765/api/chat', { method: 'POST', body: JSON.stringify({ message: `Run ${i}` }) });
  await until('elenco fermo a 200 eventi', `document.querySelectorAll('#o-events li').length === 200`, 30000);
  await until('ultimo run fermo in attesa', `document.getElementById('o-request').textContent === 'Run 21' && document.querySelectorAll('.node')[3]?.dataset.state === 'waiting'`, 30000);
  assert.equal(await js(`document.querySelectorAll('#o-events li').length`), 200);
  await memory('con 200 eventi');

  // Aspetto: tema scuro, finestra stretta, contenuti mai salvati.
  await click('#btn-theme');
  await sleep(1200);
  await shot('scuro');
  await page.send('Emulation.setDeviceMetricsOverride', { width: 480, height: 1000, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  await shot('stretto');
  assert.ok(await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`), 'nessuno scorrimento orizzontale');
  assert.deepEqual(await js(`Object.keys(localStorage).sort()`), ['orchestratore', 'tema']);
  assert.deepEqual(Object.keys(JSON.parse(await js(`localStorage.getItem('orchestratore')`))).sort(), ['closed', 'run']);

  mock.kill();
  await until('mock spento di nuovo', `!document.getElementById('o-offline').hidden`);
  assert.deepEqual(page.log.filter((m) => m.method === 'Runtime.exceptionThrown').map((m) => m.params.exceptionDetails.exception?.description), []);
  const hosts = new Set(page.log.filter((m) => m.method === 'Network.requestWillBeSent').map((m) => new URL(m.params.request.url)).filter((u) => u.protocol !== 'data:').map((u) => u.host));
  assert.deepEqual([...hosts], ['127.0.0.1:8090']);
  console.log('TUTTO OK');
} finally {
  mock?.kill();
  const closed = new Promise((done) => edge.once('exit', done));
  browser.send('Browser.close').catch(() => {});
  await Promise.race([closed, sleep(5000)]);
  try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* resta nella cartella temporanea */ }
}
process.exit(process.exitCode);
