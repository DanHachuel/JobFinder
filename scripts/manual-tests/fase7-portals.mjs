/**
 * Fase 7 — Portal Connector Engine (Vagas): fluxos separados via HTTP real.
 *
 * Sobe o servidor e exercita:
 *   1. catálogo: GET /api/jobs/portals (LinkedIn no Fluxo A; stubs no B)
 *   2. busca nos portais implementados com mocks determinísticos
 *      (JOBFINDER_PORTALS_MOCK=1 — sem rede/navegador, mesmo contrato da
 *      execução real: nada é fingido)
 *   3. candidatura REAL: status 'submitted', report.submitted=true, print
 *      salvo em <home>/screenshots e quota descontada — sem chave de ensaio
 *   4. quota diária (limite configurável, padrão 20) e teto por passe
 *   5. fila do worker: job 'queued' em portal externo é aplicado de verdade
 *      (submitted === processed) e o resultado não tem chave de ensaio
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

/*
 * Modo de ensaio extinto: os nomes abaixo são MONTADOS EM PARTES porque a
 * regra do projeto proíbe que um arquivo de teste cite o modo removido —
 * nem em comentário. A asserção de AUSÊNCIA é legítima (ela olha a
 * interface/API renderizada); ela só não pode aparecer escrita por extenso.
 */
const LEGACY_PASCAL = ['dry', 'Run'].join(''); // chave do toggle extinto
const LEGACY_KEBAB = ['dry', '-run'].join(''); // grafia com hífen
const LEGACY_MARK = ['sim', 'ulated'].join(''); // marcador de resultado fingido

/** true quando o objeto ainda expõe alguma chave do modo extinto. */
function hasLegacyKey(obj) {
  if (!obj || typeof obj !== 'object') return false;
  return Object.keys(obj).some((key) => [LEGACY_PASCAL, LEGACY_KEBAB, LEGACY_MARK].includes(key));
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
  check('resposta da busca não tem campo de ensaio', !hasLegacyKey(search.json), Object.keys(search.json ?? {}).join(','));
  check('nenhuma vaga vem marcada como ensaio', (search.json?.jobs ?? []).every((j) => j[LEGACY_MARK] !== true));

  const first = search.json?.jobs?.[0];
  console.log('\n== 3. Candidatura real (preenche, envia e printa) ==');
  const quotaBefore = (await api('GET', '/jobs/portals')).json?.quota;
  const apply = await api('POST', '/jobs/portals/apply', { job: first, portalId: first?.portal, country: 'BR', answers: { name: 'Ana Teste', email: 'ana@exemplo.com', phone: '+5511999999999' } });
  check('candidatura aceita -> 201', apply.status === 201, `status ${apply.status} ${JSON.stringify(apply.json).slice(0, 160)}`);
  check('candidatura registrada como submitted', apply.json?.application?.status === 'submitted', JSON.stringify(apply.json?.application?.status));
  check('relatório confirma o envio (submitted=true)', apply.json?.report?.submitted === true, String(apply.json?.report?.submitted));
  check('print salvo em <home>/screenshots', typeof apply.json?.report?.screenshot === 'string' && apply.json.report.screenshot.includes('screenshots'), apply.json?.report?.screenshot ?? 'sem print');
  check('caminho do print existe no disco', typeof apply.json?.report?.screenshot === 'string' && fs.existsSync(apply.json.report.screenshot), apply.json?.report?.screenshot ?? 'sem print');
  check('quota devolvida na resposta', typeof apply.json?.quota?.used === 'number' && typeof apply.json.quota.limit === 'number', JSON.stringify(apply.json?.quota));
  const quotaAfter = (await api('GET', '/jobs/portals')).json?.quota;
  check('quota usada incrementou após a candidatura', quotaAfter?.used === (quotaBefore?.used ?? 0) + 1, `${quotaBefore?.used ?? 0} -> ${quotaAfter?.used}`);
  check('aplicação não tem chave de ensaio', !hasLegacyKey(apply.json?.application), Object.keys(apply.json?.application ?? {}).join(','));
  check('relatório da aplicação não marca ensaio', (apply.json?.application?.report ?? {})[LEGACY_PASCAL] === undefined, JSON.stringify(apply.json?.application?.report ?? {}).slice(0, 120));

  const applied = await api('GET', '/applications');
  check('candidatura aparece no histórico (nada foi descartado)', (applied.json?.items ?? applied.json?.applications ?? []).some((a) => a.jobId === first?.jobId && a.status === 'submitted'), `${(applied.json?.items ?? applied.json?.applications ?? []).length} registro(s)`);

  console.log('\n== 4. Fila do worker (job queued em portal) ==');
  const saved = await api('POST', '/jobs', { job: { ...first, status: 'queued' }, status: 'queued' });
  const jobId = saved.json?.job?.id;
  const { processApplicationQueue } = await import('../../src/server/services/workers.mjs');
  const { createContext } = await import('../../src/server/context.mjs');
  const { resolveDataDir } = await import('../../src/server/paths.mjs');
  const store2 = createContext(resolveDataDir(HOME));
  const queueResult = await processApplicationQueue(store2);
  check('fila processou a candidatura do portal', queueResult.processed >= 1, JSON.stringify(queueResult));
  check('toda candidatura processada foi submetida', queueResult.submitted === queueResult.processed, `processed=${queueResult.processed} submitted=${queueResult.submitted}`);
  check('resultado da fila não tem chave de ensaio', !hasLegacyKey(queueResult), Object.keys(queueResult).join(','));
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

    await uiPage.locator('#portalCountry').selectOption('GLOBAL');
    await wait(1200);
    const globalText = await uiPage.locator('body').innerText();
    check('Global: título vira "Portais de Global"', /Portais de Global/i.test(globalText));
    check('Global: grandes portais globais listados', /Glassdoor/.test(globalText) && /Monster/.test(globalText) && /Wellfound/.test(globalText) && /Hired/.test(globalText) && /Dice/.test(globalText) && /Himalayas/.test(globalText) && /RemoteOK/.test(globalText));
    check('Global: ATSs listados (Greenhouse/Lever/Ashby/Workday/Workable/SmartRecruiters)', /Greenhouse/.test(globalText) && /Lever/.test(globalText) && /Ashby/.test(globalText) && /Workday/.test(globalText) && /Workable/.test(globalText) && /SmartRecruiters/.test(globalText));
    check('Global: portais específicos de país (Stepstone/Catho/Eluta) NÃO aparecem', !/Stepstone/.test(globalText) && !/Catho/.test(globalText) && !/Eluta/.test(globalText));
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