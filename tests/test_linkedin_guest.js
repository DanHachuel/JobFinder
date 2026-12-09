/**
 * tests/test_linkedin_guest.js — busca pública de vagas (0.1.44).
 *
 * Contratos verificados (comportamento real de HTTP, não strings):
 *   1. busca SEM canal conectado devolve vagas guest via API HTTP do LinkedIn
 *      (jobs-guest) — NÃO usa Playwright (regra de ouro)
 *   2. o parser extrai {id, title, company, location, url} de cada card <li>
 *   3. paginação: 25 vagas por página, parada na página vazia, delay entre
 *      requisições, 429 interrompe sem insistir
 *   4. 403/anti-bot devolve erro claro (guest_blocked)
 *   5. a CANDIDATURA continua exigindo login (503 channel_required)
 *   6. o match segue pela API de IA (0.1.38): sem chave, erro claro
 *
 * O servidor fixture local (JOBFINDER_GUEST_API_URL) devolve o mesmo HTML
 * que a API Guest devolve — mesmo padrão dos testes de providers.
 *
 * Rodar com: node --test tests/test_linkedin_guest.js
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

const { searchJobs, scoreJob } = await import('../src/server/services/jobs/jobSearch.mjs');
const { requireLiveLinkedInClient } = await import('../src/server/services/linkedin/index.mjs');
const { matchJobWithLLM } = await import('../src/server/services/jobs/portals/portalMatch.mjs');
const { fetchGuestJobs, searchGuestJobsPaginated, buildGuestSearchUrl, parseGuestJobsHtml } = await import('../src/server/services/linkedin/guestSearch.mjs');

/** Card <li> no formato da API Guest do LinkedIn. */
function cardHtml(id, title, company, location) {
  return `<li class="base-card" data-entity-urn="urn:li:jobPosting:${id}">` +
    `<a class="base-card__full-link" href="https://www.linkedin.com/jobs/view/${id}">` +
    `<h3 class="base-search-card__title">${title}</h3></a>` +
    `<h4 class="base-search-card__subtitle">${company}</h4>` +
    `<span class="job-search-card__location">${location}</span>` +
    `<time datetime="2026-12-01T00:00:00Z"></time></li>`;
}

const THREE_CARDS = `<ul>${cardHtml('111', 'Dev Node.js Sênior', 'Tech Brasil', 'São Paulo, SP')}${cardHtml('222', 'Front-end React', 'Produto Digital', 'Remoto')}${cardHtml('333', 'Engenheiro de Dados', 'Data Corp', 'Lisboa, Portugal')}</ul>`;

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

/** Sobe servidor fixture: devolve `body` (ou handler customizado). */
async function startServer(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((done) => server.close(done)) };
}

test('URL da API Guest: pathname, keywords, país (location) e start', () => {
  const url = new URL(buildGuestSearchUrl({ title: 'engenheiro', country: 'Brasil' }, 25));
  assert.equal(url.pathname, '/jobs-guest/jobs/api/seeMoreJobPostings/search');
  assert.equal(url.searchParams.get('keywords'), 'engenheiro');
  assert.equal(url.searchParams.get('location'), 'Brasil');
  assert.equal(url.searchParams.get('start'), '25');
});

test('parser: card <li> devolve id, título, empresa, localização e URL', () => {
  const jobs = parseGuestJobsHtml(THREE_CARDS);
  assert.equal(jobs.length, 3);
  assert.deepEqual(
    jobs.map((j) => [j.id, j.title, j.company, j.location]),
    [
      ['111', 'Dev Node.js Sênior', 'Tech Brasil', 'São Paulo, SP'],
      ['222', 'Front-end React', 'Produto Digital', 'Remoto'],
      ['333', 'Engenheiro de Dados', 'Data Corp', 'Lisboa, Portugal'],
    ]
  );
  assert.equal(jobs[0].url, 'https://www.linkedin.com/jobs/view/111');
  assert.equal(jobs[0].listedAt, '2026-12-01T00:00:00Z');
});

test('parser: HTML sem cards devolve lista vazia (nunca inventa vagas)', () => {
  assert.deepEqual(parseGuestJobsHtml('<html><body>rate limited</body></html>'), []);
});

test('fetchGuestJobs: GET na API devolve vagas parseadas', async () => {
  const fixture = await startServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(THREE_CARDS);
  });
  process.env.JOBFINDER_GUEST_API_URL = fixture.base;
  try {
    const { jobs, rateLimited } = await fetchGuestJobs({ title: 'node', country: 'Brasil' }, 0);
    assert.equal(jobs.length, 3);
    assert.equal(rateLimited, false);
    assert.equal(jobs[0].id, '111');
  } finally {
    delete process.env.JOBFINDER_GUEST_API_URL;
    await fixture.close();
  }
});

test('fetchGuestJobs: 429 devolve rateLimited e não insiste', async () => {
  let requests = 0;
  const fixture = await startServer((_req, res) => {
    requests += 1;
    res.writeHead(429, { 'Content-Type': 'text/html' });
    res.end('too many requests');
  });
  process.env.JOBFINDER_GUEST_API_URL = fixture.base;
  try {
    const { jobs, rateLimited } = await fetchGuestJobs({ title: 'node', country: 'Brasil' }, 0);
    assert.equal(rateLimited, true);
    assert.deepEqual(jobs, []);
    // A paginação para no 429: uma única requisição.
    const all = await searchGuestJobsPaginated({ title: 'node', country: 'Brasil' });
    assert.deepEqual(all, []);
    assert.equal(requests, 2, 'não deve insistir após o 429');
  } finally {
    delete process.env.JOBFINDER_GUEST_API_URL;
    await fixture.close();
  }
});

test('fetchGuestJobs: 403/anti-bot devolve erro claro guest_blocked', async () => {
  const fixture = await startServer((_req, res) => {
    res.writeHead(403, { 'Content-Type': 'text/html' });
    res.end('blocked');
  });
  process.env.JOBFINDER_GUEST_API_URL = fixture.base;
  try {
    await assert.rejects(
      () => fetchGuestJobs({ title: 'node', country: 'Brasil' }, 0),
      (err) => {
        assert.equal(err.status, 503);
        assert.equal(err.code, 'guest_blocked');
        return true;
      }
    );
  } finally {
    delete process.env.JOBFINDER_GUEST_API_URL;
    await fixture.close();
  }
});

test('paginação: 25 por página, para na página vazia e espera o delay', async () => {
  const seen = [];
  const pageOf = (n, start) => `<ul>${Array.from({ length: n }, (_, i) => cardHtml(`${start + i}`, `Vaga ${start + i}`, 'Empresa', 'Remoto')).join('')}</ul>`;
  const fixture = await startServer((req, res) => {
    const start = Number(new URL(req.url, 'http://x').searchParams.get('start') ?? '0');
    seen.push(start);
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(start === 0 ? pageOf(25, 0) : start === 25 ? pageOf(4, 25) : '');
  });
  process.env.JOBFINDER_GUEST_API_URL = fixture.base;
  const started = Date.now();
  try {
    const jobs = await searchGuestJobsPaginated({ title: 'node', country: 'Brasil' });
    assert.equal(jobs.length, 29, '25 + 4 vagas nas duas páginas');
    assert.deepEqual(seen, [0, 25], 'para na página incompleta (4 < 25)');
    assert.ok(Date.now() - started >= 1500, 'delay de 1,5s entre as requisições');
  } finally {
    delete process.env.JOBFINDER_GUEST_API_URL;
    await fixture.close();
  }
});

test('busca guest: sem canal conectado devolve vagas via fixture (sem login)', async () => {
  const fixture = await startServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(THREE_CARDS);
  });
  process.env.JOBFINDER_GUEST_API_URL = fixture.base;
  try {
    const result = await searchJobs(disconnectedCtx(), { title: 'node', country: 'Brasil' });
    assert.equal(result.mode, 'guest');
    assert.equal(result.jobs.length, 3);
    for (const job of result.jobs) {
      assert.ok(job.title && job.company && job.url, 'vaga guest sem identificação');
      // Sem currículo salvo: score 0 com aviso, sem inventar match.
      assert.equal(job.matchScore, 0);
      assert.equal(job.source, 'none');
    }
  } finally {
    delete process.env.JOBFINDER_GUEST_API_URL;
    await fixture.close();
  }
});

test('busca guest: fixture determinística (mock) continua disponível para smoke', async () => {
  process.env.JOBFINDER_LINKEDIN_GUEST_MOCK = '1';
  try {
    const result = await searchJobs(disconnectedCtx(), { title: 'node', country: 'Portugal' });
    assert.equal(result.mode, 'guest');
    assert.ok(result.jobs.length >= 2);
  } finally {
    delete process.env.JOBFINDER_LINKEDIN_GUEST_MOCK;
  }
});

test('busca guest: com currículo e sem chave o match falha com erro claro', async () => {
  await assert.rejects(
    () => scoreJob(disconnectedCtx(), { title: 'Dev Node', description: 'Node' }, { text: 'Dev Node com React' }),
    (err) => {
      assert.equal(err.status, 503);
      assert.equal(err.code, 'llm_key_required');
      assert.match(err.message, /API key/i);
      return true;
    }
  );
});

test('candidatura: continua exigindo conta conectada (busca pública não abriu a porta)', () => {
  assert.throws(
    () => requireLiveLinkedInClient(disconnectedCtx()),
    (err) => {
      assert.equal(err.status, 503);
      assert.equal(err.code, 'channel_required');
      return true;
    }
  );
});