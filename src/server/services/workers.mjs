/**
 * JobFinder — worker pass (one automation cycle).
 *
 * The ticks that used to run on an internal interval inside the API process
 * now live in the standalone background worker (src/server/worker.mjs), so
 * scheduled posts and DM cascades keep running when the browser is closed.
 * This module holds the actual work of one pass and is shared by the worker
 * process and by the manual "tick now" route (used by tests).
 *
 *   posts + cascades   -> every pass
 *   inbox monitoring   -> every REPLIES_EVERY passes (pause on reply)
 *   job applications   -> jobs 'queued' (Fase 4: portais + LinkedIn)
 *
 * No `setInterval` here on purpose: the loop belongs to the worker process
 * (windows-runtime-guard rule 5). Errors never escape: each engine reports
 * its own failures so one bad queue item cannot kill the worker.
 */
import { tick as postsTick } from './posting/scheduler.mjs';
import { cascadeTick, checkReplies } from './outreach/cascades.mjs';
import { applyToJob } from './jobs/easyApply.mjs';
import { countToday } from '../middleware/rateLimiter.mjs';

/** Inbox monitoring runs every N passes. */
export const REPLIES_EVERY = 10;

/** Candidate applications per pass (pacing gentil com os portais). */
export const APPLICATIONS_PER_PASS = 2;

/**
 * Queue files shared between the API process and the worker process.
 * Each process keeps its own JsonStore cache, so a pass must always read
 * the CURRENT disk state (the API/UI wrote those files in another process).
 * This invalidation is the documented "external writer" case, not a casual
 * cache drop (atomic-write-guard).
 */
const SHARED_QUEUE_FILES = ['posts.json', 'dm-cascades.json', 'connections.json', 'jobs.json', 'applications.json'];

/**
 * Run one worker pass.
 * @param {object} ctx server context (store, logger, config, rateLimiter)
 * @param {{ pass?: number, now?: Date }} [options]
 * @returns {Promise<{ posts: object[], cascades: object, replies?: object, applications?: object }>}
 */
export async function runWorkerPass(ctx, options = {}) {
  const pass = Number(options.pass) || 1;
  const now = options.now instanceof Date ? options.now : new Date();

  for (const name of SHARED_QUEUE_FILES) ctx.store.invalidate(name);

  const posts = await safeTick(ctx, 'posts', () => postsTick(ctx, now));
  const cascades = await safeTick(ctx, 'cascades', () => cascadeTick(ctx, now));
  let replies = null;
  if (pass % REPLIES_EVERY === 0) {
    replies = await safeTick(ctx, 'replies', () => checkReplies(ctx));
  }
  const applications = await safeTick(ctx, 'applications', () => processApplicationQueue(ctx));
  return { posts, cascades, replies, applications };
}

/**
 * Fila de candidaturas (Fase 4). Processa jobs com status 'queued':
 * portais externos via portalApply; LinkedIn (easyApply) quando o job é do
 * fluxo LinkedIn. Respeita a quota diária (configurável, padrão 20) e o
 * dry-run global. NUNCA lança: falha vira nota na aplicação.
 */
export async function processApplicationQueue(ctx) {
  const { store, logger, config } = ctx;
  const jobs = store.list('jobs.json').filter((job) => job.status === 'queued').slice(0, APPLICATIONS_PER_PASS);
  const results = { processed: 0, submitted: 0, dryRun: 0, blocked: 0, failed: 0 };

  const quota = { limit: config?.limits?.applicationsPerDay ?? 20, used: countToday(store, 'applications.json', 'appliedAt') };
  if (quota.used >= quota.limit) return { ...results, quota, skipped: 'daily-quota' };

  // Motor de portais: import DINÂMICO tolerante (forense do "code 1" no
  // startup). Se o módulo falhar, o worker NÃO morre — LinkedIn continua.
  let applyToPortal = null;
  try {
    ({ applyToPortal } = await import('./jobs/portals/portalApply.mjs'));
  } catch (err) {
    logger?.error('workers', 'falha ao carregar portalApply (worker segue vivo)', {
      message: err?.message,
      stack: err?.stack,
    });
  }

  const dryRun = config?.dryRun !== false;
  for (const job of jobs) {
    if (quota.used + results.processed >= quota.limit) break; // teto por passe também
    try {
      // Fluxo B (portal externo) vs Fluxo A (LinkedIn nativo): o campo `portal`
      // do job guarda o id do portal; 'linkedin'/'linkedin-jobs' ou vazio
      // significam Easy Apply do LinkedIn.
      const isLinkedIn = !job.portal || job.portal === 'linkedin' || job.portal === 'linkedin-jobs';
      if (!isLinkedIn && applyToPortal) {
        await applyToPortal(ctx, { job, portalId: job.portal, dryRun });
      } else if (job.url) {
        await applyToJob(ctx, { job, dryRun });
      }
      await store.patch('jobs.json', job.id, { status: 'applied' });
      results.processed += 1;
      if (dryRun) results.dryRun += 1;
      else results.submitted += 1;
    } catch (err) {
      results.failed += 1;
      logger?.warn('workers', 'application failed', { jobId: job.jobId ?? job.id, message: err?.message });
      await store.patch('jobs.json', job.id, { status: 'saved', lastError: err?.message ?? 'erro' }).catch(() => {});
    }
  }
  return { ...results, quota, dryRun };
}

/** Run one engine, converting a throw into a logged, non-fatal result. */
async function safeTick(ctx, name, run) {
  try {
    return await run();
  } catch (err) {
    ctx.logger?.error('workers', `${name} tick failed`, { message: err?.message });
    return { error: err?.message ?? 'unknown error' };
  }
}