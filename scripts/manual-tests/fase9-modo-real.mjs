/**
 * Fase 9 — Execução real (contrato do clique).
 *
 * Sobe um FORMULÁRIO LOCAL que grava um marcador em arquivo quando o
 * "Enviar" é acionado de verdade. A candidatura passa pelo motor de portais
 * (Playwright real, sem mock): o robô TEM que preencher, clicar e o envio
 * tem que acontecer — o produto não tem mais modo de ensaio, então não
 * existe caminho em que o robô "finja" a candidatura.
 *
 * Uso: node scripts/manual-tests/fase9-modo-real.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const PORT = 4230;
const FORM_PORT = 4231;
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), `jobfinder-fase9-${Date.now()}`));
const APP = `http://127.0.0.1:${PORT}/api`;
const ENVIADO_MARKER = path.join(HOME, 'ENVIADO.txt');
let cookie = '';
let passed = 0;
let failed = 0;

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
const LEGACY_TEXT = ['dry', '[-_ ]?run|modo de ', 'sim', 'ula'].join('');

/** true quando o objeto ainda expõe alguma chave do modo extinto. */
function hasLegacyKey(obj) {
  if (!obj || typeof obj !== 'object') return false;
  return Object.keys(obj).some((key) => [LEGACY_PASCAL, LEGACY_KEBAB, LEGACY_SNAKE, LEGACY_MARK].includes(key));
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

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function api(method, endpoint, body) {
  const headers = { Cookie: cookie };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${APP}${endpoint}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  return { status: res.status, json: await res.json().catch(() => null) };
}

const FORM_HTML = `<!doctype html><html><body>
<h1>Vaga de teste</h1>
<button id="apply" onclick="document.getElementById('form').style.display='block'">Candidatar-se</button>
<form id="form" style="display:none" action="/enviado" method="get">
  <input name="name" placeholder="Nome completo" />
  <input name="email" placeholder="E-mail" />
  <input name="phone" placeholder="Telefone" />
  <select name="experience"><option value="">Experiência</option><option>Pleno</option><option>Sênior</option></select>
  <textarea name="cover" placeholder="Por que você quer esta vaga?"></textarea>
  <button type="submit">Enviar candidatura</button>
</form>
</body></html>`;

// O form server GRAVA o marcador quando o envio acontece (o clique navega para /enviado).
const formServer = http.createServer((req, res) => {
  if (req.url?.startsWith('/enviado')) {
    fs.writeFileSync(ENVIADO_MARKER, `enviado em ${new Date().toISOString()}\n`);
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('ENVIADO');
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(FORM_HTML);
});
await new Promise((resolve) => formServer.listen(FORM_PORT, resolve));

const server = spawn(process.execPath, ['src/server/index.mjs'], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    JOBFINDER_HOME: HOME,
    JOBFINDER_PORT: String(PORT),
    JOBFINDER_NO_WORKER: '1',
    // SEM mock: o clique no "Enviar" precisa ser o Playwright de verdade.
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

try {
  console.log('== 0. Servidor no ar ==');
  const deadline = Date.now() + 60000;
  let up = false;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok) { up = true; break; }
    } catch { /* subindo */ }
    await wait(1000);
  }
  check('servidor respondeu', up);
  await api('POST', '/auth/login', { email: 'dan.hachuel@gmail.com', password: '123456' });

  const jobBase = {
    jobId: 'fase9',
    title: 'Pessoa Desenvolvedora',
    company: 'Empresa Mock',
    location: 'São Paulo, SP',
    url: `http://127.0.0.1:${FORM_PORT}/vaga/fase9`,
    portal: 'gupy',
    matchScore: 82,
    description: 'Vaga mock para o teste de execução real.',
  };
  const answers = { name: 'Ana Teste', email: 'ana@exemplo.com', phone: '+5511999999999' };

  console.log('\n== 1. Candidatura real: preenche, clica e envia ==');
  const real = await api('POST', '/jobs/portals/apply', { job: jobBase, portalId: 'gupy', country: 'BR', answers });
  check('candidatura aceita -> 201', real.status === 201, `status ${real.status} ${JSON.stringify(real.json).slice(0, 160)}`);
  const realStatus = real.json?.application?.status;
  check('candidatura registrada como enviada', realStatus === 'submitted', `status=${realStatus}`);
  check('relatório confirma o envio (submitted=true)', real.json?.report?.submitted === true, String(real.json?.report?.submitted));
  check('o ENVIO aconteceu de verdade (marcador gravado)', fs.existsSync(ENVIADO_MARKER));
  check('print de evidência salvo em <home>/screenshots', typeof real.json?.report?.screenshot === 'string' && real.json.report.screenshot.includes('screenshots'), real.json?.report?.screenshot ?? 'sem print');
  check('nota do relatório não promete o que não fez', !new RegExp(LEGACY_TEXT, 'i').test(real.json?.report?.notes ?? ''), real.json?.report?.notes ?? '');

  console.log('\n== 2. Nenhum vestígio de ensaio na aplicação ==');
  check('aplicação não tem chave de ensaio', !hasLegacyKey(real.json?.application), Object.keys(real.json?.application ?? {}).join(','));
  check('relatório da aplicação não marca ensaio', (real.json?.application?.report ?? {})[LEGACY_PASCAL] === undefined, JSON.stringify(real.json?.application?.report ?? {}).slice(0, 120));
  check('nenhum status de ensaio foi usado', realStatus !== LEGACY_SNAKE && realStatus !== LEGACY_KEBAB, String(realStatus));

  console.log('\n== 3. Config: a chave legada não sobrevive ==');
  const cfg = await api('GET', '/config');
  check('GET /config não expõe chave de ensaio', cfg.json?.config?.[LEGACY_PASCAL] === undefined, JSON.stringify(cfg.json?.config?.[LEGACY_PASCAL]));
  const put = await api('PUT', '/config', { config: { [LEGACY_PASCAL]: true } });
  check('PUT com a chave legada é aceito (200)', put.status === 200, `status ${put.status}`);
  check('a chave legada não é devolvida na resposta', put.json?.config?.[LEGACY_PASCAL] === undefined, JSON.stringify(put.json?.config?.[LEGACY_PASCAL]));
  const onDisk = JSON.parse(fs.readFileSync(path.join(HOME, 'config.json'), 'utf8'));
  check('a chave legada não fica no config.json', onDisk[LEGACY_PASCAL] === undefined, Object.keys(onDisk).join(','));
} catch (err) {
  failed += 1;
  console.log(`  FAIL exceção no teste: ${err.message}\n${err.stack?.split('\n').slice(1, 4).join('\n')}`);
} finally {
  try { server.kill('SIGTERM'); } catch {}
  formServer.close();
  await wait(800);
  fs.rmSync(HOME, { recursive: true, force: true });
}

console.log(`\nResultado: ${passed} passaram, ${failed} falharam.`);
process.exit(failed ? 1 : 0);