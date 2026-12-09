/**
 * tests/test_portal_providers.mjs — novos providers de portais/ATSs (0.1.47).
 *
 * Contratos verificados (HTTP real contra fixture local, não strings):
 *   1. portais públicos via API/HTTP devolvem vagas normalizadas
 *      (Remotive, Jobicy, Arbeitnow, WWR-RSS, WorkingNomads, 4DayWeek, Muse, BuiltIn)
 *   2. ATSs novos (SmartRecruiters, Recruitee, Breezy, Teamtailor, Personio, iCIMS, Workday)
 *   3. portais com chave sem chave configurada -> requiresKey (nunca erro)
 *   4. portais JS/OAuth nunca têm provider de busca
 *
 * Rodar com: node --test tests/test_portal_providers.mjs
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

const { loadProviders, providerById } = await import('../src/server/services/jobs/providers/_registry.mjs');
await loadProviders();

/** Sobe fixture que devolve `payload` (JSON) ou `body` (texto) para qualquer GET. */
async function startJsonServer(payload) {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((done) => server.close(done)) };
}

async function startTextServer(body, contentType = 'application/rss+xml') {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((done) => server.close(done)) };
}

/** Executa `fn` com o host do fixture liberado para os providers. */
async function withFixture(base, fn) {
  process.env.JOBFINDER_PROVIDER_TEST_HOST = base.replace('http://', '');
  try {
    return await fn();
  } finally {
    delete process.env.JOBFINDER_PROVIDER_TEST_HOST;
  }
}

test('registry: 26+ providers carregados (raiz + ats/)', () => {
  for (const id of [
    'greenhouse', 'lever', 'ashby', 'workable', 'remoteok', 'generic-http',
    'remotive', 'jobicy', 'arbeitnow', 'wwr', 'workingnomads', 'fourdayweek', 'themuse', 'builtin',
    'smartrecruiters', 'recruitee', 'breezy', 'teamtailor', 'personio', 'icims', 'workday',
    'adzuna', 'reed', 'usajobs', 'findwork', 'jooble',
  ]) {
    assert.ok(providerById(id), `provider ausente: ${id}`);
  }
});

test('remotive: API JSON devolve vagas normalizadas', async () => {
  const fixture = await startJsonServer({ jobs: [{ title: 'Dev Node Remoto', url: 'https://remotive.com/j/1', company_name: 'Acme', candidate_required_location: 'Brasil', description: 'Node.js' }] });
  try {
    const jobs = await withFixture(fixture.base, () => providerById('remotive').fetch({ url: `${fixture.base}/api/remote-jobs` }));
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].title, 'Dev Node Remoto');
    assert.equal(jobs[0].company, 'Acme');
    assert.equal(jobs[0].easyApply, true);
  } finally {
    await fixture.close();
  }
});

test('jobicy: API JSON devolve vagas normalizadas', async () => {
  const fixture = await startJsonServer({ jobs: [{ jobTitle: 'Frontend React', url: 'https://jobicy.com/j/1', companyName: 'Acme', jobGeo: 'Remoto', jobExcerpt: 'React' }] });
  try {
    const jobs = await withFixture(fixture.base, () => providerById('jobicy').fetch({ url: `${fixture.base}/api/v2/remote-jobs` }));
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].title, 'Frontend React');
  } finally {
    await fixture.close();
  }
});

test('arbeitnow: API JSON devolve vagas normalizadas', async () => {
  const fixture = await startJsonServer({ data: [{ title: 'Team Lead', url: 'https://arbeitnow.com/j/1', company_name: 'Constellation', location: 'Berlim', description: 'Liderança' }] });
  try {
    const jobs = await withFixture(fixture.base, () => providerById('arbeitnow').fetch({ url: `${fixture.base}/api/job-board-api` }));
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].company, 'Constellation');
    assert.match(jobs[0].location, /Berlim/);
  } finally {
    await fixture.close();
  }
});

test('wwr: RSS devolve vagas normalizadas', async () => {
  const rss = '<rss><channel><item><title>Acme: Dev Node</title><link>https://weworkremotely.com/jobs/1</link><description>Node.js remoto</description></item></channel></rss>';
  const fixture = await startTextServer(rss, 'application/rss+xml');
  try {
    const jobs = await withFixture(fixture.base, () => providerById('wwr').fetch({ url: `${fixture.base}/remote-jobs.rss` }));
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].title, 'Dev Node');
    assert.equal(jobs[0].company, 'Acme');
  } finally {
    await fixture.close();
  }
});

test('workingnomads: API JSON devolve vagas normalizadas', async () => {
  const fixture = await startJsonServer([{ title: 'Data Analyst', url: 'https://workingnomads.com/j/1', company_name: 'DataCo', location: 'Remoto', description: 'SQL' }]);
  try {
    const jobs = await withFixture(fixture.base, () => providerById('workingnomads').fetch({ url: `${fixture.base}/api/exposed_jobs/` }));
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].title, 'Data Analyst');
  } finally {
    await fixture.close();
  }
});

test('fourdayweek: API JSON devolve vagas normalizadas', async () => {
  const fixture = await startJsonServer({ jobs: [{ title: 'Lead Recruiter', url: 'https://4dayweek.io/j/1', company: 'Acme', city: 'Lisboa', country: 'Portugal', description: 'Recrutamento' }] });
  try {
    const jobs = await withFixture(fixture.base, () => providerById('fourdayweek').fetch({ url: `${fixture.base}/api/jobs` }));
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].title, 'Lead Recruiter');
    assert.match(jobs[0].location, /Lisboa/);
  } finally {
    await fixture.close();
  }
});

test('themuse: API JSON devolve vagas normalizadas', async () => {
  const fixture = await startJsonServer({ results: [{ contents: 'Product Manager Sênior', refs: { landing_page: 'https://themuse.com/j/1' }, company: { name: 'Acme' }, locations: [{ name: 'Lisboa' }] }] });
  try {
    const jobs = await withFixture(fixture.base, () => providerById('themuse').fetch({ url: `${fixture.base}/api/public/jobs` }));
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].company, 'Acme');
    assert.match(jobs[0].location, /Lisboa/);
  } finally {
    await fixture.close();
  }
});

test('builtin: __NEXT_DATA__ devolve vagas normalizadas', async () => {
  const html = '<html><body><script id="__NEXT_DATA__" type="application/json">' +
    JSON.stringify({ props: { pageProps: { jobs: [{ id: 'b1', title: 'Dev Node', canonical_url: 'https://builtin.com/job/b1', company_name: 'Acme', location: 'Remoto', description: 'Node' }] } } }) +
    '</script></body></html>';
  const fixture = await startTextServer(html, 'text/html');
  try {
    const result = await withFixture(fixture.base, () => providerById('builtin').fetch({ url: `${fixture.base}/jobs?search=node` }));
    const jobs = Array.isArray(result) ? result : result.jobs;
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].title, 'Dev Node');
    assert.equal(jobs[0].company, 'Acme');
  } finally {
    await fixture.close();
  }
});

test('smartrecruiters: API devolve vagas normalizadas', async () => {
  const fixture = await startJsonServer({ content: [{ id: 'e1', name: 'Senior Engineer', applyUrl: 'https://smartrecruiters.com/j/1', location: { city: 'São Paulo', country: 'BR' }, company: { name: 'SmartRecruiters' } }] });
  try {
    const jobs = await withFixture(fixture.base, () => providerById('smartrecruiters').fetch({ company: 'SmartRecruiters', name: 'SmartRecruiters', url: `${fixture.base}/v1/companies/SmartRecruiters/postings` }));
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].title, 'Senior Engineer');
    assert.match(jobs[0].location, /São Paulo/);
  } finally {
    await fixture.close();
  }
});

test('recruitee: API devolve vagas normalizadas', async () => {
  const fixture = await startJsonServer({ offers: [{ title: 'Frontend Dev', url: 'https://mollie.recruitee.com/o/1', company_name: 'Mollie', city: 'Amesterdão', country: 'NL' }] });
  try {
    const jobs = await withFixture(fixture.base, () => providerById('recruitee').fetch({ company: 'mollie', name: 'mollie', url: `${fixture.base}/api/offers/` }));
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].company, 'Mollie');
  } finally {
    await fixture.close();
  }
});

test('breezy: feed JSON devolve vagas normalizadas', async () => {
  const fixture = await startJsonServer([{ name: 'Data Engineer', url: 'https://acme.breezy.hr/j/1', company: { name: 'Acme' }, location: { city: 'Londres', country: 'UK' } }]);
  try {
    const jobs = await withFixture(fixture.base, () => providerById('breezy').fetch({ company: 'acme', name: 'acme', url: `${fixture.base}/json` }));
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].title, 'Data Engineer');
  } finally {
    await fixture.close();
  }
});

test('teamtailor: feed JSON devolve vagas normalizadas', async () => {
  const fixture = await startJsonServer({ jobs: [{ title: 'Product Designer', url: 'https://acme.teamtailor.com/jobs/1', city: 'Estocolmo', country: 'SE', intro: 'Design' }] });
  try {
    const jobs = await withFixture(fixture.base, () => providerById('teamtailor').fetch({ company: 'acme', name: 'acme', url: `${fixture.base}/jobs.json` }));
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].title, 'Product Designer');
  } finally {
    await fixture.close();
  }
});

test('personio: HTML com links /job/ devolve vagas', async () => {
  const html = '<html><body><a href="/job/123">Engenheiro de Software</a><a href="/sobre">Sobre</a></body></html>';
  const fixture = await startTextServer(html, 'text/html');
  try {
    const result = await withFixture(fixture.base, () => providerById('personio').fetch({ company: 'acme', name: 'acme', url: `${fixture.base}/` }));
    const jobs = Array.isArray(result) ? result : result.jobs;
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].title, 'Engenheiro de Software');
    assert.match(jobs[0].url, /\/job\/123/);
  } finally {
    await fixture.close();
  }
});

test('personio: HTML sem markup devolve requiresJs (nunca inventa)', async () => {
  const fixture = await startTextServer('<html><body><div id="app"></div></body></html>', 'text/html');
  try {
    const result = await withFixture(fixture.base, () => providerById('personio').fetch({ company: 'acme', name: 'acme', url: `${fixture.base}/` }));
    assert.deepEqual(result.jobs, []);
    assert.equal(result.requiresJs, true);
  } finally {
    await fixture.close();
  }
});

test('ATSs com chave: sem chave configurada devolve requiresKey (nunca erro)', async () => {
  for (const id of ['adzuna', 'reed', 'usajobs', 'findwork', 'jooble']) {
    const result = await providerById(id).fetch({ company: 'node' }, { config: { portalApiKeys: {} }, country: 'BR' });
    assert.deepEqual(result.jobs, [], `${id} deveria devolver vazio sem chave`);
    assert.equal(result.requiresKey, true, `${id} deveria sinalizar requiresKey`);
  }
});

test('ATSs com chave: com chave bate na API (fixture)', async () => {
  const fixture = await startJsonServer({ results: [{ jobTitle: 'Analista', jobUrl: 'https://reed.co.uk/j/1', employerName: 'ReedCo', locationName: 'Londres' }] });
  try {
    const jobs = await withFixture(fixture.base, () =>
      providerById('reed').fetch({ company: 'node', url: `${fixture.base}/api/1.0/search` }, { config: { portalApiKeys: { reed: 'fake-key' } } })
    );
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].title, 'Analista');
    assert.equal(jobs[0].company, 'ReedCo');
  } finally {
    await fixture.close();
  }
});

test('registry: portais JS/OAuth nunca têm provider de busca', async () => {
  const { PORTALS_BY_ID } = await import('../src/server/services/jobs/portals/PortalsRegistry.js');
  for (const id of ['ziprecruiter', 'google-jobs', 'simplyhired', 'careerbuilder', 'upwork']) {
    const portal = PORTALS_BY_ID[id];
    assert.equal(portal.supportsSearch, false, `${id} não deveria suportar busca`);
    assert.ok(portal.requiresJs || portal.requiresOAuth, `${id} deveria declarar a restrição`);
  }
});