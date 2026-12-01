/**
 * tests/test_worker_controls.js
 *
 * Contratos do worker (0.1.22 — CPU leak / órfão do npx / backoff):
 *   1. backoff exponencial: 30s nos dois primeiros ticks ociosos, dobra a
 *      partir do 3º (60s -> 2min -> 4min -> ...), teto de 15 min, e volta
 *      para a base quando há trabalho (streak zerada)
 *   2. resolveWorkerEntry: runtime > entry do próprio pacote; NUNCA o cache
 *      do npx (a raiz do processo órfão de 9 h a 113% de CPU)
 *   3. heartbeat append-only: leitura do último batimento válido, tolerância
 *      a linha parcial e ao arquivo ausente; liveness do estado migrado
 *      (worker antigo sem worker-heartbeat.jsonl)
 *
 * Rodar com: node --test tests/test_worker_controls.js
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { IDLE_PAUSE_AFTER, isIdlePaused, nextDelayMs } from '../src/server/workerBackoff.mjs';
import { isNpxCacheDir, resolveWorkerEntry } from '../src/server/workerRuntime.mjs';
import { currentWorkerOwner, isWorkerAlive, readWorkerHeartbeat } from '../src/server/storage/workerState.mjs';

const BASE = 30_000;
const CAP = 15 * 60_000;

test('backoff: base nos primeiros ticks ociosos e dobra a partir do 3º', () => {
  assert.equal(nextDelayMs({ idleStreak: 0, base: BASE, max: CAP }), 30_000);
  assert.equal(nextDelayMs({ idleStreak: 1, base: BASE, max: CAP }), 30_000);
  assert.equal(nextDelayMs({ idleStreak: 2, base: BASE, max: CAP }), 30_000);
  assert.equal(IDLE_PAUSE_AFTER, 3);
  assert.equal(nextDelayMs({ idleStreak: 3, base: BASE, max: CAP }), 60_000);
  assert.equal(nextDelayMs({ idleStreak: 4, base: BASE, max: CAP }), 120_000);
  assert.equal(nextDelayMs({ idleStreak: 5, base: BASE, max: CAP }), 240_000);
});

test('backoff: teto de 15 min e retorno à base com trabalho', () => {
  // streak alta bate no teto e não passa dele
  assert.equal(nextDelayMs({ idleStreak: 99, base: BASE, max: CAP }), CAP);
  // streak 0 (trabalho encontrado / retomada pela UI) = base imediata
  assert.equal(nextDelayMs({ idleStreak: 0, base: BASE, max: CAP }), BASE);
  assert.equal(isIdlePaused(0), false);
  assert.equal(isIdlePaused(IDLE_PAUSE_AFTER), true);
  assert.equal(isIdlePaused(9), true);
});

test('backoff: qualquer base maior que o teto não encolhe o intervalo', () => {
  // base 2 min com teto padrão: nunca abaixo da base
  assert.equal(nextDelayMs({ idleStreak: 0, base: 120_000 }), 120_000);
  assert.ok(nextDelayMs({ idleStreak: 7, base: 120_000 }) >= 120_000);
});

test('resolveWorkerEntry: runtime permanente tem prioridade', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jf-entry-'));
  const runtimeEntry = path.join(home, 'runtime', 'src', 'server', 'worker.mjs');
  fs.mkdirSync(path.dirname(runtimeEntry), { recursive: true });
  fs.writeFileSync(runtimeEntry, '// runtime copy\n', 'utf8');
  const resolved = resolveWorkerEntry({ home, moduleDir: path.join(os.tmpdir(), 'repo', 'src', 'server') });
  assert.equal(resolved, runtimeEntry);
  fs.rmSync(home, { recursive: true, force: true });
});

test('resolveWorkerEntry: fora do cache do npx cai no entry do módulo', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jf-entry-nocache-'));
  const moduleDir = path.join(os.tmpdir(), 'repo', 'src', 'server');
  assert.equal(isNpxCacheDir(moduleDir), false);
  const resolved = resolveWorkerEntry({ home, moduleDir });
  assert.match(resolved, /[\\/]worker\.mjs$/);
  assert.equal(isNpxCacheDir(resolved), false);
  fs.rmSync(home, { recursive: true, force: true });
});

test('resolveWorkerEntry: cache do npx SEM runtime é recusado (não vira fallback)', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jf-entry-cache-'));
  const moduleDir = path.join(os.tmpdir(), 'npm-cache', '_npx', 'abc123', 'node_modules', '@danhachuel', 'jobfinder', 'src', 'server');
  assert.equal(isNpxCacheDir(moduleDir), true);
  assert.throws(() => resolveWorkerEntry({ home, moduleDir }), /cache do npx/);
  fs.rmSync(home, { recursive: true, force: true });
});

test('resolveWorkerEntry: cache do npx COM runtime usa o runtime', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jf-entry-cache-ok-'));
  const runtimeEntry = path.join(home, 'runtime', 'src', 'server', 'worker.mjs');
  fs.mkdirSync(path.dirname(runtimeEntry), { recursive: true });
  fs.writeFileSync(runtimeEntry, '// runtime copy\n', 'utf8');
  const moduleDir = path.join(os.tmpdir(), 'npm-cache', '_npx', 'abc123', 'node_modules', '@danhachuel', 'jobfinder', 'src', 'server');
  assert.equal(resolveWorkerEntry({ home, moduleDir }), runtimeEntry);
  fs.rmSync(home, { recursive: true, force: true });
});

test('heartbeat: última linha válida, linha parcial ignorada', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jf-hb-'));
  const file = path.join(home, 'worker-heartbeat.jsonl');
  const now = new Date().toISOString();
  fs.writeFileSync(
    file,
    `${JSON.stringify({ pid: 1, at: new Date(0).toISOString(), status: 'running' })}\n` +
      `${JSON.stringify({ pid: 4242, at: now, status: 'running', nextTickAt: null })}\n` +
      '{"pid":4243,"at":"' // linha rasgada (crash no meio do append)
  );
  const beat = readWorkerHeartbeat(home);
  assert.equal(beat.pid, 4242);
  assert.equal(beat.at, now);
  fs.rmSync(home, { recursive: true, force: true });
});

test('heartbeat: arquivo ausente devolve null (não explode)', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jf-hb-none-'));
  assert.equal(readWorkerHeartbeat(home), null);
  fs.rmSync(home, { recursive: true, force: true });
});

test('liveness: batimento fresco mantém o worker vivo; velho não', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jf-alive-'));
  const store = {
    dataDir: home,
    invalidate: () => {},
    read: (name, fallback) => {
      const file = path.join(home, name);
      if (!fs.existsSync(file)) return fallback;
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    },
  };
  fs.writeFileSync(path.join(home, 'worker-heartbeat.jsonl'), `${JSON.stringify({ pid: 777, at: new Date().toISOString() })}\n`, 'utf8');
  assert.equal(isWorkerAlive(store), true);
  assert.equal(currentWorkerOwner(store).pid, 777);
  // batimento velho (2 min atrás) = morto para a UI
  fs.writeFileSync(
    path.join(home, 'worker-heartbeat.jsonl'),
    `${JSON.stringify({ pid: 777, at: new Date(Date.now() - 120_000).toISOString() })}\n`,
    'utf8'
  );
  assert.equal(isWorkerAlive(store), false);
  fs.rmSync(home, { recursive: true, force: true });
});

test('liveness: worker de versão anterior (só worker-state.json) continua válido', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jf-legacy-'));
  const store = {
    dataDir: home,
    invalidate: () => {},
    read: (name, fallback) => {
      const file = path.join(home, name);
      if (!fs.existsSync(file)) return fallback;
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    },
  };
  // home migrado da 0.1.21: sem worker-heartbeat.jsonl, estado com heartbeat
  fs.writeFileSync(
    path.join(home, 'worker-state.json'),
    JSON.stringify({ pid: 555, status: 'running', heartbeatAt: new Date().toISOString(), lastTickAt: null, nextTickAt: null }),
    'utf8'
  );
  assert.equal(isWorkerAlive(store), true);
  assert.equal(currentWorkerOwner(store).pid, 555);
  fs.rmSync(home, { recursive: true, force: true });
});