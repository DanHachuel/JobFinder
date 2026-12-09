/**
 * tests/test_portals.js — Portal Connector Engine (Fase 4).
 *
 * Contratos verificados (comportamento, não strings):
 *   1. catálogo completo: todos os portais do PORTAIS.md mapeados, ids
 *      únicos, apenas Indeed/Gupy implementados
 *   2. match SEMPRE via API de IA (OpenAI): prompt com currículo + vaga,
 *      resposta preenche matchScore/missingSkills/matchSummary; sem chave
 *      configurada a IA devolve erro claro — nada de fallback local/TF-IDF
 *   3. BasePortalScraper: heurística de preenchimento (pickAnswer) e a
 *      fixture determinística dos portais (JOBFINDER_PORTALS_MOCK=1 devolve
 *      vagas e o MESMO contrato de candidatura real, sem navegador)
 *   4. URLs de busca respeitam o domínio local do Indeed por país
 *   5. fila do worker: teto por passe + quota diária, sem simulação
 *
 * Rodar com: node --test tests/test_portals.js
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

import {
  PORTALS,
  PORTALS_BY_ID,
  listPortals,
  getPortal,
  implementedPortals,
  buildSearchUrl,
} from '../src/server/services/jobs/portals/PortalsRegistry.js';
import { clampScore, parseMatchJson, matchJobWithLLM, answerOpenQuestion } from '../src/server/services/jobs/portals/portalMatch.mjs';
import { pickAnswer } from '../src/server/services/jobs/portals/BasePortalScraper.js';
import { mockJobs as indeedMock } from '../src/server/services/jobs/portals/IndeedPortal.js';
import { mockJobs as gupyMock } from '../src/server/services/jobs/portals/GupyPortal.js';

const PORTAIS_MD_NAMES = [
  'indeed', 'visasponsor-jobs', 'jobgether', 'expatjobs-io', 'eures',
  'builtincalgary', 'communitech', 'jobs-ca', 'wellfound', 'eluta', 'find-your-job', 'symplehired', 'randstad',
  'infojobs', 'make-it-in-germany', 'englishjobs-de', 'stepstone', 'monster', 'get-in-it', 'chancekarte', 'xing-jobs', 'talkkompass',
  'jobbird', 'welcome-to-nl', 'werk-nl', 'glassdoor', 'robin-jobs', 'intermediair',
  'drushim', 'secrettelaviv', 'hire-me-il', 'builtin-israel', 'trueup-il', 'goozali',
  'dice', 'jobs-ch', 'empleate', 'work-in-finland', 'jobly-fi', 'workinlithuania', 'cvbankas', 'work-in-denmark',
  'gupy', 'catho', 'nerdin', 'seek', 'techforce-au',
  // ATSs (Applicant Tracking Systems) e grandes portais globais
  'greenhouse', 'lever', 'ashby', 'workday', 'workable', 'smartrecruiters',
  'hired', 'himalayas', 'remoteok',
];

test('catálogo: todos os portais do PORTAIS.md estão mapeados', () => {
  for (const id of PORTAIS_MD_NAMES) {
    assert.ok(PORTALS_BY_ID[id], `portal ausente no registro: ${id}`);
  }
});

test('catálogo: ids únicos e sem duplicata', () => {
  const ids = PORTALS.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('catálogo: implementados têm caminho real (scraper ou provider HTTP)', () => {
  for (const portal of PORTALS) {
    if (portal.id === 'linkedin') continue; // Fluxo A: LinkedInAdapter, fora do registry
    if (portal.status !== 'implemented') {
      assert.equal(portal.supportsSearch, false, `${portal.id} (stub) não deveria suportar busca`);
      continue;
    }
    assert.ok(
      typeof portal.provider === 'string' && portal.provider.length > 0 ? true : ['indeed', 'gupy'].includes(portal.id),
      `${portal.id} implementado sem provider nem scraper`
    );
    assert.equal(portal.supportsSearch, true, `${portal.id} implementado deveria suportar busca`);
  }
  // Portais pedidos nesta etapa existem com o campo esperado.
  const implemented = implementedPortals().map((p) => p.id);
  for (const id of ['smartrecruiters', 'recruitee', 'personio', 'workday', 'icims', 'teamtailor', 'breezy']) {
    assert.ok(implemented.includes(id), `ATS ${id} deveria estar implementado`);
  }
  for (const id of ['remotive', 'jobicy', 'arbeitnow', 'wwr', 'workingnomads', 'fourdayweek', 'themuse', 'builtin']) {
    assert.ok(implemented.includes(id), `portal ${id} deveria estar implementado`);
  }
  for (const id of ['adzuna', 'reed', 'usajobs', 'findwork', 'jooble']) {
    assert.ok(implemented.includes(id), `portal com chave ${id} deveria estar implementado`);
  }
});

test('catálogo: ATSs e portais globais cobrem todos os países (countries "*")', () => {
  for (const id of [
    'greenhouse', 'lever', 'ashby', 'workday', 'workable', 'smartrecruiters',
    'hired', 'himalayas', 'remoteok', 'glassdoor', 'monster', 'dice', 'wellfound',
  ]) {
    const portal = PORTALS_BY_ID[id];
    assert.ok(portal, `portal ausente no registro: ${id}`);
    assert.equal(portal.region, 'global', `${id} deveria ser global`);
    assert.ok(portal.countries.includes('*'), `${id} deveria cobrir todos os países`);
  }
});

test('catálogo: listPortals expõe o que a UI precisa', () => {
  const list = listPortals();
  assert.equal(list.length, PORTALS.length);
  for (const p of list) {
    assert.ok('supportsSearch' in p && 'status' in p && 'countries' in p, `campos da UI ausentes em ${p.id}`);
  }
});

test('catálogo: LinkedIn é fluxo interno — nunca na lista de portais externos', () => {
  assert.equal(PORTALS_BY_ID['linkedin'].isInternalFlow, true);
  const list = listPortals();
  const linkedin = list.find((p) => p.id === 'linkedin');
  assert.equal(linkedin.isInternalFlow, true, 'listPortals deve expor a flag para a UI filtrar');
  const externos = list.filter((p) => !p.isInternalFlow);
  assert.ok(!externos.some((p) => p.id === 'linkedin'), 'LinkedIn não pode aparecer como portal externo');
  assert.ok(externos.some((p) => p.id === 'indeed'), 'portais externos seguem na lista (ex.: Indeed)');
});

test('URLs de busca: Indeed troca de domínio por país', () => {
  const indeed = getPortal('indeed');
  const br = buildSearchUrl(indeed, 'nodejs dev', 'sao paulo', 'br');
  const ca = buildSearchUrl(indeed, 'nodejs dev', 'toronto', 'ca');
  assert.match(br, /br\.indeed\.com/, br);
  assert.match(ca, /ca\.indeed\.com/, ca);
  assert.match(br, /q=nodejs%20dev/, br);
  assert.match(decodeURIComponent(br), /nodejs dev/, 'query preservada');
});

// ---- match: SEMPRE via API de IA (sem fallback local) --------------------

/**
 * Sobe um endpoint OpenAI-compatible local (contrato REAL de HTTP): devolve
 * `reply` em choices[0].message.content e registra o corpo recebido.
 * @returns {Promise<{ baseUrl: string, received: object[], close: () => Promise<void> }>}
 */
function startLlmServer(reply) {
  const received = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      received.push({ url: req.url, body: JSON.parse(body || '{}') });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ baseUrl: `http://127.0.0.1:${server.address().port}/v1`, received, close: () => new Promise((done) => server.close(done)) });
    });
  });
}

const RESUME = { text: 'Dev Node.js com React e TypeScript. Experiência em APIs REST e PostgreSQL.', skills: ['node', 'react', 'typescript'] };
const JOB = { title: 'Dev Node.js Senior', company: 'Tech', description: 'Node.js, TypeScript, REST, Kubernetes.' };
const llmCtx = (baseUrl) => ({ config: { llm: { provider: 'openai', apiKey: 'test-key', baseUrl, model: 'gpt-test' } } });

test('match: parse do JSON da IA e score clampeado', () => {
  const parsed = parseMatchJson('texto antes {"score": 87, "missingSkills": ["k8s"], "matchedSkills": ["node"]} depois');
  assert.equal(parsed.score, 87);
  assert.equal(clampScore(87), 87);
  assert.equal(clampScore(-5), 0);
  assert.equal(clampScore(120), 100);
  assert.equal(clampScore('abc'), 0);
  assert.equal(parseMatchJson('sem json aqui'), null);
});

test('match: sem API key a IA devolve erro claro (nunca score por heurística local)', async () => {
  // Formatos aceitos: `llmProviders` (cascata, 0.1.44) e o `llm` legado.
  const ctx = { config: { llm: { provider: 'openai', apiKey: '' } } };
  await assert.rejects(
    () => matchJobWithLLM(ctx, RESUME, JOB),
    (err) => {
      assert.equal(err.status, 503);
      assert.equal(err.code, 'llm_key_required');
      assert.match(err.message, /Necessário configurar ao menos um provedor de IA com API key/);
      return true;
    }
  );
  await assert.rejects(
    () => matchJobWithLLM({ config: { llmProviders: [] } }, RESUME, JOB),
    (err) => err.status === 503
  );
});

test('match: sem currículo salvo devolve score 0 com aviso (sem chamar a API)', async () => {
  const result = await matchJobWithLLM(llmCtx('http://127.0.0.1:1'), null, JOB);
  assert.equal(result.source, 'none');
  assert.equal(result.matchScore, 0);
  assert.deepEqual(result.missingSkills, []);
  assert.match(result.matchSummary, /Envie seu currículo/);
});

test('match: IA recebe currículo + descrição da vaga e devolve score, lacunas e resumo', async () => {
  const reply = JSON.stringify({
    score: 87,
    missingSkills: ['kubernetes'],
    matchedSkills: ['node', 'react', 'typescript'],
    matchSummary: 'Boa aderência: faltam Kubernetes e práticas de orquestração.',
  });
  const llm = await startLlmServer(reply);
  try {
    const result = await matchJobWithLLM(llmCtx(llm.baseUrl), RESUME, JOB);
    assert.equal(result.source, 'llm');
    assert.equal(result.matchScore, 87);
    assert.deepEqual(result.missingSkills, ['kubernetes']);
    assert.deepEqual(result.matchedSkills, ['node', 'react', 'typescript']);
    assert.match(result.matchSummary, /Kubernetes/);

    // O prompt realmente levado à API contém currículo e descrição da vaga.
    assert.equal(llm.received.length, 1);
    const messages = llm.received[0].body.messages;
    const userPrompt = messages.map((m) => m.content).join('\n');
    assert.match(userPrompt, /CURRÍCULO:/);
    assert.match(userPrompt, /VAGA:/);
    assert.match(userPrompt, /Dev Node\.js com React/);
    assert.match(userPrompt, /Kubernetes/);
  } finally {
    await llm.close();
  }
});

test('match: resposta da IA sem JSON de match devolve erro claro (sem fallback local)', async () => {
  const llm = await startLlmServer('texto puro, sem JSON nenhum');
  try {
    await assert.rejects(
      () => matchJobWithLLM(llmCtx(llm.baseUrl), RESUME, JOB),
      (err) => {
        assert.equal(err.status, 502);
        assert.equal(err.code, 'llm_invalid_response');
        return true;
      }
    );
  } finally {
    await llm.close();
  }
});

test('match: IA inalcançável devolve erro acionável (sem fallback local)', async () => {
  await assert.rejects(
    () => matchJobWithLLM(llmCtx('http://127.0.0.1:1'), RESUME, JOB),
    (err) => {
      assert.equal(err.status, 502);
      assert.equal(err.code, 'llm_unavailable');
      return true;
    }
  );
});

test('match: resposta aberta sem credencial devolve vazio (intervenção manual)', async () => {
  const answer = await answerOpenQuestion({ llm: { provider: 'openai', apiKey: '' } }, { question: 'Por que você?', job: {}, resume: {} });
  assert.equal(answer, '');
});

test('scraper: pickAnswer escolhe o campo certo pelo nome', () => {
  const answers = { email: 'eu@exemplo.com', phone: '+5511999999999', name: 'Ana' };
  assert.equal(pickAnswer(answers, 'E-mail corporativo'), 'eu@exemplo.com');
  assert.equal(pickAnswer(answers, 'Telefone celular'), '+5511999999999');
  assert.equal(pickAnswer(answers, 'Seu nome completo'), 'Ana');
  assert.equal(pickAnswer(null, 'qualquer'), null);
});

test('mock: portais devolvem vagas determinísticas para os testes de contrato', () => {
  const indeed = indeedMock('https://br.indeed.com/jobs');
  const gupy = gupyMock('https://portal.gupy.io');
  assert.deepEqual(indeed.map((j) => j.portal), ['indeed', 'indeed']);
  assert.deepEqual(gupy.map((j) => j.portal), ['gupy', 'gupy']);
  for (const job of [...indeed, ...gupy]) {
    assert.ok(job.url && job.title && job.jobId, 'vaga mock sem identificador/url/título');
    assert.equal(typeof job.easyApply, 'boolean', 'easyApply deve ser booleano (mock inclui vaga sem apply)');
  }
  // Gupy: candidatura toda via portal; Indeed: uma vaga exige site externo.
  assert.ok(gupy.every((j) => j.easyApply === true));
  assert.ok(indeed.some((j) => j.easyApply === false));
});

test('workers: fila respeita teto por passe e quota diária — sem simulação', async () => {
  // A fixture determinística dos portais (JOBFINDER_PORTALS_MOCK=1) evita
  // abrir navegador num teste unitário: o contrato devolvido é o REAL.
  process.env.JOBFINDER_PORTALS_MOCK = '1';
  const { processApplicationQueue, APPLICATIONS_PER_PASS } = await import('../src/server/services/workers.mjs');
  assert.ok(APPLICATIONS_PER_PASS >= 1 && APPLICATIONS_PER_PASS <= 5);
  const store = {
    list: (name) => (name === 'jobs.json'
      ? [
          { id: 'j1', jobId: 'm1', url: 'https://x/1', status: 'queued', portal: 'gupy' },
          { id: 'j2', jobId: 'm2', url: 'https://x/2', status: 'queued', portal: 'gupy' },
          { id: 'j3', jobId: 'm3', url: 'https://x/3', status: 'queued', portal: 'gupy' },
        ]
      : []),
    patch: async () => ({}),
    create: async () => ({ id: 'app-mock' }),
    read: () => [],
  };
  const result = await processApplicationQueue({
    store,
    // Modo real: a fixture devolve o envio confirmado, como o scraper real.
    config: { limits: { applicationsPerDay: 2 } },
    logger: null,
  });
  assert.equal(result.processed, 2, 'quota diária de 2 segura a terceira vaga');
  assert.equal(result.submitted, result.processed, 'toda candidatura processada é enviada');
  assert.equal(result.failed, 0);
  delete process.env.JOBFINDER_PORTALS_MOCK;
});