/**
 * JobFinder — Fluxo B (portais): orquestrador.
 *
 * Liga o catálogo (PortalsRegistry), os scrapers (BasePortalScraper e as
 * POCs Indeed/Gupy), o match com o LLM configurado (portalMatch) e a
 * persistência (applications.json, sempre via JsonStore).
 *
 * Regras honradas:
 *   - dry-run é a regra de ouro (repá sah ao scraper; nada é enviado)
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

/** Cria o scraper de um portal (apenas os implementados). */
export function createScraper(portalId, country) {
  if (portalId === 'indeed') return new IndeedPortal(country);
  if (portalId === 'gupy') return new GupyPortal();
  return null;
}

/**
 * Busca vagas em um portal e marca cada uma com o LLM configurado
 * (fallback: matcher local).
 */
export async function searchPortal(ctx, { portalId, country = 'BR', query, location = '' }) {
  const portal = getPortal(portalId);
  if (!portal) {
    throw new HttpError(404, 'not_found', `Portal "${portalId}" não encontrado no catálogo.`);
  }
  if (portal.status !== 'implemented' || !portal.supportsSearch) {
    throw new HttpError(501, 'not_implemented', `Portal "${portal.name}" ainda não implementado (prova de conceito: Indeed e Gupy).`);
  }
  const scraper = createScraper(portalId, country);
  const { jobs: raw, simulated, error, searchUrl } = await scraper.searchJobs({ ...ctx, ctx, query, location });
  const resume = ctx.store.read('resume.json', null);
  const jobs = [];
  for (const job of raw.slice(0, 12)) {
    const match = await matchJobWithLLM(ctx, resume, job);
    jobs.push({ ...job, ...match });
  }
  jobs.sort((a, b) => b.matchScore - a.matchScore);
  ctx.logger?.info('jobs:portals', 'busca em portal', { portal: portalId, found: jobs.length, source: jobs[0]?.source });
  return { portal: portalId, jobs, mode: portal.name, simulated, searchUrl, scrapingError: error ?? null };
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
      sources.push({ id, name: portal.name, count: result.jobs.length, simulated: Boolean(result.simulated), searchUrl: result.searchUrl ?? null, scrapingError: result.scrapingError ?? null });
    } catch (err) {
      sources.push({ id, name: portal.name, count: 0, simulated: false, error: err?.message });
    }
  }
  jobs.sort((a, b) => b.matchScore - a.matchScore);
  return { jobs, sources, skipped, simulated: sources.some((s) => s.simulated) };
}

/**
 * Candidatura em um portal. Dry-run: preenche, tira print, não envia.
 * @param {object} ctx
 * @param {object} input { job: {url,title,company,...}, portal|portalId, dryRun?, country? }
 */
export async function applyToPortal(ctx, input) {
  const { store, logger } = ctx;
  const job = input?.job ?? {};
  const portalId = input?.portal ?? input?.portalId ?? job.portal ?? null;
  const portal = getPortal(portalId);
  if (!portal) {
    throw new HttpError(400, 'bad_request', 'portalId é obrigatório e deve existir no catálogo.');
  }
  const dryRun = input?.dryRun ?? ctx.config?.dryRun ?? true;
  const quota = applicationsQuota(store, ctx.config);

  const base = {
    jobId: job.jobId ?? job.url,
    jobTitle: job.title ?? null,
    company: job.company ?? null,
    url: job.url,
    portal: portalId,
    matchScore: job.matchScore ?? null,
    dryRun,
  };

  if (!dryRun && quota.used >= quota.limit) {
    const record = await store.create(
      'applications.json',
      { ...base, status: 'blocked', appliedAt: new Date().toISOString(), report: { notes: `Limite diário de ${quota.limit} candidaturas atingido.` } },
      'app'
    );
    return { application: record };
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
    dryRun,
    answers: input?.answers ?? {},
    // Perguntas abertas recebem resposta do LLM configurado (sem provider fixo).
    answerFor: async (field) => answerOpenQuestion(ctx.config, { question: field, job, resume }),
    cookies: input?.cookies ?? [],
  });

  const status = report.status === 'submitted'
    ? 'submitted'
    : report.status === 'dry_run'
      ? 'dry_run'
      : report.status;
  const record = await store.create(
    'applications.json',
    { ...base, status, appliedAt: new Date().toISOString(), report: { notes: report.notes, steps: report.steps, screenshot: report.screenshot } },
    'app'
  );
  logger?.info('jobs:portals', `candidatura ${status}`, { portal: portalId, dryRun, jobId: base.jobId });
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