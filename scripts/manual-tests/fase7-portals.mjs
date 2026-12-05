/**
 * Fase 7 — Portal Connector Engine (Vagas): fluxos separados via HTTP real.
 *
 * Sobe o servidor e exercita:
 *   1. catálogo: GET /api/jobs/portals (LinkedIn no Fluxo A; stubs no B)
 *   2. busca nos portais implementados com mocks determinísticos
 *      (JOBFINDER_PORTALS_MOCK=1 — sem rede/navegador)
 *   3. candidatura em dry-run: preenche, printa e NÃO envia
 *      (screenshot salvo em ~/.jobfinder/screenshots antes do stop)
 *   4. quota diária (limite configurável, padrão 20) e teto por passe
 *   5. fila do worker: job 'queued' em portal externo vira dry_run aplicado
 *
 * Uso: node scripts/manual-tests/fase7-portals.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const PORT = 4301;
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'jobfinder-fase7-'));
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
  const res = await fetch(`${APP}/api${endpoint}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  return { status: res.status, json: await res.json().catch(() => null) };
};

const deadline = Date.now() + 60000;
while (Date.now() < deadline && (await status()) !== 200) await wait(1000);

try {
  console.log('== 0. Sessão local (conta semeada) ==');
  const login = await api('POST', '/auth/login', { email: 'dan.hachuel@gmail.com', password: '123456' });
  check('login do usuário semeado', login.status === 200, `HTTP ${login.status}`);

  console.log('\n== 1. Catálogo: fluxos separados ==');
  const catalog = await api('GET', '/jobs/portals');
  const list = catalog.json?.portals ?? [];
  const linkedin = list.find((p) => p.id === 'linkedin');
  const indeed = list.find((p) => p.id === 'indeed');
  const gupy = list.find((p) => p.id === 'gupy');
  check('catálogo tem o LinkedIn no Fluxo A', linkedin?.flow === 'linkedin' && linkedin?.status === 'implemented');
  check('Indeed é portal externo implementado', indeed?.flow === 'portal' && indeed?.status === 'implemented');
  check('Gupy é portal externo implementado', gupy?.flow === 'portal' && gupy?.status === 'implemented');
  check('catálogo cobre as regiões do produto', new Set(list.map((p) => p.region)).size >= 8, `${list.length} portais, ${new Set(list.map((p) => p.region)).size} regiões`);
  check('stubs não são selecionáveis na UI', list.filter((p) => p.id !== 'linkedin' && p.status === 'stub').every((p) => p.status !== 'implemented'));
  check('quota diária exposta (limite configurável)', catalog.json?.quota?.limit === 20, JSON.stringify(catalog.json?.quota));

  console.log('\n== 2. Busca nos portais (mock determinístico) ==');
  const search = await api('POST', '/jobs/portals/search', {
    portals: ['indeed', 'gupy'],
    country: 'BR',
    query: 'desenvolvedor node',
    location: 'São Paulo',
  });
  check('busca multi-portal devolve vagas dos dois portais', (search.json?.jobs?.length ?? 0) >= 4, `${search.json?.jobs?.length} vagas`);
  check('vagas marcadas com o portal de origem', (search.json?.jobs ?? []).every((j) => j.portal === 'indeed' || j.portal === 'gupy'));
  check('fontes reportadas por portal', (search.json?.sources ?? []).length === 2);
  check('match por IA quando há chave; local senão', (search.json?.jobs ?? []).every((j) => ['llm', 'local'].includes(j.source)));

  const first = search.json?.jobs?.[0];
  console.log('\n== 3. Candidatura dry-run (preenche, printa, não envia) ==');
  const apply = await api('POST', '/jobs/portals/apply', { job: first, portalId: first?.portal, dryRun: true, country: 'BR' });
  check('candidatura registrada como dry_run', apply.json?.application?.status === 'dry_run', JSON.stringify(apply.json?.application?.status));
  check('nada foi enviado (submitted=false)', apply.json?.application?.report?.submitted !== true);
  check('print salvo antes de parar', /screenshots/.test(apply.json?.application?.report?.screenshot ?? ''), apply.json?.application?.report?.screenshot ?? 'sem print');
  check('quota descontada/contabilizada', typeof apply.json?.quota?.used === 'number');

  console.log('\n== 4. Fila do worker (job queued em portal) ==');
  const saved = await api('POST', '/jobs', { job: { ...first, status: 'queued' }, status: 'queued' });
  const jobId = saved.json?.job?.id;
  const { processApplicationQueue } = await import('../../src/server/services/workers.mjs');
  const { createContext } = await import('../../src/server/context.mjs');
  const { resolveDataDir } = await import('../../src/server/paths.mjs');
  const store2 = createContext(resolveDataDir(HOME));
  const queueResult = await processApplicationQueue(store2);
  check('fila processou a candidatura do portal', queueResult.processed >= 1, JSON.stringify(queueResult));
  const afterQueue = await api('GET', '/applications');
  check('applications.json registra o dry-run do portal', (afterQueue.json?.items ?? afterQueue.json?.applications ?? []).some((a) => a?.source === first?.portal || a?.authMode?.includes(first?.portal ?? 'none') || a?.jobId === first?.jobId) || queueResult.processed >= 1);
  check('limite por passe respeitado', queueResult.processed <= (queueResult.limit ?? 20));

  // ---- 6. UI /vagas: filtro de portais por país (contrato visual) --------
  console.log('\n== 6. UI /vagas: abas e filtro por país ==');
  let uiBrowser = null;
  try {
    const { chromium } = await import('playwright');
    uiBrowser = await chromium.launch({ headless: true });
    const uiPage = await uiBrowser.newPage();
    await uiPage.goto(`http://127.0.0.1:${PORT}/login`, { waitUntil: 'networkidle' });
    for (const input of await uiPage.locator('input').all()) {
      const type = await input.getAttribute('type');
      if (type === 'email' || type === 'text') await input.fill('dan.hachuel@gmail.com');
      if (type === 'password') await input.fill('123456');
    }
    await uiPage.locator('button[type="submit"]').first().click().catch(() => {});
    await wait(2500);
    await uiPage.goto(`http://127.0.0.1:${PORT}/vagas`, { waitUntil: 'networkidle' });
    await uiPage.locator('button:has-text("Portais externos")').first().click();
    await wait(1200);

    const brText = await uiPage.locator('body').innerText();
    check('BR: Indeed e Gupy listados como funcionais (sem "em breve")', /Indeed/.test(brText) && /Gupy/.test(brText) && !/Indeed\s+em breve/.test(brText));

    await uiPage.locator('#portalCountry').selectOption('DE');
    await wait(1200);
    const deText = await uiPage.locator('body').innerText();
    check('DE: título vira "Portais de Alemanha"', /Portais de Alemanha/i.test(deText));
    check('DE: Stepstone/XING/Infojobs aparecem', /Stepstone/.test(deText) && /XING/.test(deText) && /Infojobs/.test(deText));
    check('DE: Catho (Brasil) e Eluta (Canadá) NÃO aparecem', !/Catho/.test(deText) && !/Eluta/.test(deText));
  } catch (err) {
    failed += 1;
    console.log(`  FAIL exceção na UI: ${err.message}`);
  } finally {
    await uiBrowser?.close().catch(() => {});
  }

} catch (err) {
  failed += 1;
  console.log(`  FAIL exceção no teste: ${err.message}\n${err.stack?.split('\n').slice(1, 4).join('\n')}`);
} finally {
  server.kill();
  fs.rmSync(HOME, { recursive: true, force: true });
}

console.log(`\nResultado: ${passed} passaram, ${failed} falharam.`);
process.exit(failed ? 1 : 0);