/**
 * tests/test_runtime_integrity.mjs — integridade do node_modules do runtime (0.1.48).
 *
 * Contratos verificados (comportamento, não strings):
 *   1. missingRuntimeModules aponta EXATAMENTE os módulos ausentes
 *      (forense 0.1.47: `ms` faltando passava pelo teste antigo de "express existe")
 *   2. a validação cobre a cadeia inteira (express → debug → ms)
 *   3. o package.json declara as dependências que o runtime instala —
 *      se faltar uma, o npm install do runtime nasceria incompleto
 *
 * Rodar com: node --test tests/test_runtime_integrity.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const { missingRuntimeModules, REQUIRED_RUNTIME_MODULES } = await import('../scripts/runtime-modules.mjs');

/** Cria um node_modules falso com os módulos informados. */
function fakeRuntime(modules = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jobfinder-rt-'));
  for (const name of modules) {
    fs.mkdirSync(path.join(root, 'node_modules', name), { recursive: true });
    fs.writeFileSync(path.join(root, 'node_modules', name, 'package.json'), '{"name":"x","version":"1.0.0"}');
  }
  return root;
}

test('validação: runtime completo não apaga nenhum módulo', () => {
  const root = fakeRuntime(REQUIRED_RUNTIME_MODULES);
  try {
    assert.deepEqual(missingRuntimeModules(root), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('validação: ms ausente é detectado (o elo que quebrava o boot)', () => {
  const root = fakeRuntime(REQUIRED_RUNTIME_MODULES.filter((m) => m !== 'ms'));
  try {
    assert.deepEqual(missingRuntimeModules(root), ['ms']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('validação: vários ausentes são todos reportados', () => {
  const root = fakeRuntime(['express']);
  try {
    assert.deepEqual(missingRuntimeModules(root).sort(), ['body-parser', 'debug', 'mammoth', 'ms', 'pdfjs-dist', 'playwright'].sort());
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('validação: node_modules inexistente lista tudo', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jobfinder-rt-vazio-'));
  try {
    assert.equal(missingRuntimeModules(root).length, REQUIRED_RUNTIME_MODULES.length);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('cadeia crítica: express, debug e ms são obrigatórios', () => {
  for (const mod of ['express', 'debug', 'ms']) {
    assert.ok(REQUIRED_RUNTIME_MODULES.includes(mod), `${mod} deveria ser obrigatório no runtime`);
  }
});

test('package.json: declara as dependências que o runtime instala', async () => {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  // O runtimePkg do cli copia `dependencies` — tudo que o servidor importa
  // precisa estar aqui ou o npm install do runtime nasceria incompleto.
  for (const mod of ['express', 'body-parser', 'debug', 'ms', 'mammoth', 'pdfjs-dist', 'playwright']) {
    assert.ok(pkg.dependencies?.[mod], `${mod} deveria ser dependência declarada`);
  }
  // O lock conhece as novas entradas diretas (npm install rodado).
  const lock = JSON.parse(fs.readFileSync('package-lock.json', 'utf8'));
  for (const mod of ['body-parser', 'debug', 'ms']) {
    assert.ok(lock.packages?.['']?.dependencies?.[mod], `lock deveria registrar ${mod} como dependência direta`);
  }
});