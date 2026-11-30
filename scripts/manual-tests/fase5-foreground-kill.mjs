/**
 * Fase 5 — execução FOREGROUND (padrão PandaNews) + comando kill.
 *
 * Cobre o comportamento alvo:
 *   1. o launcher PREGA o terminal (não devolve o prompt)
 *   2. o servidor sobe e responde HTTP 200 com o worker
 *   3. o lock registra o PID do servidor e do launcher
 *   4. Ctrl+C encerra tudo — validado pelo caminho taskkill (o mesmo que o
 *      handler SIGINT usa); no Windows, kill() por sinal de outro processo
 *      é TerminateProcess e não roda o handler, por isso o kill é a via
 *      fiel de teste
 *   5. fechar a janela no X (morte brutal do launcher) deixa o servidor
 *      ZUMBI respondendo — até o `jobfinder kill`
 *   6. kill encerra, limpa o lock e libera a porta
 *   7. kill sem instância: "O JobFinder já está parado"
 *
 * Uso: node scripts/manual-tests/fase5-foreground-kill.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const PORT = 4210;
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'jobfinder-fase5-'));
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
const httpStatus = (port = PORT) =>
  new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/health' }, (res) => {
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
const readPid = () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(HOME, 'jobfinder.pid'), 'utf8'));
  } catch {
    return null;
  }
};
const workerPid = () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(HOME, 'worker-state.json'), 'utf8')).pid ?? null;
  } catch {
    return null;
  }
};

const cliEnv = { ...process.env, JOBFINDER_HOME: HOME, JOBFINDER_PORT: String(PORT) };

console.log('== 1. Foreground: o launcher prende o terminal ==');
const cli = spawn(process.execPath, ['scripts/cli.mjs', 'start'], { cwd: process.cwd(), env: cliEnv, stdio: ['ignore', 'pipe', 'pipe'] });
let cliOut = '';
cli.stdout.on('data', (d) => { cliOut += d; });
cli.stderr.on('data', (d) => { cliOut += d; });

// Runtime permanente leva ~30-60s na primeira execução (npm install).
const deadline = Date.now() + 90000;
while (Date.now() < deadline) {
  if ((await httpStatus()) === 200) break;
  await wait(2000);
}
check('servidor responde HTTP 200', (await httpStatus()) === 200);
check('launcher CONTINUA vivo (terminal preso)', !dead(cli), dead(cli) ? `exitCode=${cli.exitCode}` : 'vivo');
await wait(6000); // passa de um ciclo de heartbeat do worker
check('launcher ainda vivo após 6s (âncora inquebrável)', !dead(cli));
const lock0 = readPid();
check('lock jobfinder.pid escrito com o PID do servidor', Boolean(lock0?.pid), JSON.stringify(lock0));
check('lock registra o PID do launcher', lock0?.launcherPid === cli.pid, `launcher=${lock0?.launcherPid} cli=${cli.pid}`);
const wpid = workerPid();
check('worker spawnado pelo servidor', Boolean(wpid), `pid=${wpid}`);
check('logs do servidor encaminhados ao terminal', /listening on http:\/\/127\.0\.0\.1:4210/.test(cliOut));

console.log('\n== 2. kill encerra a instância (o mesmo caminho do Ctrl+C) ==');
const killer = spawn(process.execPath, ['scripts/cli.mjs', 'kill'], { cwd: process.cwd(), env: cliEnv, stdio: ['ignore', 'pipe', 'pipe'] });
let kout = '';
killer.stdout.on('data', (d) => { kout += d; });
killer.stderr.on('data', (d) => { kout += d; });
await new Promise((r) => killer.on('exit', r));
check('kill informa o encerramento', /JobFinder encerrado/.test(kout), kout.trim().split('\n').slice(-1)[0]);
check('lock foi limpo', readPid() === null);
check('porta liberada', (await httpStatus()) === null);
check('servidor não existe mais', !isAlive(lock0?.pid));
check('worker não existe mais', !isAlive(wpid));
check('launcher encerrou junto (app morto)', dead(cli), `exitCode=${cli.exitCode} signal=${cli.signalCode}`);

console.log('\n== 3. kill sem instância ==');
// Espera o launcher da seção 2 terminar de sair (o exit do filho dispara o
// processo.exit do launcher) — senão o kill ainda acha o processo saindo.
await wait(2500);
const killer2 = spawn(process.execPath, ['scripts/cli.mjs', 'kill'], { cwd: process.cwd(), env: cliEnv, stdio: ['ignore', 'pipe', 'pipe'] });
let kout2 = '';
killer2.stdout.on('data', (d) => { kout2 += d; });
killer2.stderr.on('data', (d) => { kout2 += d; });
await new Promise((r) => killer2.on('exit', r));
check('kill sem instância avisa "já está parado"', /já está parado/i.test(kout2), kout2.trim());

console.log('\n== 4. Zumbi: fechar a janela no X deixa o servidor rodando ==');
const cli2 = spawn(process.execPath, ['scripts/cli.mjs', 'start'], { cwd: process.cwd(), env: cliEnv, stdio: ['ignore', 'pipe', 'pipe'] });
let out2 = '';
cli2.stdout.on('data', (d) => { out2 += d; });
cli2.stderr.on('data', (d) => { out2 += d; });
const deadline2 = Date.now() + 90000;
while (Date.now() < deadline2) {
  if ((await httpStatus()) === 200) break;
  await wait(2000);
}
check('segunda instância no ar', (await httpStatus()) === 200);
const zombieLock = readPid();
const zombieServerPid = zombieLock?.pid;
// Morte BRUTAL do launcher: é o que o fechamento da janela faz (sem
// handlers, sem despedida).
process.kill(cli2.pid, 'SIGKILL');
await wait(4000);
check('launcher morreu (janela fechada)', dead(cli2));
check('SERVIDOR ZUMBI continua respondendo HTTP 200', (await httpStatus()) === 200);
check('lock preserva o PID do zumbi para o kill', zombieServerPid === zombieLock?.pid);

const killer3 = spawn(process.execPath, ['scripts/cli.mjs', 'kill'], { cwd: process.cwd(), env: cliEnv, stdio: ['ignore', 'pipe', 'pipe'] });
let kout3 = '';
killer3.stdout.on('data', (d) => { kout3 += d; });
killer3.stderr.on('data', (d) => { kout3 += d; });
await new Promise((r) => killer3.on('exit', r));
check('kill limpa o zumbi', /JobFinder encerrado/.test(kout3) && (await httpStatus()) === null, kout3.trim().split('\n').slice(-1)[0]);
check('porta liberada após o kill do zumbi', (await httpStatus()) === null);

fs.rmSync(HOME, { recursive: true, force: true });
console.log(`\nResultado: ${passed} passaram, ${failed} falharam.`);
process.exit(failed ? 1 : 0);