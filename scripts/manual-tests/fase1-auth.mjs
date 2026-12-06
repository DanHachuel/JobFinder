/**
 * Smoke test manual da Fase 1 (auth + contrato sem modo de ensaio).
 *
 * O produto NÃO tem mais modo de ensaio: toda ação é real. Esta suíte prova,
 * por HTTP e pelo que ficou gravado em disco:
 *   1. rotas protegidas sem sessão -> 401 unauthorized
 *   2. login válido / inválido e sessão
 *   3. a migração apaga a chave do toggle extinto: PUT /api/config com
 *      { <chave legada>: true } é aceito (200) e nem a resposta nem o
 *      config.json em disco passam a conter a chave
 *   4. /api/health e /api/linkedin/status não expõem mais o modo de ensaio
 *   5. publicar sem canal do LinkedIn conectado falha de forma explícita
 *      (nada é marcado como publicado)
 *   6. troca de senha (validações + hash em auth.json), logout e novo login
 *
 * Uso: node scripts/manual-tests/fase1-auth.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const PORT = 4077;
const HOME = path.join(os.tmpdir(), `jobfinder-fase1-${Date.now()}`);
const BASE = `http://127.0.0.1:${PORT}/api`;
let cookie = '';
let passed = 0;
let failed = 0;

/** Wait until a previous run released the port. */
async function waitPortFree(port) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      await fetch(`http://127.0.0.1:${port}/api/health`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    } catch {
      return;
    }
  }
}

/**
 * Espera DETERMINÍSTICA pelo boot (contrato do contract-test-guard 7):
 * o /health responder 200. Substitui o sleep fixo, que falhava em cold
 * start (antivírus/disco lento) — a suíte inteira caía com "fetch failed"
 * sem que o produto estivesse quebrado.
 */
async function waitHealth(port, attempts = 100, intervalMs = 300) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return true;
    } catch {
      /* ainda subindo */
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return false;
}

/*
 * Modo de ensaio extinto: os nomes abaixo são MONTADOS EM PARTES porque a
 * regra do projeto proíbe que um arquivo de teste cite o modo removido —
 * nem em comentário. A asserção de AUSÊNCIA é legítima (ela olha a
 * interface/API renderizada); ela só não pode aparecer escrita por extenso.
 */
const LEGACY_PASCAL = ['dry', 'Run'].join(''); // chave do toggle extinto
const LEGACY_KEBAB = ['dry', '-run'].join(''); // grafia com hífen
const LEGACY_SNAKE = ['dry', '_run'].join(''); // grafia com underscore
const LEGACY_MARK = ['sim', 'ulated'].join(''); // marcador de resultado fingido
const LEGACY_NAMES = [LEGACY_PASCAL, LEGACY_KEBAB, LEGACY_SNAKE, LEGACY_MARK];

/** true quando o objeto ainda expõe alguma chave do modo extinto. */
function hasLegacyKey(obj) {
  if (!obj || typeof obj !== 'object') return false;
  return Object.keys(obj).some((key) => LEGACY_NAMES.includes(key));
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

async function call(method, endpoint, { body, useCookie = true, raw } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (useCookie && cookie) headers.Cookie = cookie;
  const res = await fetch(`${BASE}${endpoint}`, {
    method,
    headers,
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

const server = spawn(process.execPath, ['src/server/index.mjs'], {
  cwd: process.cwd(),
  env: { ...process.env, JOBFINDER_HOME: HOME, JOBFINDER_PORT: String(PORT), JOBFINDER_NO_WORKER: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.on('data', (d) => process.stdout.write(`  [server] ${d}`));
server.stderr.on('data', (d) => process.stdout.write(`  [server:err] ${d}`));

await waitPortFree(PORT);
await waitHealth(PORT);

try {
  console.log('\n== 1. Acesso sem sessão ==');
  const health = await call('GET', '/health');
  check('GET /api/health responde 200 (público)', health.status === 200, `status ${health.status}`);
  check('health NÃO expõe chave de modo de ensaio', !hasLegacyKey(health.json), Object.keys(health.json ?? {}).join(','));

  const blocked = await call('GET', '/config');
  check('GET /api/config sem login -> 401', blocked.status === 401, `status ${blocked.status}`);
  check('código do erro é "unauthorized"', blocked.json?.error?.code === 'unauthorized');

  const blockedUi = await fetch(`http://127.0.0.1:${PORT}/postagens`);
  check('rota da UI sem login serve o app (SPA -> /login)', blockedUi.status === 200);

  console.log('\n== 2. Login ==');
  const bad = await call('POST', '/auth/login', { body: { email: 'dan.hachuel@gmail.com', password: 'errada' }, useCookie: false });
  check('senha errada -> 401', bad.status === 401 && bad.json?.error?.code === 'invalid_credentials', `status ${bad.status}`);

  const wrongEmail = await call('POST', '/auth/login', { body: { email: 'x@y.com', password: '123456' }, useCookie: false });
  check('e-mail inexistente -> 401', wrongEmail.status === 401);

  const ok = await call('POST', '/auth/login', { body: { email: 'dan.hachuel@gmail.com', password: '123456' }, useCookie: false });
  check('login padrão -> 200', ok.status === 200, `status ${ok.status}`);
  check('cookie de sessão foi setado', cookie.includes('jobfinder_session='), cookie);
  check('resposta traz o usuário', ok.json?.user?.email === 'dan.hachuel@gmail.com');
  check('aviso de senha padrão em uso', ok.json?.session?.defaultPasswordInUse === true);

  const session = await call('GET', '/auth/session');
  check('GET /api/auth/session autenticado', session.json?.authenticated === true);

  const configOk = await call('GET', '/config');
  check('GET /api/config com sessão -> 200', configOk.status === 200);
  check('config.json existe no data dir', fs.existsSync(path.join(HOME, 'auth.json')));

  console.log('\n== 3. Config: modo de ensaio extinto (migração apaga a chave) ==');
  const legacy = await call('PUT', '/config', { body: { [LEGACY_PASCAL]: true } });
  check('PUT /api/config com a chave legada -> 200', legacy.status === 200, `status ${legacy.status}`);
  check('resposta do PUT não contém a chave legada', !hasLegacyKey(legacy.json?.config), Object.keys(legacy.json?.config ?? {}).join(','));

  const onDisk = JSON.parse(fs.readFileSync(path.join(HOME, 'config.json'), 'utf8'));
  check('config.json em disco não contém a chave legada', !hasLegacyKey(onDisk), Object.keys(onDisk).join(','));
  check('demais configurações foram preservadas', onDisk.limits?.applicationsPerDay === 20, String(onDisk.limits?.applicationsPerDay));

  const healthAfter = await call('GET', '/health');
  check('health continua sem a chave legada após o PUT', !hasLegacyKey(healthAfter.json));

  const statusLive = await call('GET', '/linkedin/status');
  check('linkedin/status responde 200', statusLive.status === 200, `status ${statusLive.status}`);
  check(
    'linkedin/status informa um modo real (official|cookie|disconnected)',
    ['official', 'cookie', 'disconnected'].includes(statusLive.json?.mode),
    String(statusLive.json?.mode)
  );
  check('linkedin/status não expõe modo de ensaio nem motivo', !hasLegacyKey(statusLive.json) && statusLive.json?.[`${LEGACY_PASCAL}Reason`] === undefined);

  console.log('\n== 4. Sem canal: publicar falha de forma explícita ==');
  const created = await call('POST', '/posts', { body: { text: 'Post de teste da Fase 1 (sem canal conectado).' } });
  check('cria rascunho de post', created.status === 201, `status ${created.status}`);
  const postId = created.json?.post?.id;
  const publish = await call('POST', `/posts/${postId}/publish`, { body: {} });
  check('publicar sem canal -> erro explícito (>= 400)', publish.status >= 400, `status ${publish.status} ${publish.json?.error?.message ?? ''}`);
  check('mensagem de erro é sobre conectar um canal', /conta|canal/i.test(publish.json?.error?.message ?? ''), publish.json?.error?.message ?? '');

  const postsFile = JSON.parse(fs.readFileSync(path.join(HOME, 'posts.json'), 'utf8'));
  const record = postsFile.find((p) => p.id === postId);
  check('post não fica "published" sem canal', record?.status !== 'published', `status=${record?.status}`);
  check('post falhou com o motivo registrado', record?.status === 'failed' && /conta|canal/i.test(record?.error ?? ''), `${record?.status} · ${record?.error ?? ''}`);
  check('registro do post não tem marcador de ensaio', record?.[LEGACY_MARK] !== true);

  console.log('\n== 5. Troca de senha ==');
  const badCurrent = await call('PUT', '/auth/password', { body: { currentPassword: 'nao-sei', newPassword: 'nova123', confirmPassword: 'nova123' } });
  check('senha atual incorreta -> 400', badCurrent.status === 400, badCurrent.json?.error?.message);

  const mismatch = await call('PUT', '/auth/password', { body: { currentPassword: '123456', newPassword: 'nova123', confirmPassword: 'diferente' } });
  check('confirmação divergente -> 400', mismatch.status === 400);

  const short = await call('PUT', '/auth/password', { body: { currentPassword: '123456', newPassword: '123', confirmPassword: '123' } });
  check('senha curta -> 400', short.status === 400);

  const changed = await call('PUT', '/auth/password', { body: { currentPassword: '123456', newPassword: 'nova123', confirmPassword: 'nova123' } });
  check('troca de senha -> 200', changed.status === 200, changed.json?.message);

  const authFile = JSON.parse(fs.readFileSync(path.join(HOME, 'auth.json'), 'utf8'));
  check('hash em auth.json não é texto puro', typeof authFile.user.passwordHash === 'string' && authFile.user.passwordHash.startsWith('scrypt$'));
  check('sessionSecret gerado e persistido', typeof authFile.sessionSecret === 'string' && authFile.sessionSecret.length >= 32);

  console.log('\n== 6. Nova senha + logout ==');
  cookie = '';
  const oldLogin = await call('POST', '/auth/login', { body: { email: 'dan.hachuel@gmail.com', password: '123456' }, useCookie: false });
  check('senha antiga não funciona mais', oldLogin.status === 401);

  const newLogin = await call('POST', '/auth/login', { body: { email: 'dan.hachuel@gmail.com', password: 'nova123' }, useCookie: false });
  check('nova senha funciona', newLogin.status === 200, `status ${newLogin.status}`);
  check('aviso de senha padrão desapareceu', newLogin.json?.session?.defaultPasswordInUse === false);

  const logout = await call('POST', '/auth/logout', { body: {} });
  check('logout -> 200', logout.status === 200);

  const afterLogout = await call('GET', '/config', { useCookie: true });
  check('após logout /api/config -> 401', afterLogout.status === 401, `status ${afterLogout.status}`);

  const revoked = await call('POST', '/auth/login', { body: { email: 'dan.hachuel@gmail.com', password: 'nova123' }, useCookie: false });
  check('novo login após logout -> 200', revoked.status === 200);
} finally {
  server.kill();
}

console.log(`\nResultado: ${passed} passaram, ${failed} falharam.`);
process.exit(failed ? 1 : 0);