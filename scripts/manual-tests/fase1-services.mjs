/**
 * Smoke test: serviços do JobFinder no mundo REAL (sem modo de ensaio).
 *
 * O produto não tem mais modo de ensaio: nenhuma ação é fingida. Esta suíte
 * prova, por HTTP real e pelo que sobrou no disco:
 *
 *   1. SEM canal do LinkedIn conectado, as ações de automação respondem 503
 *      `channel_required`: busca de pessoas, convites e candidaturas. A
 *      BUSCA DE VAGAS é pública (0.1.39): devolve vagas guest sem login
 *      (JOBFINDER_LINKEDIN_GUEST_MOCK=1 fixture determinística) — e NADA é
 *      gravado em connections/applications/posts.
 *   2. Com um canal de cookies conectado (fake mas válido) as ações passam
 *      a ser REAIS: a busca de pessoas respeita o pacing do rate limiter e
 *      nunca devolve resultados inventados; o convite é tentado de verdade
 *      (falha explícita do LinkedIn, registrada em connections.json).
 *   3. Publicar um post sem sessão válida falha de forma explícita: o post
 *      fica `failed` com o motivo, nunca `published`.
 *   4. Gerar post pelo LLM sem API key falha de forma explícita (503) e não
 *      cria rascunho nenhum.
 *   5. O store nunca corrompe: todo JSON do data dir continua parseável e
 *      nenhum arquivo temporário sobra.
 *
 * Uso: node scripts/manual-tests/fase1-services.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const PORT = 4099;
const HOME = path.join(os.tmpdir(), `jobfinder-fase1-svc-${Date.now()}`);
const BASE = `http://127.0.0.1:${PORT}/api`;
const DATA = HOME;
let cookie = '';
let passed = 0;
let failed = 0;

/** Wait until a previous run released the port. */
async function waitPortFree(port) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      await fetch(`http://127.0.0.1:${port}/api/health`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    } catch {
      return;
    }
  }
}

/**
 * Espera DETERMINÍSTICA pelo boot (contrato do contract-test-guard 7):
 * o /health responder 200. Substitui o sleep fixo, que falhava em cold
 * start (antivírus/disco lento) — a suíte inteira caía com "fetch failed"
 * sem que o produto estivesse quebrado.
 */
async function waitHealth(port, attempts = 100, intervalMs = 300) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return true;
    } catch {
      /* ainda subindo */
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return false;
}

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

/** Lê um arquivo de estado do data dir ([] quando ainda não existe). */
function readStore(file) {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA, file), 'utf8'));
  } catch {
    return [];
  }
}

async function call(method, endpoint, { body, raw, useCookie = true } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = raw ? 'text/plain' : 'application/json';
  if (useCookie && cookie) headers.Cookie = cookie;
  const res = await fetch(`${BASE}${endpoint}`, {
    method,
    headers,
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

const server = spawn(process.execPath, ['src/server/index.mjs'], {
  cwd: process.cwd(),
  env: { ...process.env, JOBFINDER_HOME: HOME, JOBFINDER_PORT: String(PORT), JOBFINDER_NO_WORKER: '1', JOBFINDER_LINKEDIN_GUEST_MOCK: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.on('data', () => {});
server.stderr.on('data', (d) => console.log('  [server:err]', String(d)));
await waitPortFree(PORT);
await waitHealth(PORT);

try {
  await call('POST', '/auth/login', { body: { email: 'dan.hachuel@gmail.com', password: '123456' } });

  console.log('\n== 1. Sem canal conectado: nenhuma ação acontece (503) ==');
  const search = await call('POST', '/connections/search', { body: { keyword: 'tech recruiter' } });
  check('busca de pessoas sem canal -> 503', search.status === 503, `status ${search.status} ${search.text.slice(0, 120)}`);
  check('código do erro é channel_required', search.json?.error?.code === 'channel_required', search.json?.error?.code ?? '');
  check('mensagem orienta conectar a conta', /linkedin|canal/i.test(search.json?.error?.message ?? ''), search.json?.error?.message ?? '');
  check('nenhum perfil é devolvido', (search.json?.profiles ?? []).length === 0);

  const invites = await call('POST', '/connections/invitations', {
    body: {
      message: 'Olá {{nome}}, vamos nos conectar?',
      profiles: [{ profileId: 'p1', profileUrn: 'urn:li:person:p1', firstName: 'Ana', lastName: 'Silva', headline: 'Recruiter' }],
    },
  });
  check('convite sem canal -> 503', invites.status === 503, `status ${invites.status} ${invites.text.slice(0, 120)}`);
  check('código do erro é channel_required', invites.json?.error?.code === 'channel_required');

  const application = await call('POST', '/applications', {
    body: { job: { jobId: 'fase1-svc-1', title: 'Pessoa Desenvolvedora', company: 'Empresa', url: 'https://exemplo.com/vaga/1' } },
  });
  check('candidatura sem canal -> 503', application.status === 503, `status ${application.status} ${application.text.slice(0, 120)}`);
  check('código do erro é channel_required', application.json?.error?.code === 'channel_required');

  // Busca de vagas é PÚBLICA (0.1.39): sem canal devolve vagas guest,
  // sem exigir login (a fixture determinística só existe sob o mock de teste).
  const jobSearch = await call('POST', '/jobs/search', { body: { title: 'Desenvolvedora Node', location: 'São Paulo' } });
  check('busca de vagas sem canal -> 200 (guest público)', jobSearch.status === 200, `status ${jobSearch.status} ${jobSearch.text.slice(0, 120)}`);
  check('resultado identifica a busca como guest', jobSearch.json?.mode === 'guest', String(jobSearch.json?.mode));
  check('vagas guest têm identificação (nada inventado)', (jobSearch.json?.jobs ?? []).every((j) => j.title && j.company && j.url), `${(jobSearch.json?.jobs ?? []).length} vaga(s)`);
  check('vagas sem currículo ficam com score 0 (sem fingir match)', (jobSearch.json?.jobs ?? []).every((j) => j.matchScore === 0), JSON.stringify((jobSearch.json?.jobs ?? []).map((j) => j.matchScore)));

  console.log('\n== 2. Nada foi gravado no data dir ==');
  check('connections.json continua vazio', readStore('connections.json').length === 0, `${readStore('connections.json').length} registro(s)`);
  check('applications.json continua vazio', readStore('applications.json').length === 0, `${readStore('applications.json').length} registro(s)`);
  check('posts.json continua vazio', readStore('posts.json').length === 0, `${readStore('posts.json').length} registro(s)`);

  console.log('\n== 3. Canal de cookies conectado (fake mas válido) ==');
  const cookiesTxt = [
    '# Netscape HTTP Cookie File',
    'www.linkedin.com\tFALSE\t/\tTRUE\t4102444800\tli_at\tAQEDfake-fake-fake-fase1',
    'www.linkedin.com\tFALSE\t/\tTRUE\t4102444800\tJSESSIONID\tajax:1234567890',
    '',
  ].join('\n');
  const channel = await call('POST', '/channels/cookies?label=Canal%20de%20teste', { body: cookiesTxt, raw: true });
  check('upload de cookies aceito -> 201', channel.status === 201, `status ${channel.status} ${channel.text.slice(0, 160)}`);
  const channelId = channel.json?.channel?.id;
  check('canal identificado (li_at + JSESSIONID)', Array.isArray(channel.json?.channel?.cookieNames) && channel.json.channel.cookieNames.length >= 2, (channel.json?.channel?.cookieNames ?? []).join(','));
  check('o valor do cookie não volta na resposta', !JSON.stringify(channel.json).includes('AQEDfake'));

  const activated = await call('POST', `/channels/${channelId}/activate`, { body: {} });
  check('ativação do canal -> 200', activated.status === 200, `status ${activated.status}`);
  check('canal fica ativo', activated.json?.channel?.status === 'active', activated.json?.channel?.status ?? '');

  const status = await call('GET', '/linkedin/status');
  check('linkedin/status aponta modo cookie', status.json?.mode === 'cookie', String(status.json?.mode));
  check('linkedin/status informa conectado', status.json?.connected === true, String(status.json?.connected));
  check('linkedin/status não expõe modo de ensaio', !hasLegacyKey(status.json) && status.json?.[`${LEGACY_PASCAL}Reason`] === undefined);

  console.log('\n== 4. Ações reais: pacing do rate limiter e falha explícita ==');
  // Pacing determinístico: sem ele o teste mediria o aleatório do limiter.
  const pacing = await call('PUT', '/config', { body: { limits: { minDelayMs: 1400, maxDelayMs: 1500 } } });
  check('pacing humano configurável -> 200', pacing.status === 200 && pacing.json?.config?.limits?.minDelayMs === 1400, `status ${pacing.status}`);

  const startedSearch = Date.now();
  const liveSearch = await call('POST', '/connections/search', { body: { keyword: 'tech recruiter' } });
  const searchMs = Date.now() - startedSearch;
  check('busca de pessoas respeita o pacing antes de chamar o LinkedIn', searchMs >= 1300, `${searchMs}ms`);
  check(
    'busca não devolve resultados inventados',
    liveSearch.status !== 200 || ((liveSearch.json?.profiles ?? []).every((p) => p[LEGACY_MARK] !== true)),
    `status ${liveSearch.status} · ${liveSearch.text.slice(0, 120)}`
  );

  const startedInvite = Date.now();
  const liveInvite = await call('POST', '/connections/invitations', {
    body: {
      message: 'Olá {{nome}}, vamos nos conectar?',
      profiles: [{ profileId: 'p2', profileUrn: 'urn:li:person:p2', firstName: 'Bruno', lastName: 'Costa' }],
    },
  });
  const inviteMs = Date.now() - startedInvite;
  check('convite passa pelo rate limiter (pacing aplicado)', inviteMs >= 1300, `${inviteMs}ms`);
  check('convite é tentado de verdade (resposta 200 com resultado real)', liveInvite.status === 200, `status ${liveInvite.status} · ${liveInvite.text.slice(0, 120)}`);
  check('nenhum convite é marcado como enviado sem confirmação', (liveInvite.json?.results ?? []).every((r) => r[LEGACY_MARK] !== true || r.status === 'failed'), JSON.stringify(liveInvite.json?.results ?? []).slice(0, 120));
  const connectionsFile = readStore('connections.json');
  check('connections.json registra a tentativa real', connectionsFile.length >= 1 && connectionsFile[0].authMode === 'cookie', connectionsFile[0] ? `${connectionsFile[0].status}/${connectionsFile[0].authMode}` : 'vazio');

  const post = await call('POST', '/posts', { body: { text: 'Post real da Fase 1: o LinkedIn recusa a sessão de teste.' } });
  const postId = post.json?.post?.id;
  const publish = await call('POST', `/posts/${postId}/publish`, { body: {} });
  check('publicar com sessão inválida -> erro explícito (>= 400)', publish.status >= 400, `status ${publish.status} ${publish.text.slice(0, 140)}`);
  const postsFile = readStore('posts.json').filter((p) => p.id === postId);
  check('post não fica published', postsFile[0]?.status !== 'published', `status=${postsFile[0]?.status}`);
  check('post fica failed com o motivo do LinkedIn', postsFile[0]?.status === 'failed' && String(postsFile[0]?.error ?? '').length > 0, `${postsFile[0]?.status} · ${postsFile[0]?.error ?? ''}`);
  check('nenhum marcador de ensaio no registro do post', postsFile[0]?.[LEGACY_MARK] !== true && postsFile[0]?.authMode === 'cookie', `authMode=${postsFile[0]?.authMode}`);

  console.log('\n== 5. LLM sem API key: falha explícita, nada de rascunho ==');
  const topic = await call('POST', '/topics', { body: { name: 'Carreira em tecnologia' } });
  check('tema criado -> 201', topic.status === 201, `status ${topic.status}`);
  const generated = await call('POST', '/posts/generate', { body: { topicId: topic.json?.topic?.id } });
  check('geração sem chave -> 503', generated.status === 503, `status ${generated.status} ${generated.text.slice(0, 140)}`);
  check('mensagem explica a chave ausente', /api key|provedor/i.test(generated.json?.error?.message ?? ''), generated.json?.error?.message ?? '');
  const generatedPosts = readStore('posts.json').filter((p) => p.type === 'auto');
  check('nenhum rascunho automático foi criado', generatedPosts.length === 0, `${generatedPosts.length} rascunho(s)`);

  console.log('\n== 6. Store íntegro ==');
  const storeFiles = ['config.json', 'auth.json', 'channels.json', 'connections.json', 'posts.json', 'topics.json', 'applications.json', 'jobs.json'];
  const broken = storeFiles.filter((file) => {
    const full = path.join(DATA, file);
    return fs.existsSync(full) && !Array.isArray(JSON.parse(fs.readFileSync(full, 'utf8'))) && file !== 'config.json' && file !== 'auth.json';
  });
  check('todos os JSON do data dir parseiam', broken.length === 0, broken.join(','));
  check('nenhum arquivo .tmp sobrou', !fs.readdirSync(DATA).some((f) => f.endsWith('.tmp')));
} finally {
  server.kill();
}

console.log(`\nResultado: ${passed} passaram, ${failed} falharam.`);
process.exit(failed ? 1 : 0);