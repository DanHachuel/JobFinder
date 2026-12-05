/**
 * Fase 9 — Modo real vs simulação (contrato do clique).
 *
 * Sobe um FORMULÁRIO LOCAL que grava em arquivo quando o "Enviar" é
 * acionado. Com dry-run ativo o robô NÃO pode acionar; com dry-run
 * desligado o robô TEM que clicar e o envio tem que acontecer.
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
    description: 'Vaga mock para o teste de modo real.',
  };
  const answers = { name: 'Ana Teste', email: 'ana@exemplo.com', phone: '+5511999999999' };

  console.log('\n== 1. Simulação (dry-run): preenche, printa, NÃO envia ==');
  const sim = await api('POST', '/jobs/portals/apply', { job: jobBase, portalId: 'gupy', dryRun: true, country: 'BR', answers });
  check('candidatura registrada como dry_run', sim.json?.application?.status === 'dry_run', sim.json?.application?.status ?? '');
  check('print salvo', /screenshots/.test(sim.json?.application?.report?.screenshot ?? ''), sim.json?.application?.report?.screenshot ?? 'sem print');
  const realSentAfterDryRun = fs.existsSync(ENVIADO_MARKER);
  check('NADA foi enviado no dry-run (marcador ausente)', !realSentAfterDryRun);

  console.log('\n== 2. Modo real: preenche, printa e CLICA em enviar ==');
  const real = await api('POST', '/jobs/portals/apply', { job: jobBase, portalId: 'gupy', dryRun: false, country: 'BR', answers });
  const realStatus = real.json?.application?.status;
  check('candidatura registrada como enviada', realStatus === 'submitted' || realStatus === 'success', `status=${realStatus}`);
  await wait(500);
  check('o ENVIO aconteceu de verdade (marcador gravado)', fs.existsSync(ENVIADO_MARKER));
  check('print de histórico salvo também no modo real', /screenshots/.test(real.json?.application?.report?.screenshot ?? ''), real.json?.application?.report?.screenshot ?? 'sem print');
  check('nota do relatório confirma o envio', /enviada|Candidatura enviada/i.test(real.json?.application?.report?.notes ?? ''), real.json?.application?.report?.notes ?? '');

  console.log('\n== 3. Config: nenhum dryRun fixo no backend ==');
  const cfg = await api('GET', '/config');
  check('GET /config expõe dryRun do config.json', typeof cfg.json?.config?.dryRun === 'boolean', JSON.stringify(cfg.json?.config?.dryRun));
  const health = await api('GET', '/health');
  check('GET /health espelha o dryRun', typeof health.json?.dryRun === 'boolean', JSON.stringify(health.json?.dryRun));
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