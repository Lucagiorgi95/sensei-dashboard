// Orchestratore finto, solo per sviluppare il tab. Avvio: node mock/orchestratore.mjs
//
// Il contratto fissa percorsi, Step e tipi di evento, ma non tutti i nomi dei campi.
// Questi, letti da dashboard/orchestratore.js, sono confermati (21/12/2026): l'orchestratore vero deve rispettarli.
//   /api/health      {ollama, sessione_locale, sessione_cloud, claude: bool, modello_planner, versione}
//   /api/runs        array dal più recente: {id, stato, richiesta_redatta, creato, durata_ms}
//   /api/runs/{id}   in più: passi[] (Step + filtro), filtro (totali), approvazioni[] in attesa {id, step_id, motivo, contenuto}
//   /api/chat        {conversation_id, run_id?, risposta?}
//   /api/stats       {passi_per_executor, sostituzioni, tempo_medio_ms}
//   step.output      data.testo = pezzo da aggiungere
//   chat.message     data = {message_id, role, delta} e alla fine {message_id, role, testo, fine: true}
// Non c'è un evento di fine run: lo stato del run va aggiornato prima di inviare l'ultimo step.finished o step.failed.
import http from 'node:http';

const PORT = 8765;
const runs = []; // dal più recente
const clients = new Set();
let counter = 0;
const newId = (prefix) => `${prefix}-${++counter}`;
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

const STEPS = [
  {
    titolo: 'Estrai nome del bucket e utenti dal documento', executor: 'local', durata_ms: 8400, token_in: 2140, token_out: 96,
    prompt: 'Leggi il documento del cliente e restituisci bucket, progetto e utenti in JSON.',
    output: '{"bucket": "<GCS_BUCKET>", "progetto": "<GCP_PROJECT>", "utenti": ["<EMAIL_1>", "<EMAIL_2>"]}',
    filtro: { email: 2, nomi_cliente: 1, strutturati: 3 },
  },
  {
    titolo: 'Scrivi il modulo Terraform', executor: 'cloud', durata_ms: 21300, token_in: 860, token_out: 1240,
    prompt: 'Scrivi un modulo Terraform per il bucket <GCS_BUCKET> nel progetto <GCP_PROJECT>.\nAccesso in lettura a <EMAIL_1> e <EMAIL_2>, solo dalla rete <IP_1>.',
    // L'HTML serve a controllare che la pagina lo mostri come testo.
    output: 'resource "google_storage_bucket" "dati" {\n  name     = "<GCS_BUCKET>"\n  project  = "<GCP_PROJECT>"\n  location = "EU"\n}\n# <img src=x onerror="document.title=\'iniezione\'">',
    filtro: { ip: 1, email: 2, token: 1, denylist: 2 },
  },
  { titolo: 'Genera i comandi con i valori veri', executor: 'mechanical', durata_ms: 35, output: 'Scritto lavoro-riservato/output/comandi.sh' },
  {
    titolo: 'Rivedi e approva i comandi', executor: 'human',
    contenuto: 'gh pr create --title "Bucket <GCS_BUCKET>"\nterraform apply -var "project=<GCP_PROJECT>"',
  },
];

const sum = (counts) => counts.reduce((all, one) => {
  for (const [k, n] of Object.entries(one ?? {})) all[k] = (all[k] ?? 0) + n;
  return all;
}, {});

function emit(run_id, type, data = {}, step_id) {
  const line = `data: ${JSON.stringify({ id: newId('ev'), ts: new Date().toISOString(), run_id, type, step_id, data })}\n\n`;
  for (const c of clients) if (!c.run || c.run === run_id) c.res.write(line);
}

function createRun(text, ms) {
  const id = newId('run');
  const run = { id, stato: 'planning', richiesta_redatta: text, creato: new Date().toISOString(), durata_ms: null, passi: [], approvazioni: [] };
  runs.unshift(run);
  emit(id, 'run.created', { richiesta_redatta: text });
  return { run, finished: execute(run, ms) };
}

async function execute(run, ms) {
  await wait(ms);
  const ids = STEPS.map((_, i) => `${run.id}-p${i + 1}`);
  run.passi = STEPS.map((s, i) => ({
    id: ids[i], run_id: run.id, titolo: s.titolo, executor: s.executor, depends_on: i ? [ids[i - 1]] : [], stato: 'pending',
    prompt_inviato: null, output_filtrato: null, durata_ms: null, token_in: null, token_out: null, filtro: {},
  }));
  run.stato = 'running';
  emit(run.id, 'plan.created', { passi: run.passi });

  for (const [i, step] of run.passi.entries()) {
    if (run.stato !== 'running') return;
    const sample = STEPS[i];
    if (step.executor === 'human') {
      step.stato = 'waiting';
      run.stato = 'waiting_approval';
      const approval = { id: newId('app'), step_id: step.id, motivo: 'Effetto esterno: lo esegui tu dopo la revisione.', contenuto: sample.contenuto };
      run.approvazioni.push(approval);
      emit(run.id, 'approval.requested', approval, step.id);
      return;
    }
    if (sample.filtro) {
      step.filtro = sample.filtro;
      emit(run.id, 'filter.applied', { conteggi: sample.filtro }, step.id);
    }
    step.stato = 'running';
    step.prompt_inviato = sample.prompt ?? null;
    step.output_filtrato = '';
    emit(run.id, 'step.started', {}, step.id);
    for (const testo of sample.output.match(/[^]{1,24}/g)) {
      await wait(ms / 8);
      if (run.stato !== 'running') return;
      step.output_filtrato += testo;
      emit(run.id, 'step.output', { testo }, step.id);
    }
    Object.assign(step, { stato: 'done', durata_ms: sample.durata_ms, token_in: sample.token_in ?? null, token_out: sample.token_out ?? null });
    emit(run.id, 'step.finished', { durata_ms: step.durata_ms }, step.id);
  }
}

function close(run, stato) {
  run.stato = stato;
  run.approvazioni = [];
  run.durata_ms = run.passi.reduce((n, p) => n + (p.durata_ms ?? 0), 0);
}

function decide(run, approval, decision) {
  const step = run.passi.find((p) => p.id === approval.step_id);
  const ok = decision === 'approve';
  step.stato = ok ? 'done' : 'failed';
  step.output_filtrato = ok ? 'Approvato.' : 'Rifiutato.';
  close(run, ok ? 'done' : 'failed');
  emit(run.id, 'approval.resolved', { id: approval.id, decision }, step.id);
  emit(run.id, ok ? 'step.finished' : 'step.failed', {}, step.id);
}

async function answer(question) {
  const text = /cloud/i.test(question)
    ? 'Ho mandato al cloud solo la scrittura del modulo Terraform: i valori del cliente erano già sostituiti da segnaposto come <GCS_BUCKET>.'
    : `Ci sono ${runs.length} run. L'ultimo, "${runs[0].richiesta_redatta}", è nello stato ${runs[0].stato}.`;
  const message_id = newId('msg');
  for (const delta of text.match(/\S+\s*/g)) {
    await wait(60);
    emit(null, 'chat.message', { message_id, role: 'assistant', delta });
  }
  emit(null, 'chat.message', { message_id, role: 'assistant', testo: text, fine: true });
}

const summary = ({ id, stato, richiesta_redatta, creato, durata_ms }) => ({ id, stato, richiesta_redatta, creato, durata_ms });

function stats() {
  const steps = runs.flatMap((r) => r.passi);
  const timed = steps.filter((p) => p.durata_ms != null);
  return {
    passi_per_executor: sum(steps.map((p) => ({ [p.executor]: 1 }))),
    sostituzioni: sum(steps.map((p) => p.filtro)),
    tempo_medio_ms: timed.length ? timed.reduce((n, p) => n + p.durata_ms, 0) / timed.length : null,
  };
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1');
  const [, , what, id, action] = url.pathname.split('/');
  const json = (body, status = 200) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const run = runs.find((r) => r.id === id);

  if (req.method === 'GET') {
    if (what === 'health') {
      return json({ ollama: true, claude: true, sessione_locale: true, sessione_cloud: true, modello_planner: 'qwen3.5:9b-cc', versione: 'mock' });
    }
    if (what === 'stats') return json(stats());
    if (what === 'runs' && !id) return json(runs.map(summary));
    if (what === 'runs' && run) return json({ ...run, filtro: sum(run.passi.map((p) => p.filtro)) });
    if (what === 'stream') {
      const client = { res, run: url.searchParams.get('run_id') };
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.flushHeaders();
      clients.add(client);
      res.on('close', () => clients.delete(client));
      return;
    }
  } else if (req.method === 'POST') {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || '{}');
    if (what === 'chat') {
      const conversation_id = body.conversation_id ?? newId('conv');
      if (/\?$|^riassumi/i.test(body.message.trim())) {
        answer(body.message);
        return json({ conversation_id });
      }
      return json({ conversation_id, run_id: createRun(body.message, 1000).run.id });
    }
    if (what === 'approvals') {
      const owner = runs.find((r) => r.approvazioni.some((a) => a.id === id));
      if (!owner) return json({ detail: 'approvazione non trovata' }, 404);
      decide(owner, owner.approvazioni.find((a) => a.id === id), body.decision);
      return json({ ok: true });
    }
    if (what === 'runs' && run && action === 'cancel') {
      for (const p of run.passi) if (['running', 'waiting'].includes(p.stato)) p.stato = 'failed';
      close(run, 'cancelled');
      emit(run.id, 'step.failed', { errore: 'run annullato' });
      return json({ ok: true });
    }
  }
  json({ detail: 'non trovato' }, 404);
}

// Un run già concluso e uno fermo sull'approvazione.
const first = createRun('Rivedi il runbook di <NOME_CLIENTE>', 0);
await first.finished;
decide(first.run, first.run.approvazioni[0], 'approve');
await createRun('Crea il bucket per <NOME_CLIENTE> con accesso in lettura', 0).finished;

http.createServer((req, res) => handle(req, res).catch((err) => {
  console.error(err);
  res.writeHead(500).end();
})).listen(PORT, '127.0.0.1', () => console.log(`Orchestratore finto su http://127.0.0.1:${PORT} (Ctrl+C per fermarlo)`));
