/**
 * USAJobs provider — API pública do governo dos EUA com chave.
 * GET https://data.usajobs.gov/api/Search?Keyword=...&ResultsPerPage=50
 * (endpoint confirmado: 401 sem chave). Chave em config.portalApiKeys.usajobs.
 * Sem Playwright.
 */
import { HttpError } from '../../../middleware/errors.mjs';
import { assertProviderUrl, fetchProviderJson } from './_http.mjs';

export const USAJOBS_HOSTS = ['usajobs.gov'];

export default {
  id: 'usajobs',
  hosts: USAJOBS_HOSTS,
  requiresKey: true,

  detect(entry) {
    return typeof entry?.url === 'string' && entry.url.includes('usajobs.gov') ? { url: entry.url } : null;
  },

  async fetch(entry, { config } = {}) {
    const apiKey = config?.portalApiKeys?.usajobs;
    if (!apiKey) return { jobs: [], requiresKey: true };
    // entry.url explícita (fixture/config avançada) sempre vence.
    const url = new URL(typeof entry?.url === 'string' && /^https?:\/\//.test(entry.url) ? entry.url : 'https://data.usajobs.gov/api/Search');
    url.searchParams.set('ResultsPerPage', '50');
    if (entry?.company) url.searchParams.set('Keyword', String(entry.company));
    assertProviderUrl(url.toString(), USAJOBS_HOSTS);
    const payload = await fetchProviderJson(url.toString(), {
      allowedHosts: USAJOBS_HOSTS,
      timeoutMs: 25_000,
      headers: {
        // Documentação USAJobs: Authorization-Key + Host + User-Agent.
        'authorization-key': apiKey,
        host: 'data.usajobs.gov',
      },
    });
    const jobs = Array.isArray(payload?.SearchResult?.SearchResultItems) ? payload.SearchResult.SearchResultItems.map((i) => i?.MatchedObjectDescriptor).filter(Boolean) : null;
    if (!jobs) throw new HttpError(502, 'provider_invalid_response', 'usajobs: resposta inesperada (esperado SearchResultItems[]).');
    return jobs.map((job) => ({
      title: typeof job?.PositionTitle === 'string' ? job.PositionTitle : '',
      url: typeof job?.PositionURI === 'string' ? job.PositionURI : '',
      company: typeof job?.OrganizationName === 'string' ? job.OrganizationName : 'USAJobs',
      location: typeof job?.PositionLocationDisplay === 'string' ? job.PositionLocationDisplay : '',
      description: typeof job?.QualificationSummary === 'string' ? job.QualificationSummary.slice(0, 4000) : '',
      postedAt: typeof job?.PublicationStartDate === 'string' ? job.PublicationStartDate : null,
      easyApply: true,
    })).filter((job) => job.title && job.url);
  },

  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `USAJobs: a candidatura acontece no site do governo. Use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};