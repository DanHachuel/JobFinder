/**
 * JobFinder — Fluxo B (portais): orquestrador.
 *
 * Liga o catálogo (PortalsRegistry), os scrapers (BasePortalScraper e as
 * POCs Indeed/Gupy), o match com o LLM configurado (portalMatch) e a
 * persistência (applications.json, sempre via JsonStore).
 *
 * Regras honradas:
 *   - execução REAL: o scraper preenche, envia e verifica (nada é simulado)
 *   - quota diária configurável (padrão 20/dia) via applicationsQuota
 *   - falha de scraping/LLM nunca derruba a requisição
 */

import { getPortal, implementedPortals } from './PortalsRegistry.js';
import { IndeedPortal } from './IndeedPortal.js';
import { GupyPortal } from './GupyPortal.js';
import { matchJobWithLLM, answerOpenQuestion } from './portalMatch.mjs';
import { applicationsQuota } from '../easyApply.mjs';
import { HttpError } from '../../../middleware/errors.mjs';
import { countToday } from '../../../middleware/rateLimiter.mjs';
import { loadProviders, providerById, resolveProviderEntry } from '../providers/_registry.mjs';

/** Providers (HTTP/API) carregados uma vez por processo. */
let providersLoaded = false;
async function ensureProviders() {
  if (providersLoaded) return;
  await loadProviders();
  providersLoaded = true;
}

/** Cria o scraper de um portal (apenas os implementados). */
export function createScraper(portalId, country) {
  if (portalId === 'indeed') return new IndeedPortal(country);
  if (portalId === 'gupy') return new GupyPortal();
  return null;
}

/**
 * Busca vagas em um portal e marca cada uma com o LLM configurado.
 * Caminhos: provider HTTP/API (novos portais e ATSs — sem Playwright) ou
 * scraper Playwright (Indeed/Gupy).
 */
export async function searchPortal(ctx, { portalId, country = 'BR', query, location = '' }) {
  const portal = getPortal(portalId);
  if (!portal) {
    throw new HttpError(404, 'not_found', `Portal "${portalId}" não encontrado no catálogo.`);
  }
  if (portal.status !== 'implemented' || !portal.supportsSearch) {
    throw new HttpError(501, 'not_implemented', `Portal "${portal.name}" ainda não implementado.`);
  }
  await ensureProviders();

  // ---- Caminho provider (HTTP/API): ATSs e portais com provider ----------
  if (portal.provider && providerById(portal.provider)) {
    const resolved = resolveProviderEntry({ providerId: portal.provider, portalId, query, country, location, entryUrl: portal.entryUrl });
    if (!resolved) {
      throw new HttpError(
        400,
        'company_required',
        `Para buscar no ${portal.name}, informe a empresa ou a URL do board na busca (ex.: https://boards.greenhouse.io/stripe).`
      );
    }
    // Providers de portal público (não-ATS) buscam pelas palavras-chave:
    // o campo `query` (cargo) vira o termo de busca do provider.
    const entry = resolved.entry.company ? resolved.entry : { ...resolved.entry, company: query };
    const providerResult = await resolved.provider.fetch(entry, { country, config: ctx.config, location });
    const raw = Array.isArray(providerResult) ? providerResult : providerResult?.jobs ?? [];
    const resume = ctx.store.read('resume.json', null);
    // Match via API de IA em lotes de 5 (paralelo) — busca completa em segundos.
    const jobs = [];
    const slice = raw.slice(0, 12);
    for (let i = 0; i < slice.length; i += 5) {
      const batch = await Promise.all(
        slice.slice(i, i + 5).map(async (job) => ({
          ...job,
          portal: portalId,
          sourceName: portal.name,
          ...(await matchJobWithLLM(ctx, resume, job)),
        }))
      );
      jobs.push(...batch);
    }
    jobs.sort((a, b) => b.matchScore - a.matchScore);
    ctx.logger?.info('jobs:portals', 'busca via provider', { portal: portalId, provider: portal.provider, found: jobs.length });
    return {
      portal: portalId,
      jobs,
      mode: `provider:${portal.provider}`,
      searchUrl: resolved.entry.url,
      requiresJs: Array.isArray(providerResult) ? false : Boolean(providerResult?.requiresJs),
    };
  }

  // ---- Caminho scraper (Indeed/Gupy — Playwright) ------------------------
  const scraper = createScraper(portalId, country);
  const { jobs: raw, error, searchUrl } = await scraper.searchJobs({ ...ctx, ctx, query, location });
  const resume = ctx.store.read('resume.json', null);
  const jobs = [];
  for (const job of raw.slice(0, 12)) {
    const match = await matchJobWithLLM(ctx, resume, job);
    jobs.push({ ...job, ...match });
  }
  jobs.sort((a, b) => b.matchScore - a.matchScore);
  ctx.logger?.info('jobs:portals', 'busca em portal', { portal: portalId, found: jobs.length, source: jobs[0]?.source });
  return { portal: portalId, jobs, mode: portal.name, searchUrl, scrapingError: error ?? null };
}

/**
 * Busca em VÁRIOS portais ao mesmo tempo (os checkboxes da UI).
 * Portais não implementados/stubs são ignorados com nota em `skipped`.
 * @param {object} ctx
 * @param {object} filters { query|title, location, portals: ['indeed','gupy'], country? }
 */
export async function searchPortals(ctx, filters = {}) {
  const query = String(filters.query ?? filters.title ?? '').trim();
  const location = String(filters.location ?? '');
  if (!query) {
    const err = new Error('Informe o cargo desejado (query).');
    err.status = 400;
    err.code = 'bad_request';
    throw err;
  }
  const requested = Array.isArray(filters.portals) && filters.portals.length
    ? filters.portals
    : ['indeed', 'gupy'];
  const jobs = [];
  const sources = [];
  const skipped = [];
  const requiresJs = [];
  for (const id of requested) {
    const portal = getPortal(id);
    if (!portal || portal.status !== 'implemented' || !portal.supportsSearch) {
      skipped.push(id);
      continue;
    }
    try {
      const result = await searchPortal(ctx, { portalId: id, query, location, country: filters.country });
      // `source` é do match (llm/local): a origem do portal vai em `portal`.
      jobs.push(...result.jobs.map((job) => ({ ...job, portal: id, sourceName: portal.name })));
      sources.push({ id, name: portal.name, count: result.jobs.length, searchUrl: result.searchUrl ?? null, scrapingError: result.scrapingError ?? null });
      // Portal cujo HTML não traz vagas servidor-side (SPA/anti-bot): sinaliza.
      if (result.requiresJs) requiresJs.push(id);
    } catch (err) {
      // Falha do portal (scraper ou match) é reportada por fonte — a busca
      // segue nos demais. `code` permite à UI distinguir erro de config.
      sources.push({ id, name: portal.name, count: 0, error: err?.message ?? String(err), code: err?.code ?? null });
    }
  }
  jobs.sort((a, b) => b.matchScore - a.matchScore);
  return { jobs, sources, skipped, requiresJs };
}

/**
 * Candidatura REAL em um portal: o scraper preenche, envia e verifica.
 * @param {object} ctx
 * @param {object} input { job: {url,title,company,...}, portal|portalId, country? }
 */
export async function applyToPortal(ctx, input) {
  const { store, logger } = ctx;
  const job = input?.job ?? {};
  const portalId = input?.portal ?? input?.portalId ?? job.portal ?? null;
  const portal = getPortal(portalId);
  if (!portal) {
    throw new HttpError(400, 'bad_request', 'portalId é obrigatório e deve existir no catálogo.');
  }
  const quota = applicationsQuota(store, ctx.config);

  const base = {
    jobId: job.jobId ?? job.url,
    jobTitle: job.title ?? null,
    company: job.company ?? null,
    url: job.url,
    portal: portalId,
    matchScore: job.matchScore ?? null,
  };

  if (quota.used >= quota.limit) {
    const record = await store.create(
      'applications.json',
      { ...base, status: 'blocked', appliedAt: new Date().toISOString(), report: { notes: `Limite diário de ${quota.limit} candidaturas atingido.` } },
      'app'
    );
    return { application: record, quota };
  }

  // ---- Caminho provider (HTTP/API): candidatura sem Playwright -----------
  // Sem endpoint público de submissão, o provider devolve needs_intervention
  // com o link de apply — nada de fingir envio nem abrir navegador.
  await ensureProviders();
  if (portal.provider && providerById(portal.provider)) {
    const outcome = providerById(portal.provider).apply({ url: job.url ?? '', company: job.company ?? '' }, job) ?? {};
    const status = outcome.status ?? 'needs_intervention';
    const record = await store.create(
      'applications.json',
      { ...base, status, appliedAt: new Date().toISOString(), report: { notes: outcome.notes ?? `Candidatura no ${portal.name} requer o site da empresa.`, url: outcome.url ?? job.url } },
      'app'
    );
    logger?.info('jobs:portals', `candidatura via provider: ${status}`, { portal: portalId, provider: portal.provider, status });
    return { application: record, report: { notes: outcome.notes ?? '' } };
  }

  const scraper = createScraper(portalId, input?.country);
  if (!scraper) {
    const record = await store.create(
      'applications.json',
      { ...base, status: 'not_implemented', appliedAt: new Date().toISOString(), report: { notes: `Scraper do ${portal.name} é um stub (TODO).` } },
      'app'
    );
    return { application: record };
  }

  const resume = store.read('resume.json', null);
  const report = await scraper.autoApply({
    ...ctx,
    ctx,
    jobUrl: job.url,
    job,
    resume,
    answers: input?.answers ?? {},
    // Perguntas abertas recebem resposta do LLM configurado (sem provider fixo).
    answerFor: async (field) => answerOpenQuestion(ctx.config, { question: field, job, resume }),
    cookies: input?.cookies ?? [],
  });

  const status = report.status === 'submitted' ? 'submitted' : report.status;
  const record = await store.create(
    'applications.json',
    { ...base, status, appliedAt: new Date().toISOString(), report: { notes: report.notes, steps: report.steps, screenshot: report.screenshot } },
    'app'
  );
  logger?.info('jobs:portals', `candidatura ${status}`, { portal: portalId, jobId: base.jobId });
  return { application: record, report, quota };
}

/** Quota diária de candidaturas (todas as origens; aceita ctx ou config+store). */
export function portalQuota(ctxOrConfig, maybeStore) {
  const ctx = maybeStore ? { store: maybeStore, config: ctxOrConfig } : ctxOrConfig;
  const used = countToday(ctx.store, 'applications.json', 'appliedAt');
  const limit = ctx.config?.limits?.applicationsPerDay ?? 20;
  return { used, limit, remaining: Math.max(limit - used, 0) };
}

/** Portais disponíveis para a UI (implementados vs stub). */
export function portalCatalog() {
  return { implemented: implementedPortals().map((p) => p.id), all: getPortal };
}