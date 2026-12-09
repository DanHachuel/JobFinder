/**
 * tests/test_providers.js — providers HTTP/API de portais e ATSs (0.1.41).
 *
 * Contratos verificados (comportamento real de HTTP, não strings):
 *   1. cada provider (Greenhouse, Lever, Ashby, Workable, RemoteOK) bate na
 *      API e normaliza {title, url, company, location, description}
 *   2. parse defensivo: envelope inesperado = erro claro (nunca "0 vagas")
 *   3. detect por slug/URL do board
 *   4. provider sem endpoint público de candidatura -> needs_intervention
 *   5. generic-http: HTML servidor-side devolve vagas; sem markup -> requires_js
 *
 * O servidor fixture local (JOBFINDER_PROVIDER_TEST_HOST) prova o contrato
 * de HTTP exatamente como a API real responde.
 *
 * Rodar com: node --test tests/test_providers.js
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

const { loadProviders, providerById, resolveProviderEntry } = await import('../src/server/services/jobs/providers/_registry.mjs');
await loadProviders();

/** Sobe um servidor fixture que devolve `payload` (JSON) para qualquer GET. */
async function startJsonServer(payload) {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((done) => server.close(done)) };
}

/** Sobe um servidor fixture que devolve `body` (texto) com content-type. */
async function startTextServer(body, contentType = 'text/html') {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((done) => server.close(done)) };
}

/** Libera o host do fixture para os providers durante `fn`. */
async function withFixture(base, fn) {
  process.env.JOBFINDER_PROVIDER_TEST_HOST = base.replace('http://', '');
  try {
    return await fn();
  } finally {
    delete process.env.JOBFINDER_PROVIDER_TEST_HOST;
  }
}

test('registry: 6 providers carregados (4 ATSs + RemoteOK + genérico)', () => {
  for (const id of ['greenhouse', 'lever', 'ashby', 'workable', 'remoteok', 'generic-http']) {
    assert.ok(providerById(id), `provider ausente: ${id}`);
  }
});

test('greenhouse: API devolve vagas normalizadas', async () => {
  const fixture = await startJsonServer({
    jobs: [
      { id: 42, title: 'Senior Node Engineer', absolute_url: 'https://boards.greenhouse.io/stripe/jobs/42', location: { name: 'Remote, US' }, content: '<p>Node.js, TypeScript</p>', first_published: '2026-11-01T00:00:00Z' },
    ],
  });
  try {
    const jobs = await withFixture(fixture.base, () =>
      providerById('greenhouse').fetch({ company: 'stripe', name: 'stripe', url: `${fixture.base}/v1/boards/stripe/jobs` })
    );
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].title, 'Senior Node Engineer');
    assert.equal(jobs[0].company, 'stripe');
    assert.match(jobs[0].location, /Remote/);
    assert.match(jobs[0].description, /Node\.js/);
    assert.equal(jobs[0].easyApply, true);
  } finally {
    await fixture.close();
  }
});

test('greenhouse: envelope inesperado devolve erro claro (nunca 0 vagas)', async () => {
  const fixture = await startJsonServer({ nada: true });
  try {
    await withFixture(fixture.base, async () => {
      await assert.rejects(
        () => providerById('greenhouse').fetch({ company: 'stripe', name: 'stripe', url: `${fixture.base}/v1/boards/stripe/jobs` }),
        (err) => {
          assert.equal(err.status, 502);
          assert.equal(err.code, 'provider_invalid_response');
          return true;
        }
      );
    });
  } finally {
    await fixture.close();
  }
});

test('lever: postings devolve vagas normalizadas', async () => {
  const fixture = await startJsonServer([
    { id: 'lev-1', text: 'Frontend Engineer', hostedUrl: 'https://jobs.lever.co/acme/lev-1', categories: { location: 'São Paulo' }, descriptionPlain: 'React e TypeScript.', createdAt: 1760000000000 },
  ]);
  try {
    const jobs = await withFixture(fixture.base, () =>
      providerById('lever').fetch({ company: 'acme', name: 'acme', url: `${fixture.base}/v0/postings/acme` })
    );
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].title, 'Frontend Engineer');
    assert.equal(jobs[0].location, 'São Paulo');
    assert.match(jobs[0].description, /React/);
  } finally {
    await fixture.close();
  }
});

test('ashby: posting-api devolve vagas normalizadas', async () => {
  const fixture = await startJsonServer({
    jobs: [
      { id: 'ash-1', title: 'Product Manager', jobUrl: 'https://jobs.ashbyhq.com/openai/ash-1', location: 'San Francisco', descriptionPlain: 'Produto e growth.', publishedAt: '2026-11-02T10:00:00Z' },
    ],
  });
  try {
    const jobs = await withFixture(fixture.base, () =>
      providerById('ashby').fetch({ company: 'openai', name: 'openai', url: `${fixture.base}/posting-api/job-board/openai` })
    );
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].title, 'Product Manager');
    assert.equal(jobs[0].company, 'openai');
    assert.match(jobs[0].location, /San Francisco/);
  } finally {
    await fixture.close();
  }
});

test('workable: widget API devolve vagas normalizadas', async () => {
  const fixture = await startJsonServer({ name: 'Acme', jobs: [{ title: 'Data Engineer', shortlink: 'https://apply.workable.com/j/ABC123', city: 'Berlim', country: 'Alemanha', description: '<p>SQL e Spark</p>', published_on: '2026-11-03T12:00:00Z' }] });
  try {
    const jobs = await withFixture(fixture.base, () =>
      providerById('workable').fetch({ company: 'acme', name: 'acme', url: `${fixture.base}/api/v1/widget/accounts/acme` })
    );
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].title, 'Data Engineer');
    assert.equal(jobs[0].location, 'Berlim, Alemanha');
  } finally {
    await fixture.close();
  }
});

test('remoteok: API JSON devolve vagas normalizadas (ignora bloco legal)', async () => {
  const fixture = await startJsonServer([{ legal: 'attribution' }, { position: 'Remote React Dev', company: 'Acme', location: 'Remote', url: 'https://remoteok.com/remote-jobs/1', tags: ['react'], date: '2026-11-04' }]);
  try {
    const jobs = await withFixture(fixture.base, () =>
      providerById('remoteok').fetch({ company: '', name: 'remoteok', url: `${fixture.base}/api` })
    );
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].title, 'Remote React Dev');
    assert.equal(jobs[0].url, 'https://remoteok.com/remote-jobs/1');
    assert.match(jobs[0].description, /react/);
  } finally {
    await fixture.close();
  }
});

test('generic-http: HTML com JSON-LD devolve vagas', async () => {
  const fixture = await startTextServer('<html><body><script type="application/ld+json">{"@type":"JobPosting","title":"Dev Node","url":"https://portal.exemplo/job/1","hiringOrganization":{"name":"Exemplo"},"jobLocation":{"address":{"addressLocality":"Lisboa","addressCountry":"PT"}},"description":"Node.js"}</script></body></html>');
  try {
    const result = await withFixture(fixture.base, () =>
      providerById('generic-http').fetch({ name: 'exemplo', url: `${fixture.base}/jobs?q=node` })
    );
    assert.equal(result.jobs.length, 1);
    assert.equal(result.jobs[0].title, 'Dev Node');
    assert.match(result.jobs[0].location, /Lisboa/);
    assert.equal(result.requiresJs, undefined);
  } finally {
    await fixture.close();
  }
});

test('generic-http: sem markup SSR sinaliza requires_js (nunca finge vagas)', async () => {
  const fixture = await startTextServer('<html><body><div id="app">carregando...</div></body></html>');
  try {
    const result = await withFixture(fixture.base, () =>
      providerById('generic-http').fetch({ name: 'spa', url: `${fixture.base}/jobs?q=node` })
    );
    assert.deepEqual(result.jobs, []);
    assert.equal(result.requiresJs, true);
  } finally {
    await fixture.close();
  }
});

test('generic-http: host privado é bloqueado (SSRF)', async () => {
  await assert.rejects(
    () => providerById('generic-http').fetch({ name: 'x', url: 'http://169.254.169.254/latest/meta-data/' }),
    (err) => {
      assert.equal(err.status, 400);
      assert.equal(err.code, 'provider_bad_host');
      return true;
    }
  );
});

test('ATSs: candidatura sem endpoint público devolve needs_intervention (nunca finge envio)', () => {
  for (const id of ['greenhouse', 'lever', 'ashby', 'workable', 'remoteok', 'generic-http']) {
    const outcome = providerById(id).apply({ url: 'https://board/job/1' }, { url: 'https://board/job/1', title: 'Dev' });
    assert.equal(outcome.status, 'needs_intervention', `${id} deveria sinalizar intervenção`);
    assert.ok(outcome.url, `${id} deveria devolver o link de apply`);
  }
});

test('registry: entry do ATS é montado pela empresa/URL informada na busca', () => {
  const resolved = resolveProviderEntry({ providerId: 'greenhouse', portalId: 'greenhouse', query: 'https://boards.greenhouse.io/stripe' });
  assert.equal(resolved.entry.url, 'https://boards-api.greenhouse.io/v1/boards/stripe/jobs');
  const bySlug = resolveProviderEntry({ providerId: 'lever', portalId: 'lever', query: 'acme' });
  assert.equal(bySlug.entry.url, 'https://api.lever.co/v0/postings/acme?mode=json');
  const missing = resolveProviderEntry({ providerId: 'greenhouse', portalId: 'greenhouse', query: '' });
  assert.equal(missing, null, 'ATS sem empresa não pode resolver entry');
});

test('registry: portais implementados declaram o caminho (provider ou scraper)', async () => {
  const { PORTALS, PORTALS_BY_ID } = await import('../src/server/services/jobs/portals/PortalsRegistry.js');
  for (const portal of PORTALS) {
    if (portal.id === 'linkedin') continue; // Fluxo A: fora do registry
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
  // Os 7 ATSs do prompt estão implementados com provider próprio.
  for (const id of ['smartrecruiters', 'recruitee', 'personio', 'workday', 'icims', 'teamtailor', 'breezy']) {
    assert.equal(PORTALS_BY_ID[id].provider, id, `${id} deveria apontar para o provider`);
    assert.equal(PORTALS_BY_ID[id].status, 'implemented');
  }
  // Portais com chave declaram requiresKey.
  for (const id of ['adzuna', 'reed', 'usajobs', 'findwork', 'jooble']) {
    assert.equal(PORTALS_BY_ID[id].requiresKey, true, `${id} deveria exigir chave`);
    assert.equal(PORTALS_BY_ID[id].status, 'implemented');
  }
  // Portais JS/OAuth nunca têm busca.
  for (const id of ['ziprecruiter', 'google-jobs', 'simplyhired', 'careerbuilder', 'upwork']) {
    assert.equal(PORTALS_BY_ID[id].supportsSearch, false, `${id} não deveria suportar busca`);
    assert.ok(PORTALS_BY_ID[id].requiresJs || PORTALS_BY_ID[id].requiresOAuth, `${id} deveria declarar a restrição`);
  }
  // Indeed/Gupy seguem no scraper existente (Playwright é exclusivo do LinkedIn Easy Apply).
  assert.equal(PORTALS_BY_ID['indeed'].provider, undefined);
  assert.equal(PORTALS_BY_ID['gupy'].provider, undefined);
});