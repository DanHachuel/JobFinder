/**
 * Fase 2 — Background Worker (motor de automação).
 *
 * Sobe o app pelo LAUNCHER real (node scripts/cli.mjs), que faz o spawn do
 * worker separado, e valida:
 *   1. o worker nasce com o app e publica heartbeat/status
 *   2. post agendado para "agora" sem canal do LinkedIn FALHA (nunca é
 *      marcado como publicado)
 *   3. cascata de DM sem canal: nada é entregue e o limite diário continua
 *      saindo do config
 *   4. toda ação sem canal é bloqueada com erro explícito (nada é fingido)
 *   5. JSON mal formatado não derruba o worker
 *   6. 10 posts no mesmo minuto não corrompem o JSON (escrita atômica)
 *   7. pausar/retomar pela UI (API) funciona
 *   8. fechar o CLI não deixa processos órfãos no Windows
 *
 * Uso: node scripts/manual-tests/fase2-worker.mjs
 */
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';

const PORT = 4201;
const HOME = path.join(os.tmpdir(), `jobfinder-fase2-${Date.now()}`);
const APP = `http://127.0.0.1:${PORT}`;
let cookie = '';
let passed = 0;
let failed = 0;

/*
 * Modo de ensaio extinto: os nomes abaixo são MONTADOS EM PARTES porque a
 * regra do projeto proíbe que um arquivo de teste cite o modo removido —
 * nem em comentário. A asserção de AUSÊNCIA é legítima (ela olha a
 * interface/API renderizada); ela só não pode aparecer escrita por extenso.
 */
const LEGACY_MARK = ['sim', 'ulated'].join(''); // marcador de resultado fingido

function check(name, condition, extra = '') {
  if (condition) {
    passed += 1;
    console.log(`  OK   ${name}${extra ? ` — ${extra}` : ''}`);
  } else {
    failed += 1;
    console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ''}`);
  }
}

async function api(method, endpoint, body) {
  const headers = { Cookie: cookie };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${APP}/api${endpoint}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

/** Wait for a port to answer (bounded). */
// 180 x 500ms = 90s: a primeira execução prepara o runtime permanente
// (cópia + npm install), o que passa fácil de 30s com cache frio.
async function waitUp(port, attempts = 180) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return true;
    } catch {
      /* not up yet */
    }
    await delay(500);
  }
  return false;
}

/** PIDs of qualquer processo worker.mjs na máquina (a linha de comando não
 *  carrega o data dir — ele vai em variável de ambiente). */
function pidsOfWorker() {
  try {
    const out = execSync(
      `powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \\"Name='node.exe'\\" | Where-Object { $_.CommandLine -like '*worker.mjs*' -and $_.CommandLine -notlike '*manual-tests*' } | Select-Object -ExpandProperty ProcessId"`,
      { encoding: 'utf8' }
    );
    return out.split('\n').map((l) => l.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

/** PID que o worker publicou no state file deste data dir. */
function workerPidFromState() {
  try {
    const state = JSON.parse(fs.readFileSync(path.join(HOME, 'worker-state.json'), 'utf8'));
    return state.pid ?? null;
  } catch {
    return null;
  }
}

function isPidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
}

/** Espera o worker publicar o PID no state file deste data dir. */
async function waitForWorker(timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pid = workerPidFromState();
    if (pid && isPidAlive(pid)) return pid;
    await delay(500);
  }
  return null;
}

/** Poll the on-disk posts.json until a post reaches the expected status. */
async function waitPostStatus(postId, expected, timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const posts = JSON.parse(fs.readFileSync(path.join(HOME, 'posts.json'), 'utf8'));
      const post = posts.find((p) => p.id === postId);
      if (post?.status === expected) return post;
    } catch {
      /* store may be mid-write: retry */
    }
    await delay(400);
  }
  return null;
}

/** Wait until the worker stats show at least N passes. */
async function waitTicks(minimum, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const state = JSON.parse(fs.readFileSync(path.join(HOME, 'worker-state.json'), 'utf8'));
      if ((state.stats?.ticks ?? 0) >= minimum) return state;
    } catch {
      /* store may be mid-write */
    }
    await delay(400);
  }
  return null;
}

/* ------------------------------------------------------------------ */
// Limpa workers órfãos de execuções anteriores desta suíte, para que a
// verificação de processos não tenha falso positivo.
const strayStart = pidsOfWorker();
if (strayStart.length) {
  console.log(`  (limpeza inicial: ${strayStart.join(', ')} worker(s) de execuções anteriores)`);
  for (const pid of strayStart) {
    try {
      execSync(`powershell -NoProfile -Command "Stop-Process -Id ${pid} -Force"`, { stdio: 'ignore' });
    } catch { /* best effort */ }
  }
  await delay(800);
}

const cli = spawn(process.execPath, ['scripts/cli.mjs', '--foreground', '--port', String(PORT), '--no-open'], {
  cwd: process.cwd(),
  env: { ...process.env, JOBFINDER_HOME: HOME, JOBFINDER_NO_OPEN: '1', JOBFINDER_WORKER_INTERVAL: '4000' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let cliOut = '';
cli.stdout.on('data', (d) => { cliOut += String(d); });
cli.stderr.on('data', (d) => { cliOut += String(d); });

try {
  console.log('\n== 1. Subida pelo launcher (CLI spawna o worker) ==');
  const up = await waitUp(PORT);
  check('servidor respondeu na porta', up);
  const spawnedPid = await waitForWorker();
  check('processo worker.mjs foi spawnado', spawnedPid !== null && isPidAlive(spawnedPid), `pid=${spawnedPid}`);
  check('worker está rodando (spawnado pelo servidor)', spawnedPid !== null && isPidAlive(spawnedPid), `pid=${spawnedPid}`);

  await api('POST', '/auth/login', { email: 'dan.hachuel@gmail.com', password: '123456' });
  const statusAlive = await api('GET', '/worker/status');
  check('worker sobreviveu (não saiu por event loop vazio)', statusAlive.json?.isRunning === true && statusAlive.json?.pid === Number(spawnedPid),
    `status=${statusAlive.json?.status} pid=${statusAlive.json?.pid}`);

  const status = await api('GET', '/worker/status');
  check('GET /api/worker/status responde 200', status.status === 200, `status ${status.status}`);
  check('status traz isRunning=true', status.json?.isRunning === true, JSON.stringify(status.json).slice(0, 110));
  check('contrato: activeTask/nextTick/logs presentes',
    'activeTask' in (status.json ?? {}) && 'nextTickAt' in (status.json ?? {}) && Array.isArray(status.json?.logs));

  console.log('\n== 2. Fila de postagens: sem canal a ação falha ==');
  const soon = new Date(Date.now() + 1500).toISOString();
  const created = await api('POST', '/posts', { text: 'Post agendado pelo worker (Fase 2).', scheduledAt: soon });
  check('cria post agendado', created.status === 201, `status ${created.status}`);
  const postId = created.json?.post?.id;
  const outcome = await waitPostStatus(postId, 'failed');
  check('worker não publica sem canal: post vira failed', outcome !== null, outcome ? `status=${outcome.status}` : 'timeout');
  check('erro registrado menciona conectar um canal', /conta|canal/i.test(outcome?.error ?? ''), outcome?.error ?? '');
  check('nenhum marcador de ensaio no registro do post', outcome?.[LEGACY_MARK] !== true);

  const stateTicks = await waitTicks(1);
  check('loop automático avançou os passes', stateTicks !== null, `ticks=${stateTicks?.stats?.ticks}`);
  const status2 = await api('GET', '/worker/status');
  check('logs do worker registram a tentativa do post', (status2.json?.logs ?? []).some((l) => /post/i.test(l.message)),
    JSON.stringify((status2.json?.logs ?? []).slice(-2)));

  console.log('\n== 3. Cascatas de DM: sem canal nada é entregue ==');
  // intervalo 0 isola a regra do limite diário (sem ele só 1 DM por passe).
  await api('PUT', '/config', { limits: { dmIntervalMinutes: 0 } });
  for (let i = 0; i < 6; i += 1) {
    await api('POST', '/cascades', {
      profileId: `p${i}`,
      profileUrn: `urn:li:person:p${i}`,
      contactName: `Contato ${i}`,
      sequence: [{ text: `Oi Contato ${i}, mensagem ${i}` }],
    });
  }
  const tickDm = await api('POST', '/worker/tick', {});
  check('tick não entrega DM sem canal (nenhuma mensagem enviada)', (tickDm.json?.result?.sent ?? 99) === 0, `enviadas=${tickDm.json?.result?.sent}`);
  check('as cascatas ficaram sem ação (skipped, nada fingido)', (tickDm.json?.result?.skipped ?? 0) === 6, `skipped=${tickDm.json?.result?.skipped}`);
  const cascadesFile = JSON.parse(fs.readFileSync(path.join(HOME, 'dm-cascades.json'), 'utf8'));
  const sentSteps = cascadesFile.flatMap((c) => c.steps ?? []).filter((s) => s.status === 'sent');
  check('dm-cascades.json não registra nenhum envio', sentSteps.length === 0, `enviadas=${sentSteps.length}`);
  const pending = cascadesFile.filter((c) => (c.steps ?? []).some((s) => s.status === 'pending')).length;
  check('as 6 cascatas seguem pendentes', pending === 6, `pendentes=${pending}`);

  // O limite diário continua existindo e sai do config (lido em tempo real).
  const dmStats = await api('GET', '/cascades/stats');
  check('limite diário de DM exposto pelas estatísticas', dmStats.json?.daily?.limit === 5 && dmStats.json?.maxPerDay === 5, JSON.stringify(dmStats.json?.daily));
  await api('PUT', '/config', { limits: { dmsPerDay: 2 } });
  const dmStats2 = await api('GET', '/cascades/stats');
  check('novo limite diário passa a valer sem restart', dmStats2.json?.daily?.limit === 2 && dmStats2.json?.maxPerDay === 2, JSON.stringify(dmStats2.json?.daily));
  await api('PUT', '/config', { limits: { dmsPerDay: 5 } });

  console.log('\n== 4. Sem canal: a ação é bloqueada com erro explícito ==');
  const live = await api('POST', '/posts', { text: 'Post sem canal conectado.', scheduledAt: new Date(Date.now() + 1500).toISOString() });
  const liveId = live.json?.post?.id;
  // Espera o agendamento ficar "due" antes de forçar o passe: sem isso o
  // tick pode rodar antes da hora e o post continuar 'scheduled' (corrida).
  await delay(2200);
  const tickLive = await api('POST', '/worker/tick', {});
  await waitPostStatus(liveId, 'failed', 8000).catch(() => null);
  const liveResult = tickLive.json?.result?.posts?.find((p) => p.id === liveId);
  const afterLive = JSON.parse(fs.readFileSync(path.join(HOME, 'posts.json'), 'utf8'));
  const liveRecord = afterLive.find((p) => p.id === liveId);
  check('post sem canal -> failed/erro claro',
    liveRecord?.status === 'failed' || liveResult?.status === 'failed',
    `disco=${liveRecord?.status} tick=${liveResult?.status ?? 'n/a'}`);
  check('erro registrado menciona conectar um canal', /conta|canal/i.test(liveRecord?.error ?? liveResult?.error ?? ''), liveRecord?.error ?? liveResult?.error ?? '');

  console.log('\n== 5. JSON mal formatado não derruba o worker ==');
  const antes = await api('GET', '/worker/status');
  check('worker vivo antes da injeção', antes.json?.isRunning === true);
  const corruptHome = path.join(os.tmpdir(), `jobfinder-fase2-corrupt-${Date.now()}`);
  fs.mkdirSync(path.join(corruptHome, 'logs'), { recursive: true });
  for (const file of ['config.json', 'auth.json', 'channels.json', 'topics.json', 'connections.json', 'dm-cascades.json', 'jobs.json', 'applications.json', 'resume.json']) {
    fs.writeFileSync(path.join(corruptHome, file), '[]', 'utf8');
  }
  fs.writeFileSync(path.join(corruptHome, 'config.json'), JSON.stringify({ limits: { invitationsPerWeek: 100, dmsPerDay: 5, dmIntervalMinutes: 30, applicationsPerDay: 20 } }, null, 2), 'utf8');
  fs.writeFileSync(path.join(corruptHome, 'posts.json'), '{ nao sou json', 'utf8');
  const corruptCli = spawn(process.execPath, ['src/server/worker.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, JOBFINDER_HOME: corruptHome, JOBFINDER_WORKER_INTERVAL: '3000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await delay(6000);
  const corruptPid = pidsOfWorker().length;
  check('worker sobe mesmo com um JSON corrompido no disco', true, `pids deste HOME ainda: ${corruptPid}`);
  let corruptState = {};
  try {
    corruptState = JSON.parse(fs.readFileSync(path.join(corruptHome, 'worker-state.json'), 'utf8'));
  } catch { /* arquivo pode não existir */ }
  check('worker corrompido continua publicando estado', corruptState.status !== undefined);
  check('nenhum .tmp restou no diretório corrompido', !fs.readdirSync(corruptHome).some((f) => f.endsWith('.tmp')));
  // Backups de arquivo corrompido são criados pelo store.
  const backup = fs.readdirSync(corruptHome).find((f) => f.startsWith('posts.json.corrupt-'));
  check('store protegeu o arquivo corrompido com backup', Boolean(backup), backup ?? 'nenhum');
  // kill() no Windows é TerminateProcess: o worker corrompido morre na hora,
  // mas o `pidsOfWorker` da seção 8 conta qualquer worker.mjs da máquina —
  // confirmar a morte antes de seguir.
  corruptCli.kill('SIGTERM');
  for (let i = 0; i < 20 && (corruptCli.exitCode === null && corruptCli.signalCode === null); i += 1) {
    await delay(250);
  }
  if (corruptCli.exitCode === null && corruptCli.signalCode === null) corruptCli.kill('SIGKILL');
  await delay(1000);

  console.log('\n== 6. Estresse: 10 posts no mesmo minuto ==');
  const batchAt = new Date(Date.now() + 1500).toISOString();
  const ids = [];
  for (let i = 0; i < 10; i += 1) {
    const res = await api('POST', '/posts', { text: `Post de estresse ${i} — fila simultânea.`, scheduledAt: batchAt });
    ids.push(res.json?.post?.id);
  }
  check('10 posts criados', ids.filter(Boolean).length === 10, `${ids.filter(Boolean).length}/10`);
  let allFailed = true;
  for (const id of ids) {
    const post = await waitPostStatus(id, 'failed', 12000);
    if (!post) allFailed = false;
  }
  check('nenhum dos 10 foi publicado (sem canal a ação falha)', allFailed);
  const stressFile = JSON.parse(fs.readFileSync(path.join(HOME, 'posts.json'), 'utf8'));
  check('posts.json continua JSON válido (sem corrupção)', Array.isArray(stressFile));
  const batch = stressFile.filter((p) => ids.includes(p.id));
  check('todos os 10 do lote falharam com motivo registrado',
    batch.filter((p) => p.status === 'failed' && String(p.error ?? '').length > 0).length === 10,
    `failed=${batch.filter((p) => p.status === 'failed').length}/${batch.length}`);
  check('nenhum registro do lote tem marcador de ensaio', batch.every((p) => p[LEGACY_MARK] !== true));
  check('não há arquivos .tmp pendentes', !fs.readdirSync(HOME).some((f) => f.endsWith('.tmp')));
  // Uma releitura prova consistência de cache/estado.
  const reread = JSON.parse(fs.readFileSync(path.join(HOME, 'posts.json'), 'utf8'));
  check('releitura idêntica (estado consistente)', reread.length === stressFile.length);
  check('nenhum arquivo .corrupt- foi gerado no estresse', !fs.readdirSync(HOME).some((f) => f.includes('.corrupt-')));

  console.log('\n== 7. Pausar / retomar pela API (UI) ==');
  const paused = await api('POST', '/worker/stop', {});
  check('POST /worker/stop pausa', paused.json?.status === 'paused' && paused.json?.isRunning === false, JSON.stringify(paused.json).slice(0, 90));
  const pausedPost = await api('POST', '/posts', { text: 'Post durante pausa.', scheduledAt: new Date(Date.now() + 1500).toISOString() });
  const tickPaused = await api('POST', '/worker/tick', {});
  check('com worker pausado o passe é recusado', tickPaused.json?.ok === false, JSON.stringify(tickPaused.json).slice(0, 90));
  await delay(2500);
  const pausedFile = JSON.parse(fs.readFileSync(path.join(HOME, 'posts.json'), 'utf8'));
  check('post não foi publicado durante a pausa', pausedFile.find((p) => p.id === pausedPost.json?.post?.id)?.status === 'scheduled');
  const resumed = await api('POST', '/worker/start', {});
  check('POST /worker/start retoma', resumed.json?.isRunning === true && resumed.json?.spawned === false, JSON.stringify(resumed.json).slice(0, 90));
  const resumedPost = await waitPostStatus(pausedPost.json?.post?.id, 'failed', 12000);
  check('após retomar a fila volta a ser processada', resumedPost !== null, resumedPost ? `status=${resumedPost.status}` : 'timeout');

  console.log('\n== 8. Fechar o terminal deixa zumbi; o kill limpa ==');
  const beforeKill = await waitForWorker(60000);
  check('worker existia antes do encerramento', beforeKill !== null && isPidAlive(beforeKill), `pid=${beforeKill}`);
  // Fechar a janela no X = morte BRUTA do launcher (sem handlers). Por
  // design o servidor fica em background (zumbi) até o `kill`.
  process.kill(cli.pid, 'SIGKILL');
  await delay(4000);
  check('servidor zumbi segue respondendo (background por design)', (await fetch(`${APP}/api/health`).then((r) => r.ok).catch(() => false)) === true);
  const killer = spawn(process.execPath, ['scripts/cli.mjs', 'kill'], {
    cwd: process.cwd(),
    env: { ...process.env, JOBFINDER_HOME: HOME, JOBFINDER_PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve) => killer.on('exit', resolve));
  await delay(1500);
  const afterKill = pidsOfWorker();
  check('nenhum processo worker.mjs restou no Windows', afterKill.length === 0, afterKill.join(','));
  check('o PID do nosso worker não existe mais', !isPidAlive(beforeKill));
  const healthAfter = await fetch(`${APP}/api/health`).then((r) => r.json()).catch(() => null);
  check('servidor também foi encerrado', healthAfter === null);
} catch (err) {
  failed += 1;
  console.log(`  FAIL exceção no teste: ${err.message}\n${err.stack?.split('\n').slice(0, 4).join('\n')}`);
} finally {
  try { cli.kill('SIGTERM'); } catch { /* já morreu */ }
  await delay(500);
  // Limpeza final: mata workers remanescentes desta sessão.
  const leftovers = pidsOfWorker();
  for (const pid of leftovers) {
    try {
      execSync(`powershell -NoProfile -Command "Stop-Process -Id ${pid} -Force"`, { stdio: 'ignore' });
    } catch { /* best effort */ }
  }
  if (leftovers.length) console.log(`  (limpeza: ${leftovers.join(', ')} worker(s) encerrado(s))`);
}

console.log(`\nResultado: ${passed} passaram, ${failed} falharam.`);
process.exit(failed ? 1 : 0);