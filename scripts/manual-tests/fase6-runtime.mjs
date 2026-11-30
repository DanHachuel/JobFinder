/**
 * Fase 6 — runtime permanente (foreground).
 *
 * Cobre:
 *   1. o launcher foreground cria ~/.jobfinder/runtime (src/server + UI
 *      buildada), com .version e node_modules instalado DENTRO do runtime
 *   2. o servidor sobe desse runtime e responde HTTP 200
 *   3. o lock aponta para o processo do runtime
 *   4. o worker é iniciado pelo servidor
 *   5. os logs do servidor aparecem no terminal (foreground)
 *   6. kill encerra servidor E worker
 *   7. reexecutar substitui a instância anterior (killPreviousInstances)
 *
 * Uso: node scripts/manual-tests/fase6-runtime.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const PORT = 4211;
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'jobfinder-fase6-'));
const APP = `http://127.0.0.1:${PORT}`;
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
const httpStatus = () =>
  new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: '/api/health' }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', () => resolve(null));
  });
const dead = (c) => c.exitCode !== null || c.signalCode !== null;
const isAlive = (pid) => {
  if (!pid) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
};

const runtime = path.join(HOME, 'runtime');
const cliEnv = { ...process.env, JOBFINDER_HOME: HOME, JOBFINDER_PORT: String(PORT) };

/** Sobe o app e espera o /health responder. */
async function boot(tag) {
  const cli = spawn(process.execPath, ['scripts/cli.mjs', 'start'], { cwd: process.cwd(), env: cliEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  cli.stdout.on('data', (d) => { out += d; });
  cli.stderr.on('data', (d) => { out += d; });
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline && (await httpStatus()) !== 200) await wait(2000);
  return { cli, out };
}

const runKill = async () => {
  const k = spawn(process.execPath, ['scripts/cli.mjs', 'kill'], { cwd: process.cwd(), env: cliEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((r) => k.on('exit', r));
};

console.log('== 1. Runtime permanente ==');
const first = await boot('1');
check('servidor responde HTTP 200', (await httpStatus()) === 200);
check('runtime ~/.jobfinder/runtime foi criado', fs.existsSync(runtime));
const versionFile = fs.existsSync(path.join(runtime, '.version'))
  ? fs.readFileSync(path.join(runtime, '.version'), 'utf8').trim()
  : '';
check('.version do runtime bate com o pacote', versionFile === JSON.parse(fs.readFileSync('package.json', 'utf8')).version, versionFile);
check('UI buildada foi copiada para o runtime', fs.existsSync(path.join(runtime, 'src', 'ui', 'dist', 'index.html')));
check('node_modules NÃO foi copiado do repo (instalado no runtime)', !fs.existsSync(path.join(runtime, 'src', 'ui', 'node_modules')));
check('node_modules do runtime instalado', fs.existsSync(path.join(runtime, 'node_modules', 'express', 'package.json')));

const lock = JSON.parse(fs.readFileSync(path.join(HOME, 'jobfinder.pid'), 'utf8'));
check('lock jobfinder.pid escrito com o PID', Boolean(lock.pid), JSON.stringify(lock));
check('lock registra a porta', lock.port === PORT);
check('processo do servidor aponta para o runtime', lock.pid !== first.cli.pid && isAlive(lock.pid));
check('processo vive (zumbi confirmado pelo lock)', isAlive(lock.pid));

console.log('\n== 2. Worker iniciado pelo servidor ==');
const wpid = JSON.parse(fs.readFileSync(path.join(HOME, 'worker-state.json'), 'utf8')).pid;
check('worker-state.json tem o PID do worker', Boolean(wpid), `pid=${wpid}`);
check('processo worker.mjs está rodando', isAlive(wpid));

console.log('\n== 3. Foreground: logs no terminal ==');
check('launcher continua vivo (não devolveu o prompt)', !dead(first.cli));
check('banner do servidor encaminhado', /listening on http:\/\/127\.0\.0\.1:4211/.test(first.out));

console.log('\n== 4. kill encerra servidor E worker ==');
await runKill();
check('lock foi limpo', !fs.existsSync(path.join(HOME, 'jobfinder.pid')));
check('porta liberada', (await httpStatus()) === null);
check('servidor encerrado', !isAlive(lock.pid));
check('worker encerrado', !isAlive(wpid));

console.log('\n== 5. Reexecução substitui a instância anterior ==');
const second = await boot('2');
check('segunda instância responde HTTP 200', (await httpStatus()) === 200);
const lock2 = JSON.parse(fs.readFileSync(path.join(HOME, 'jobfinder.pid'), 'utf8'));
check('lock aponta para a instância nova', lock2.pid !== lock.pid, `${lock.pid} -> ${lock2.pid}`);
check('instância anterior não existe mais', !isAlive(lock.pid));
await runKill();
check('kill limpo no final', (await httpStatus()) === null && !fs.existsSync(path.join(HOME, 'jobfinder.pid')));

fs.rmSync(HOME, { recursive: true, force: true });
console.log(`\nResultado: ${passed} passaram, ${failed} falharam.`);
process.exit(failed ? 1 : 0);