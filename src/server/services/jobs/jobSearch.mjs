/**
 * JobFinder — job search + save/discard (§5.3.2).
 *
 * Search goes through the LINKEDIN CHANNEL (real read since 0.1.33: without
 * a connected channel it fails with 503 `channel_required` instead of
 * returning demo data). Every result is scored by the AI API (OpenAI) —
 * no local fallback: without the configured key the match fails with a
 * clear error (portalMatch). Saved/discarded jobs persist in jobs.json
 * with their score, gaps and summary.
 */
import { HttpError } from '../../middleware/errors.mjs';
import { matchJobWithLLM } from './portals/portalMatch.mjs';
import { requireLiveLinkedInClient } from '../linkedin/index.mjs';

/** Build the search filters from the request body. */
export function buildFilters(body = {}) {
  return {
    title: String(body.title ?? '').trim(),
    location: String(body.location ?? '').trim(),
    remote: Boolean(body.remote),
    salary: body.salary ? String(body.salary) : null,
  };
}

/** Run the search and score results against the resume via the AI API. */
export async function searchJobs(ctx, filters) {
  const { store, logger, config, rateLimiter } = ctx;
  // Busca é ação REAL: sem conta conectada nada é simulado (503 channel_required).
  const { client, mode } = requireLiveLinkedInClient({ store, logger, config, rateLimiter });
  if (!filters.title && !filters.keywords) {
    throw new HttpError(400, 'bad_request', 'Informe ao menos o cargo desejado (title).');
  }
  const found = await client.searchJobs(filters);
  const resume = store.read('resume.json', null);
  // Match via API de IA: uma chamada por vaga (teto de 12, como no Fluxo B).
  const jobs = [];
  for (const job of found.slice(0, 12)) {
    jobs.push(await scoreJob(ctx, job, resume));
  }
  jobs.sort((a, b) => b.matchScore - a.matchScore);
  logger.info('jobs', 'job search', { filters, found: jobs.length, mode });
  return { jobs, mode };
}

/**
 * Attach o match via API de IA à vaga. Sem currículo salvo não há o que
 * comparar: score 0 com aviso, sem chamar a API. Sem chave a IA responde
 * com erro claro (a busca falha de forma explícita — nada de TF-IDF).
 */
export async function scoreJob(ctx, job, resume) {
  if (!resume?.text) {
    return {
      ...job,
      matchScore: 0,
      missingSkills: [],
      matchedSkills: [],
      matchSummary: 'Envie seu currículo para ver o match.',
      source: 'none',
    };
  }
  const match = await matchJobWithLLM(ctx, resume, job);
  return { ...job, ...match };
}

/** Persist a search result as saved/discarded/queued (queued = fila do worker). */
export async function saveJob(ctx, job, status) {
  const { store, logger } = ctx;
  if (!['saved', 'discarded', 'queued'].includes(status)) {
    throw new HttpError(400, 'bad_request', 'status must be "saved", "discarded" or "queued"');
  }
  // Identidade da vaga: o jobId do portal. Sem ele (fonte que não expôs
  // identificador), a URL identifica a vaga — duas vagas diferentes não
  // podem colapsar no mesmo registro (uma sobrescreveria a outra).
  const identity = job.jobId ?? (job.url ? `url:${job.url}` : `tmp:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`);
  const existing = store.list('jobs.json').find((j) => j.jobId === identity);
  if (existing) {
    const updated = await store.patch('jobs.json', existing.id, { status, matchScore: job.matchScore ?? existing.matchScore });
    return updated;
  }
  // Campos legados de leitura (skillGaps/recommendation) só como fallback
  // para vagas salvas antes da 0.1.38 — novos registros usam missingSkills.
  const created = await store.create(
    'jobs.json',
    {
      jobId: identity,
      title: job.title,
      company: job.company,
      location: job.location,
      url: job.url,
      description: job.description,
      easyApply: job.easyApply ?? null,
      // Origem da vaga: portal externo (Fluxo B) ou LinkedIn (Fluxo A).
      portal: job.portal ?? null,
      status,
      matchScore: job.matchScore ?? 0,
      missingSkills: job.missingSkills ?? job.skillGaps ?? [],
      matchedSkills: job.matchedSkills ?? [],
      matchSummary: job.matchSummary ?? job.recommendation ?? null,
    },
    'job'
  );
  logger.info('jobs', `job ${status}`, { jobId: created.jobId, title: created.title });
  return created;
}

/** Change the status of a stored job. */
export async function setJobStatus(ctx, id, status) {
  const { store, logger } = ctx;
  const allowed = ['new', 'saved', 'discarded', 'queued', 'applied'];
  if (!allowed.includes(status)) {
    throw new HttpError(400, 'bad_request', `status must be one of ${allowed.join(', ')}`);
  }
  const job = store.find('jobs.json', id);
  if (!job) throw new HttpError(404, 'not_found', 'Job not found');
  const updated = await store.patch('jobs.json', id, { status });
  logger?.info('jobs', 'job status changed', { id, status });
  return updated;
}