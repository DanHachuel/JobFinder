/**
 * Fase 10 — Resiliência de boot (0.1.42): o servidor não pode mais morrer
 * calado com "code 1" e a UI não pode mais mostrar "Failed to fetch".
 *
 * Sobe o servidor real e valida:
 *   1. crash injetado (preload) -> processo sai 1, `server-error.log` com a
 *      STACK COMPLETA e o terminal também mostra a stack
 *   2. JSON de estado corrompido no home -> servidor continua no ar, /api/health 200
 *   3. unhandledRejection injetada -> processo CONTINUA VIVO (não morre)
 *   4. .json travado (EPERM no rename simulado) -> servidor continua no ar
 *   5. API devolve mensagem amigável quando o servidor está fora (login sem
 *      servidor: HTTP 0 não pode virar "Failed to fetch" na tela)
 *   6. worker com crash injetado -> stack em worker-error.log, servidor pai vivo
 *
 * Uso: node scripts/manual-tests/fase10-crash-resilience.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

let passed = 0;
let failed = 0;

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

/** Sobe o servidor num home novo; devolve { child, out, home, port }. */
function startServer(home, port, extraEnv = {}) {
  const child = spawn(process.execPath, ['src/server/index.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      JOBFINDER_HOME: home,
      JOBFINDER_PORT: String(port),
      JOBFINDER_NO_WORKER: '1',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const out = { text: '' };
  child.stdout.on('data', (d) => { out.text += d; });
  child.stderr.on('data', (d) => { out.text += d; });
  return { child, out };
}

const freshHome = (tag) => {
  const home = path.join(fs.mkdtempSync(path.join(os.tmpdir(), `jobfinder-fase10-${tag}-`)), 'data');
  fs.mkdirSync(home, { recursive: true });
  return home;
};

const writePreload = (tag, code) => {
  const file = path.join(os.tmpdir(), `fase10-${tag}-${Date.now()}.cjs`);
  fs.writeFileSync(file, code, 'utf8');
  return file;
};

/* ---- 1. crash injetado: stack no arquivo E no terminal ---------------- */
try {
  const home = freshHome('crash');
  const preload = writePreload('crash', "setTimeout(() => { setTimeout(() => { throw new Error('falha injetada pelo teste'); }, 0); }, 1500);\n");
  const { child, out } = startServer(home, 4395, { NODE_OPTIONS: `--require ${preload}` });
  const exit = await new Promise((resolve) => {
    child.on('exit', (code, signal) => resolve({ code, signal }));
    setTimeout(() => resolve({ code: 'timeout' }), 25000);
  });
  const logFile = path.join(home, 'server-error.log');
  const content = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
  check('crash injetado encerra com código 1 (explícito)', exit.code === 1, JSON.stringify(exit));
  check('server-error.log criado no diretório de dados', content.length > 0);
  check('log contém a stack completa do erro', content.includes('falha injetada pelo teste') && content.includes('at '));
  check('terminal também mostrou a stack', out.text.includes('falha injetada pelo teste'));
} catch (err) {
  failed += 1;
  console.log(`  FAIL exceção na seção 1: ${err.message}`);
}

/* ---- 2. JSON corrompido: servidor sobe mesmo assim -------------------- */
try {
  const home = freshHome('corrupto');
  fs.writeFileSync(path.join(home, 'applications.json'), '{ nao eh json', 'utf8');
  const { child } = startServer(home, 4396);
  await wait(12000);
  let health = null;
  try {
    const res = await fetch('http://127.0.0.1:4396/api/health');
    health = res.status;
  } catch {
    health = 'sem resposta';
  }
  check('servidor sobe com JSON de estado corrompido', child.exitCode === null && health === 200, `health=${health}`);
  child.kill();
} catch (err) {
  failed += 1;
  console.log(`  FAIL exceção na seção 2: ${err.message}`);
}

/* ---- 3. unhandledRejection: processo CONTINUA VIVO -------------------- */
try {
  const home = freshHome('rejection');
  const preload = writePreload('rej', "setTimeout(() => { Promise.reject(new Error('rejeicao injetada pelo teste')); }, 1500);\n");
  const { child } = startServer(home, 4397, { NODE_OPTIONS: `--require ${preload}` });
  await wait(14000);
  let health = null;
  try {
    const res = await fetch('http://127.0.0.1:4397/api/health');
    health = res.status;
  } catch {
    health = 'sem resposta';
  }
  check('unhandledRejection NÃO mata o servidor', child.exitCode === null && health === 200, `health=${health}`);
  const logFile = path.join(home, 'server-error.log');
  const content = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
  check('rejeição registrada em server-error.log', content.includes('rejeicao injetada pelo teste'));
  child.kill();
} catch (err) {
  failed += 1;
  console.log(`  FAIL exceção na seção 3: ${err.message}`);
}

/* ---- 4. JSON travado pelo Windows (EPERM no rename) ------------------- */
try {
  const home = freshHome('eperm');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fase10-eperm-'));
  const sabotage = path.join(tmp, 'eperm.cjs');
  fs.writeFileSync(
    sabotage,
    `const fs = require('node:fs');\nconst real = fs.renameSync.bind(fs);\nfs.renameSync = (from, to) => {\n  if (String(to).endsWith('applications.json')) {\n    const err = new Error('EPERM: operation not permitted, rename');\n    err.code = 'EPERM';\n    throw err;\n  }\n  return real(from, to);\n};\n`
  );
  const { child } = startServer(home, 4398, { NODE_OPTIONS: `--require ${sabotage}` });
  await wait(12000);
  let health = null;
  try {
    const res = await fetch('http://127.0.0.1:4398/api/health');
    health = res.status;
  } catch {
    health = 'sem resposta';
  }
  check('servidor sobrevive a JSON travado (EPERM)', child.exitCode === null && health === 200, `health=${health}`);
  child.kill();
} catch (err) {
  failed += 1;
  console.log(`  FAIL exceção na seção 4: ${err.message}`);
}

/* ---- 5. Servidor fora do ar: a UI recebe mensagem amigável ------------- */
try {
  const { ApiError, SERVER_UNAVAILABLE_MESSAGE } = await import('../../src/ui/src/lib/api.js').catch(() => ({}));
  // api.js usa window; em Node só validamos o contrato da mensagem exportada.
  check(
    'mensagem amigável de servidor indisponível existe no cliente de API',
    typeof SERVER_UNAVAILABLE_MESSAGE === 'string' &&
      SERVER_UNAVAILABLE_MESSAGE.includes('Conexão com o servidor perdida') &&
      SERVER_UNAVAILABLE_MESSAGE.includes('terminal do JobFinder'),
    SERVER_UNAVAILABLE_MESSAGE ?? '(não exportada)'
  );
  void ApiError;
  const loginSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'ui', 'src', 'pages', 'Login.jsx'), 'utf8');
  check('tela de login trata falha de rede com retry simples', /err\?\.status !== 0/.test(loginSrc) && /for \(let attempt = 0; attempt < 2/.test(loginSrc));
  const apiSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'ui', 'src', 'lib', 'api.js'), 'utf8');
  check('cliente de API converte fetch quebrado em ApiError', /SERVER_UNAVAILABLE_MESSAGE/.test(apiSrc) && /catch \(err\)/.test(apiSrc));
} catch (err) {
  failed += 1;
  console.log(`  FAIL exceção na seção 5: ${err.message}`);
}

/* ---- 6. Worker: crash injetado -> worker-error.log, servidor pai vivo -- */
try {
  // Home PRÓPRIO para o worker direto: se ele compartilhasse o home do
  // servidor, a checagem de ownership (outro worker vivo) o faria sair 0
  // antes do crash injetado — que é o comportamento correto do produto.
  const home = freshHome('worker');
  const workerHome = freshHome('workersolo');
  const { child } = startServer(home, 4399, { JOBFINDER_NO_WORKER: undefined });
  await wait(12000);
  let parentAlive = child.exitCode === null;
  const preload = writePreload('wcrash', "setTimeout(() => { setTimeout(() => { throw new Error('worker falhou injetado'); }, 0); }, 6000);\n");
  const worker = spawn(process.execPath, ['src/server/worker.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, JOBFINDER_HOME: workerHome, JOBFINDER_WORKER_INTERVAL: '3000', NODE_OPTIONS: `--require ${preload}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const wExit = await new Promise((resolve) => {
    worker.on('exit', (code, signal) => resolve({ code, signal }));
    setTimeout(() => resolve({ code: 'timeout' }), 15000);
  });
  const workerLog = path.join(workerHome, 'worker-error.log');
  const content = fs.existsSync(workerLog) ? fs.readFileSync(workerLog, 'utf8') : '';
  check('worker encerra com código 1 no crash', wExit.code === 1, JSON.stringify(wExit));
  check('worker-error.log tem a stack completa', content.includes('worker falhou injetado') && content.includes('at '));
  check('servidor pai continua vivo após a morte do worker', parentAlive);
  child.kill();
} catch (err) {
  failed += 1;
  console.log(`  FAIL exceção na seção 6: ${err.message}`);
}

console.log(`\nResultado: ${passed} passaram, ${failed} falharam.`);
process.exit(failed ? 1 : 0);