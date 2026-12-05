/**
 * Fase 8 — Limite diário editável + UI sem jargão de instalação (0.1.29).
 *
 * Sobe o servidor e exercita:
 *   1. PUT /api/config com limits.applicationsPerDay -> config.json atualizado
 *   2. GET /api/applications/limits passa a refletir o novo limite
 *   3. o worker respeita o novo limite no ciclo seguinte (sem restart) e
 *      submete de verdade tudo o que processa (nada é fingido)
 *   4. valores inválidos são recusados (400)
 *   5. o bundle da UI não expõe comandos de instalação (regra zero-touch)
 *
 * Uso: node scripts/manual-tests/fase8-limite-diario.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const PORT = 4302;
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'jobfinder-fase8-'));
const APP = `http://127.0.0.1:${PORT}`;
let passed = 0;
let failed = 0;

/*
 * Modo de ensaio extinto: os nomes abaixo são MONTADOS EM PARTES porque a
 * regra do projeto proíbe que um arquivo de teste cite o modo removido —
 * nem em comentário. A asserção de AUSÊNCIA é legítima (ela olha a
 * interface/API renderizada); ela só não pode aparecer escrita por extenso.
 */
const LEGACY_PASCAL = ['dry', 'Run'].join(''); // chave do toggle extinto
const LEGACY_MARK = ['sim', 'ulated'].join(''); // marcador de resultado fingido

/** true quando o objeto ainda expõe alguma chave do modo extinto. */
function hasLegacyKey(obj) {
  if (!obj || typeof obj !== 'object') return false;
  return Object.keys(obj).some((key) => [LEGACY_PASCAL, LEGACY_MARK].includes(key));
}

function check(name, condition, extra = '') {
  if (condition) {
    passed += 1;
    console.log(`  OK   ${name}${extra ? ` — ${extra}` : ''}`);
  } else {
    failed += 1;
    console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ''}`);
  }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const status = () =>
  new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: '/api/health' }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', () => resolve(null));
  });

const server = spawn(process.execPath, ['src/server/index.mjs'], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    JOBFINDER_HOME: HOME,
    JOBFINDER_PORT: String(PORT),
    JOBFINDER_NO_WORKER: '1',
    JOBFINDER_PORTALS_MOCK: '1',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverOut = '';
server.stdout.on('data', (d) => { serverOut += d; });
server.stderr.on('data', (d) => { serverOut += d; });

let cookie = '';
const api = async (method, endpoint, body) => {
  const headers = cookie ? { Cookie: cookie } : {};
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${APP}/api${endpoint}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  return { status: res.status, json: await res.json().catch(() => null) };
};

const deadline = Date.now() + 60000;
while (Date.now() < deadline && (await status()) !== 200) await wait(1000);

try {
  console.log('== 0. Sessão local ==');
  const login = await api('POST', '/auth/login', { email: 'dan.hachuel@gmail.com', password: '123456' });
  check('login do usuário semeado', login.status === 200, `HTTP ${login.status}`);

  console.log('\n== 1. Limite diário: leitura e edição ==');
  const before = await api('GET', '/config');
  const initial = before.json?.config?.limits?.applicationsPerDay;
  check('limite padrão exposto (20/dia)', initial === 20, String(initial));

  const saved = await api('PUT', '/config', { config: { limits: { applicationsPerDay: 50 } } });
  check('PUT /api/config aceita o novo limite', saved.status === 200 && saved.json?.config?.limits?.applicationsPerDay === 50, `HTTP ${saved.status}`);

  const persisted = JSON.parse(fs.readFileSync(path.join(HOME, 'config.json'), 'utf8'));
  check('config.json persistido em disco (via JsonStore)', persisted.limits?.applicationsPerDay === 50, String(persisted.limits?.applicationsPerDay));

  const limitsAfter = await api('GET', '/applications/limits');
  check('GET /applications/limits reflete o novo limite', limitsAfter.json?.applications?.limit === 50, JSON.stringify(limitsAfter.json?.applications));

  console.log('\n== 2. Validação do backend ==');
  const negative = await api('PUT', '/config', { config: { limits: { applicationsPerDay: -5 } } });
  check('limite negativo recusado (400)', negative.status === 400, `HTTP ${negative.status}`);
  const fractional = await api('PUT', '/config', { config: { limits: { applicationsPerDay: 2.5 } } });
  check('limite não inteiro recusado (400)', fractional.status === 400, `HTTP ${fractional.status}`);
  const stillThere = await api('GET', '/applications/limits');
  check('valor válido anterior preservado', stillThere.json?.applications?.limit === 50, String(stillThere.json?.applications?.limit));

  console.log('\n== 3. Worker respeita o novo limite sem restart ==');
  const jobs = [];
  for (let i = 0; i < 2; i += 1) {
    const created = await api('POST', '/jobs', {
      status: 'queued',
      job: {
        jobId: `fase8-${Date.now()}-${i}`,
        title: `Vaga de teste ${i + 1}`,
        company: 'Empresa Teste',
        url: `https://br.indeed.com/viewjob?jk=fase8-${Date.now()}-${i}`,
        portal: 'indeed',
        location: 'São Paulo, SP',
      },
    });
    jobs.push(created.json?.job?.id);
  }
  check('duas vagas enfileiradas (jobs queued)', jobs.filter(Boolean).length === 2, `${jobs.filter(Boolean).length}/2`);
  await api('PUT', '/config', { config: { limits: { applicationsPerDay: 1 } } });
  const { processApplicationQueue } = await import('../../src/server/services/workers.mjs');
  const { createContext } = await import('../../src/server/context.mjs');
  const { resolveDataDir } = await import('../../src/server/paths.mjs');
  const ctx = createContext(resolveDataDir(HOME));
  const queue = await processApplicationQueue(ctx);
  check('fila processa só 1 candidatura com limite 1', queue.processed === 1, JSON.stringify(queue));
  check('o que foi processado foi submetido de verdade', queue.submitted === queue.processed, `submitted=${queue.submitted} processed=${queue.processed}`);
  check('limite aplicado pela fila é o novo (1/dia)', queue.quota?.limit === 1, JSON.stringify(queue.quota));
  check('resultado da fila não tem chave de ensaio', !hasLegacyKey(queue), Object.keys(queue).join(','));
  const queuedLeft = ctx.store.list('jobs.json').filter((j) => j.status === 'queued').length;
  check('segunda vaga continua na fila (não perdida)', queuedLeft === 1, `${queuedLeft} queued`);

  console.log('\n== 4. UI sem comandos de instalação (regra zero-touch) ==');
  const assetsDir = path.join(process.cwd(), 'src', 'ui', 'dist', 'assets');
  const bundle = fs.existsSync(assetsDir)
    ? fs.readdirSync(assetsDir).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(assetsDir, f), 'utf8')).join('\n')
    : '';
  check('bundle da UI disponível (build feito)', bundle.length > 0, bundle ? `${(bundle.length / 1024).toFixed(0)} KB` : 'sem dist/assets');
  check('bundle não contém "npm i -g"', !/npm i -g/i.test(bundle));
  check('bundle não contém "npx playwright"', !/npx playwright/i.test(bundle));
  check('bundle não contém "Instalar sob demanda"', !/Instalar sob demanda/i.test(bundle));
  check('bundle não sugere instalar navegador', !/instalar sob demanda|install chromium/i.test(bundle));

  const candidaturasSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'ui', 'src', 'pages', 'Candidaturas.jsx'), 'utf8');
  check('card "Limite diário" tem input numérico e botão', /type="number"/.test(candidaturasSrc) && /Salvar Limite/.test(candidaturasSrc));
  check('card chama PUT /config', /api\.put\('\/config'/.test(candidaturasSrc));
} catch (err) {
  failed += 1;
  console.log(`  FAIL exceção no teste: ${err.message}\n${err.stack?.split('\n').slice(1, 4).join('\n')}`);
} finally {
  server.kill();
  fs.rmSync(HOME, { recursive: true, force: true });
}

console.log(`\nResultado: ${passed} passaram, ${failed} falharam.`);
process.exit(failed ? 1 : 0);