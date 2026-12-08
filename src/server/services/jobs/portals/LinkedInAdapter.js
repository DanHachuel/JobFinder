/**
 * JobFinder — LinkedInAdapter (FLUXO A: Easy Apply do LinkedIn).
 *
 * Envolve o motor nativo do LinkedIn já existente no produto:
 *   - busca  → services/jobs/jobSearch.mjs (canal do LinkedIn: execução
 *              real, 503 `channel_required` sem conta conectada)
 *   - candidatura → services/jobs/easyApply.mjs (Playwright + cookies do
 *              canal, ritmo humano — abordagem AmmarAR97/
 *              linkedin-job-automation)
 *
 * Este adaptador é a fronteira entre os dois produtos: a UI e o Worker
 * falam com o LinkedIn por aqui; os portais externos falam com os
 * adaptadores que estendem a BasePortalScraper. Os dois fluxos nunca se
 * misturam — um portal externo nunca usa credenciais do LinkedIn e
 * vice-versa.
 *
 * Regras honradas (ver .agents/skills/):
 *   systemic-view-guard — a fachada do LinkedIn continua dona das regras
 *                         de autenticação/quota; aqui só embrulhamos a
 *                         chamada.
 */
import { searchJobs as linkedInSearch, scoreJob } from '../jobSearch.mjs';
import { applyToJob as linkedInApply, applicationsQuota } from '../easyApply.mjs';

export class LinkedInAdapter {
  /** @param {import('./PortalsRegistry.js').object} [portal] */
  constructor(portal) {
    this.portal = portal ?? { id: 'linkedin', name: 'LinkedIn', flow: 'linkedin' };
  }

  get id() {
    return 'linkedin';
  }

  get flow() {
    return 'linkedin';
  }

  /**
   * Busca de vagas no LinkedIn (mesmo resultado pontuado da busca atual).
   * @param {object} ctx contexto do servidor
   * @param {object} filters { title, location, remote, salary }
   */
  async searchJobs(ctx, filters) {
    const result = await linkedInSearch(ctx, filters);
    return result;
  }

  /**
   * Candidatura Easy Apply no LinkedIn (execução REAL).
   * @param {object} ctx contexto do servidor
   * @param {object} input { job }
   */
  async applyToJob(ctx, input) {
    return linkedInApply(ctx, input);
  }

  /** Quota diária de candidaturas do JobsModule (limite configurável). */
  quota(ctx) {
    return applicationsQuota(ctx.store, ctx.config);
  }

  /** Pontua uma vaga contra o currículo via API de IA (0.1.38). */
  async score(ctx, job, resume) {
    return scoreJob(ctx, job, resume);
  }
}

/** Aliases de função (Fluxo A) usados pelas rotas e pelo worker. */
export async function applyLinkedIn(ctx, input) {
  return new LinkedInAdapter().applyToJob(ctx, input);
}

export async function searchLinkedIn(ctx, filters) {
  return new LinkedInAdapter().searchJobs(ctx, filters);
}