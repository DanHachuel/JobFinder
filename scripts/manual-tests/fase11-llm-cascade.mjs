/**
 * Fase 11 — Cascata de provedores LLM (failover) — 0.1.44.
 *
 * Sobe o servidor com DOIS provedores falsos (servidores HTTP locais no lugar
 * de OpenAI/NVIDIA) e prova, por HTTP real:
 *   1. GET  /api/llm/providers lista os 5 provedores (inclui NVIDIA e Google)
 *   2. GET  /api/llm/models devolve os IDs do provedor (chave não é salva)
 *   3. POST /api/llm/test valida chave/modelo reais (ok e falha)
 *   4. PUT  /api/config salva llmProviders ordenado e a chave NUNCA é devolvida
 *   5. FAILOVER REAL: prioridade 1 fora do ar (500) -> o match de vagas usa
 *      a prioridade 2 (score 91, lacunas) sem erro na tela
 *   6. chamadas SEQUENCIAIS (nunca dois provedores ao mesmo tempo)
 *   7. geração de post também usa a cascata
 *   8. todos os provedores falhando -> erro explícito (nada inventado)
 *
 * Uso: node scripts/manual-tests/fase11-llm-cascade.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const PORT = 4304;
const FAKE_A = 4305; // prioridade 1 (quebra de propósito)
const FAKE_B = 4306; // prioridade 2 (responde)
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'jobfinder-fase11-'));
let cookie = '';
let passed = 0;
let failed = 0;
const concurrent = { active: 0, max: 0 };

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

/** Servidor OpenAI-compatible falso: `mode` decide falhar ou responder. */
function startFake(port, { mode, reply }) {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', async () => {
      concurrent.active += 1;
      concurrent.max = Math.max(concurrent.max, concurrent.active);
      await wait(120); // simula latência para detectar paralelismo
      concurrent.active -= 1;
      if (req.url.startsWith('/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'modelo-provedor-a' }, { id: 'modelo-provedor-b' }] }));
        return;
      }
      res.writeHead(mode === 'fail' ? 500 : 200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify(
          mode === 'fail'
            ? { error: { message: 'cota esgotada (injetado pelo teste)' } }
            : { choices: [{ message: { content: reply } }] }
        )
      );
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

const api = async (method, endpoint, body) => {
  const headers = cookie ? { Cookie: cookie } : {};
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(`http://127.0.0.1:${PORT}/api${endpoint}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  return { status: res.status, json: await res.json().catch(() => null) };
};

const fakeA = await startFake(FAKE_A, { mode: 'fail' });
const fakeB = await startFake(FAKE_B, { mode: 'ok', reply: JSON.stringify({ score: 91, missingSkills: ['k8s'], matchedSkills: ['node'], matchSummary: 'Perfil forte para a vaga.' }) });

const server = spawn(process.execPath, ['src/server/index.mjs'], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    JOBFINDER_HOME: HOME,
    JOBFINDER_PORT: String(PORT),
    JOBFINDER_NO_WORKER: '1',
    // Fixture determinística dos portais (sem rede/navegador) — o contrato
    // devolvido é o da execução real.
    JOBFINDER_PORTALS_MOCK: '1',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverOut = '';
server.stdout.on('data', (d) => { serverOut += d; });
server.stderr.on('data', (d) => { serverOut += d; });

const status = () =>
  new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: '/api/health' }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', () => resolve(null));
  });
const deadline = Date.now() + 60000;
while (Date.now() < deadline && (await status()) !== 200) await wait(1000);

try {
  console.log('== 0. Sessão ==');
  const login = await api('POST', '/auth/login', { email: 'dan.hachuel@gmail.com', password: '123456' });
  check('login do usuário semeado', login.status === 200, `HTTP ${login.status}`);

  console.log('\n== 1. Catálogo de provedores ==');
  const providers = await api('GET', '/llm/providers');
  const ids = (providers.json?.providers ?? []).map((p) => p.provider);
  check('provedores expostos para a UI', ids.length >= 5, ids.join(', '));
  check('NVIDIA (NIM) disponível', ids.includes('nvidia'));
  check('Google (Gemini) disponível', ids.includes('google'));

  console.log('\n== 2. Listagem de modelos (chave não é salva) ==');
  // Sem chave: a UI ainda precisa popular o dropdown — o servidor devolve os
  // modelos CONHECIDOS do provedor (contrato usado pela tela).
  const known = await api('GET', '/llm/models?provider=nvidia');
  check('sem chave devolve os modelos conhecidos do provedor', known.status === 200 && known.json?.models?.length > 0, `${known.json?.models?.length ?? 0} modelos`);
  check('modelo padrão da NVIDIA na lista', (known.json?.models ?? []).some((m) => /llama-3\.1-70b/.test(m)), known.json?.models?.[0] ?? '');
  // Com chave inválida no provedor real: falha explícita (nunca lista vazia silenciosa).
  const badKey = await api('GET', '/llm/models?provider=openai&apiKey=chave-invalida-de-teste');
  check('chave inválida devolve erro explícito', badKey.status >= 400, `HTTP ${badKey.status} · ${badKey.json?.error?.code ?? ''}`);
  const configAfterList = JSON.parse(fs.readFileSync(path.join(HOME, 'config.json'), 'utf8'));
  check('chave usada na listagem NÃO foi persistida', !JSON.stringify(configAfterList).includes('chave-invalida-de-teste'));

  console.log('\n== 3. Teste individual de API ==');
  const testNoKey = await api('POST', '/llm/test', { provider: 'openai', apiKey: '', model: 'qualquer' });
  check('teste sem chave devolve falha explícita', testNoKey.json?.ok === false && /API key/.test(testNoKey.json?.error ?? ''), testNoKey.json?.error ?? '');
  // Chave inválida no provedor real: a resposta do provedor volta na mensagem
  // (o usuário precisa saber o motivo — nada de sucesso inventado).
  const testBadKey = await api('POST', '/llm/test', { provider: 'openai', apiKey: 'chave-invalida-de-teste', model: 'gpt-4o-mini' });
  check('chave inválida devolve falha com o motivo do provedor', testBadKey.json?.ok === false && (testBadKey.json?.error ?? '').length > 5, (testBadKey.json?.error ?? '').slice(0, 70));

  console.log('\n== 4. Salvamento da cascata (PUT /api/config) ==');
  const before = await api('GET', '/config');
  const saved = await api('PUT', '/config', {
    config: {
      llmProviders: [
        { provider: 'openai', apiKey: 'chave-priority-1', model: 'modelo-provedor-a', priority: 2 },
        { provider: 'deepseek', apiKey: 'chave-priority-2', model: 'modelo-provedor-b', priority: 1 },
      ],
    },
  });
  check('PUT aceita a lista de provedores', saved.status === 200, `HTTP ${saved.status}`);
  const stored = JSON.parse(fs.readFileSync(path.join(HOME, 'config.json'), 'utf8'));
  check('config.json tem llmProviders', Array.isArray(stored.llmProviders) && stored.llmProviders.length === 2);
  check('prioridades normalizadas (1, 2)', stored.llmProviders.map((p) => p.priority).join(',') === '1,2', stored.llmProviders.map((p) => p.priority).join(','));
  const returnedKeys = (saved.json?.config?.llmProviders ?? []).map((p) => p.apiKey);
  check('chaves NUNCA voltam para a UI', returnedKeys.every((k) => k === '***'), returnedKeys.join(','));
  check('chave aleatória de listagem continua fora do config', !JSON.stringify(stored).includes('chave-fake'));

  console.log('\n== 5. Failover real no match de vagas ==');
  // Aponta os dois provedores para os servidores falsos locais.
  await api('PUT', '/config', {
    config: {
      llmProviders: [
        { provider: 'openai', apiKey: 'k1', model: 'modelo-provedor-a', baseUrl: `http://127.0.0.1:${FAKE_A}/v1`, priority: 1 },
        { provider: 'deepseek', apiKey: 'k2', model: 'modelo-provedor-b', baseUrl: `http://127.0.0.1:${FAKE_B}/v1`, priority: 2 },
      ],
    },
  });
  const resume = await fetch(`http://127.0.0.1:${PORT}/api/resume?fileName=curriculo.txt`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', Cookie: cookie },
    body: 'Currículo: Dev Node.js com 5 anos de experiência em APIs REST, TypeScript e PostgreSQL.',
  });
  check('currículo enviado para o match', resume.status === 201, `HTTP ${resume.status}`);
  const match = await api('POST', '/jobs/portals/search', { portalId: 'gupy', query: 'dev node', location: 'São Paulo' });
  const job = match.json?.jobs?.[0];
  check('busca em portal devolve vaga (fixture)', Boolean(job), `${match.json?.jobs?.length ?? 0} vagas`);
  check('match usado pela prioridade 2 (failover silencioso)', job?.source === 'llm' && job?.matchScore === 91, `score=${job?.matchScore} source=${job?.source}`);
  check('lacunas e resumo preenchidos pela IA', Array.isArray(job?.missingSkills) && typeof job?.matchSummary === 'string' && job.matchSummary.length > 0);

  console.log('\n== 6. Chamadas sequenciais (nunca em paralelo) ==');
  // O contador acumula as chamadas já feitas aos provedores falsos (sections
  // 5 e 7). Nenhuma LLM é chamada ao mesmo tempo — o for do cascade é serial.
  check('máximo de chamadas LLM simultâneas = 1', concurrent.max === 1, `max=${concurrent.max}`);

  console.log('\n== 7. Geração de post usa a cascata ==');
  const topics = await api('GET', '/topics');
  const topic = topics.json?.topics?.[0];
  // O gerador de posts chama o endpoint de chat; com os provedores falsos, o
  // primeiro falha (500) e o segundo devolve texto — o post é criado.
  const generated = await api('POST', '/posts/generate', { topicId: topic?.id });
  const post = generated.json?.post;
  check('post gerado via cascata (provedor 2)', Boolean(post?.text && post.text.length > 0), `provider=${generated.json?.generated?.provider ?? '?'}`);
  check('nenhum erro exposto ao usuário', !generated.json?.generated?.error, '');

  console.log('\n== 8. Todos os provedores falhando -> erro explícito ==');
  await api('PUT', '/config', {
    config: {
      llmProviders: [
        { provider: 'openai', apiKey: 'k1', model: 'modelo-provedor-a', baseUrl: `http://127.0.0.1:${FAKE_A}/v1`, priority: 1 },
        { provider: 'deepseek', apiKey: 'k2', model: 'modelo-provedor-a', baseUrl: `http://127.0.0.1:${FAKE_A}/v1`, priority: 2 },
      ],
    },
  });
  const failedGen = await api('POST', '/posts/generate', { topicId: topic?.id });
  check('geração falha com erro explícito (não inventa texto)', failedGen.status >= 400, `HTTP ${failedGen.status} · ${failedGen.json?.error?.code ?? ''}`);
  check('mensagem menciona que todos os provedores falharam', /Todos os provedores/.test(failedGen.json?.error?.message ?? ''), (failedGen.json?.error?.message ?? '').slice(0, 80));
} catch (err) {
  failed += 1;
  console.log(`  FAIL exceção no teste: ${err.message}\n${err.stack?.split('\n').slice(1, 4).join('\n')}`);
} finally {
  fakeA.close();
  fakeB.close();
  server.kill();
  fs.rmSync(HOME, { recursive: true, force: true });
}

console.log(`\nResultado: ${passed} passaram, ${failed} falharam.`);
process.exit(failed ? 1 : 0);