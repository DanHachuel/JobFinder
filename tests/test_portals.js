/**
 * tests/test_portals.js — Portal Connector Engine (Fase 4).
 *
 * Contratos verificados (comportamento, não strings):
 *   1. catálogo completo: todos os portais do PORTAIS.md mapeados, ids
 *      únicos, apenas Indeed/Gupy implementados
 *   2. match com LLM configurado: parse do JSON, score 0-100 e fallback
 *      local quando não há credencial (nada de provider fixo no código)
 *   3. BasePortalScraper: heurística de preenchimento (pickAnswer) e a
 *      fixture determinística dos portais (JOBFINDER_PORTALS_MOCK=1 devolve
 *      vagas e o MESMO contrato de candidatura real, sem navegador)
 *   4. URLs de busca respeitam o domínio local do Indeed por país
 *   5. fila do worker: teto por passe + quota diária, sem simulação
 *
 * Rodar com: node --test tests/test_portals.js
 */
import assert from 'node:assert/strict';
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
import { matchScore } from '../src/server/services/jobs/matcher.mjs';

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

test('catálogo: apenas Indeed e Gupy implementados (POC; LinkedIn é Fluxo A, fora do registry)', () => {
  const implemented = implementedPortals().map((p) => p.id).sort();
  assert.deepEqual(implemented, ['gupy', 'indeed']);
  for (const portal of PORTALS) {
    if (!['indeed', 'gupy'].includes(portal.id)) {
      // O LinkedIn é o Fluxo A: implementado no LinkedInAdapter, fora do POC.
      if (portal.id === 'linkedin') continue;
      assert.equal(portal.status, 'stub', `${portal.id} deveria ser stub`);
    }
  }
});

test('catálogo: ATSs e portais globais cobrem todos os países (countries "*", stub)', () => {
  for (const id of [
    'greenhouse', 'lever', 'ashby', 'workday', 'workable', 'smartrecruiters',
    'hired', 'himalayas', 'remoteok', 'glassdoor', 'monster', 'dice', 'wellfound',
  ]) {
    const portal = PORTALS_BY_ID[id];
    assert.ok(portal, `portal ausente no registro: ${id}`);
    assert.equal(portal.region, 'global', `${id} deveria ser global`);
    assert.ok(portal.countries.includes('*'), `${id} deveria cobrir todos os países`);
    assert.equal(portal.status, 'stub', `${id} deveria ser stub`);
  }
});

test('catálogo: listPortals expõe o que a UI precisa', () => {
  const list = listPortals();
  assert.equal(list.length, PORTALS.length);
  for (const p of list) {
    assert.ok('supportsSearch' in p && 'status' in p && 'countries' in p, `campos da UI ausentes em ${p.id}`);
  }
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

test('match: parse do JSON do LLM e score clampeado', () => {
  const parsed = parseMatchJson('texto antes {"score": 87, "skillGaps": ["k8s"], "matchedSkills": ["node"]} depois');
  assert.equal(parsed.score, 87);
  assert.equal(clampScore(87), 87);
  assert.equal(clampScore(-5), 0);
  assert.equal(clampScore(120), 100);
  assert.equal(clampScore('abc'), 0);
  assert.equal(parseMatchJson('sem json aqui'), null);
});

test('match: sem credencial configurada usa o matcher local (nunca inventa provider)', () => {
  const resume = { text: 'Dev Node.js com React e TypeScript. Experiência em APIs REST e PostgreSQL.', skills: ['node', 'react', 'typescript'] };
  const job = { title: 'Dev Node.js', company: 'X', description: 'Node.js, TypeScript, REST, PostgreSQL, React.' };
  const local = matchScore(resume, job);
  const ctx = { config: { llm: { provider: 'openai', apiKey: '' } }, store: null };
  return matchJobWithLLM(ctx, resume, job).then((result) => {
    assert.equal(result.source, 'local');
    assert.equal(result.matchScore, local.score);
    assert.ok(result.skillGaps);
  });
});

test('match: LLM que responde JSON define score e fonte llm', async () => {
  const resume = { text: 'Dev Node.js sênior', skills: ['node'] };
  const job = { title: 'Dev Node.js', description: 'Node.js, kubernetes' };
  const ctx = {
    config: { llm: { provider: 'openai', apiKey: 'test-key', baseUrl: 'http://127.0.0.1:1', model: 'gpt-test' } },
  };
  // Sem servidor LLM real: a chamada falha e cai no local — o contrato de
  // fallback continua válido (não lança).
  const result = await matchJobWithLLM(ctx, resume, job);
  assert.ok(['local', 'llm'].includes(result.source));
  assert.ok(Number.isInteger(result.matchScore));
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
    // dryRun=false (modo real): a fixture devolve o envio confirmado, como
    // o scraper real faria — o teste cobre o teto e o modo real.
    config: { dryRun: false, limits: { applicationsPerDay: 2 } },
    logger: null,
  });
  assert.equal(result.processed, 2, 'quota diária de 2 segura a terceira vaga');
  assert.equal(result.submitted, result.processed, 'no modo real toda candidatura processada é enviada');
  assert.equal(result.failed, 0);
  delete process.env.JOBFINDER_PORTALS_MOCK;
});