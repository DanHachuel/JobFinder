/**
 * tests/test_linkedin_guest.js — busca pública de vagas (0.1.39).
 *
 * Contratos verificados (comportamento, não strings):
 *   1. busca SEM canal conectado devolve vagas guest (não lança
 *      channel_required) — a busca de vagas é ação pública
 *   2. o match das vagas guest segue pela API de IA (0.1.38): sem chave,
 *      erro claro; sem currículo, score 0 sem chamar a API
 *   3. a CANDIDATURA continua exigindo login (503 channel_required) —
 *      busca pública não abriu a porta da automação
 *   4. nenhuma vaga guest carrega campo de ensaio
 *
 * Rodar com: node --test tests/test_linkedin_guest.js
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.JOBFINDER_LINKEDIN_GUEST_MOCK = '1';

const { searchJobs, scoreJob } = await import('../src/server/services/jobs/jobSearch.mjs');
const { requireLiveLinkedInClient } = await import('../src/server/services/linkedin/index.mjs');
const { matchJobWithLLM } = await import('../src/server/services/jobs/portals/portalMatch.mjs');
const { buildGuestSearchUrl } = await import('../src/server/services/linkedin/guestSearch.mjs');

/** Contexto sem canal conectado (channels.json vazio). */
function disconnectedCtx() {
  return {
    store: {
      read: (name) => (name === 'channels.json' ? [] : null),
      list: (name) => (name === 'channels.json' ? [] : []),
    },
    logger: null,
    config: { llm: { provider: 'openai', apiKey: '' } },
    rateLimiter: null,
  };
}

test('busca guest: sem canal conectado devolve vagas (não exige login)', async () => {
  process.env.JOBFINDER_LINKEDIN_GUEST_MOCK = '1';
  const ctx = disconnectedCtx();
  const result = await searchJobs(ctx, { title: 'desenvolvedor node', location: 'São Paulo' });
  assert.equal(result.mode, 'guest');
  assert.ok(result.jobs.length >= 2, `esperava vagas da fixture, veio ${result.jobs.length}`);
  for (const job of result.jobs) {
    assert.ok(job.title && job.company && job.url, 'vaga guest sem identificação');
    // Sem currículo salvo: score 0 com aviso, sem inventar match.
    assert.equal(job.matchScore, 0);
    assert.equal(job.source, 'none');
  }
});

test('busca guest: sem currículo não chama a API de IA (score 0 honesto)', async () => {
  const ctx = disconnectedCtx();
  const scored = await scoreJob(ctx, { title: 'Dev Node', url: 'https://x/1' }, null);
  assert.equal(scored.matchScore, 0);
  assert.equal(scored.source, 'none');
  assert.match(scored.matchSummary, /currículo/i);
});

test('busca guest: com currículo e sem chave o match falha com erro claro', async () => {
  const ctx = disconnectedCtx();
  await assert.rejects(
    () => scoreJob(ctx, { title: 'Dev Node', description: 'Node' }, { text: 'Dev Node com React' }),
    (err) => {
      assert.equal(err.status, 503);
      assert.equal(err.code, 'llm_key_required');
      assert.match(err.message, /API Key da OpenAI/);
      return true;
    }
  );
});

test('match guest: fixture nunca carrega campo de ensaio', async () => {
  const ctx = disconnectedCtx();
  const result = await searchJobs(ctx, { title: 'node' });
  for (const job of result.jobs) {
    assert.ok(!('simulated' in job), 'vaga guest com campo de ensaio');
  }
});

test('candidatura: continua exigindo conta conectada (busca pública não abriu a porta)', () => {
  assert.throws(
    () => requireLiveLinkedInClient(disconnectedCtx()),
    (err) => {
      assert.equal(err.status, 503);
      assert.equal(err.code, 'channel_required');
      assert.match(err.message, /Conecte sua conta no LinkedIn/);
      return true;
    }
  );
});

test('matchJobWithLLM: fixture do guest passa pelo mesmo contrato de match', async () => {
  // Sem currículo -> score 0 (mesma função usada pelos portais).
  const guest = await matchJobWithLLM(disconnectedCtx(), null, { title: 'Dev Node' });
  assert.equal(guest.score ?? guest.matchScore, 0);
});

test('URL guest: país do dropdown vai no parâmetro location', () => {
  const url = new URL(buildGuestSearchUrl({ title: 'engenheiro', country: 'Alemanha' }));
  assert.equal(url.pathname, '/jobs/search');
  assert.equal(url.searchParams.get('keywords'), 'engenheiro');
  assert.equal(url.searchParams.get('location'), 'Alemanha');
});

test('URL guest: país com acentos é preservado (Brasil, Reino Unido)', () => {
  const url = new URL(buildGuestSearchUrl({ title: 'dev', country: 'São Tomé e Príncipe' }));
  assert.equal(url.searchParams.get('location'), 'São Tomé e Príncipe');
  assert.match(url.toString(), /location=S%C3%A3o/);
});

test('URL guest: location em texto segue aceito (retrocompatibilidade)', () => {
  const url = new URL(buildGuestSearchUrl({ title: 'dev', location: 'São Paulo, Remoto' }));
  assert.equal(url.searchParams.get('location'), 'São Paulo, Remoto');
});

test('URL guest: sem país/localização não polui a query', () => {
  const url = new URL(buildGuestSearchUrl({ title: 'dev' }));
  assert.equal(url.searchParams.get('location'), null);
  assert.equal(url.searchParams.get('keywords'), 'dev');
});

test('busca guest: country selecionado não quebra a busca (sem login)', async () => {
  process.env.JOBFINDER_LINKEDIN_GUEST_MOCK = '1';
  const result = await searchJobs(disconnectedCtx(), { title: 'node', country: 'Portugal' });
  assert.equal(result.mode, 'guest');
  assert.ok(result.jobs.length >= 2);
});