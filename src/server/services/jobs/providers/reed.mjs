/**
 * Reed provider — API com chave (Basic Auth).
 * GET https://www.reed.co.uk/api/1.0/search?keywords=...&resultsToTake=50
 * (endpoint confirmado: 401 sem chave). Chave em config.portalApiKeys.reed.
 * Sem Playwright.
 */
import { HttpError } from '../../../middleware/errors.mjs';
import { assertProviderUrl, fetchProviderJson } from './_http.mjs';

export const REED_HOSTS = ['reed.co.uk'];

export default {
  id: 'reed',
  hosts: REED_HOSTS,
  requiresKey: true,

  detect(entry) {
    return typeof entry?.url === 'string' && entry.url.includes('reed.co.uk') ? { url: entry.url } : null;
  },

  async fetch(entry, { config } = {}) {
    const apiKey = config?.portalApiKeys?.reed;
    if (!apiKey) return { jobs: [], requiresKey: true };
    // entry.url explícita (fixture/config avançada) sempre vence.
    const url = new URL(typeof entry?.url === 'string' && /^https?:\/\//.test(entry.url) ? entry.url : 'https://www.reed.co.uk/api/1.0/search');
    url.searchParams.set('resultsToTake', '50');
    if (entry?.company) url.searchParams.set('keywords', String(entry.company));
    assertProviderUrl(url.toString(), REED_HOSTS);
    // Documentação Reed: a chave vai no username do Basic (senha vazia).
    const auth = Buffer.from(`${apiKey}:`).toString('base64');
    const payload = await fetchProviderJson(url.toString(), { allowedHosts: REED_HOSTS, timeoutMs: 25_000, headers: { authorization: `Basic ${auth}` } });
    const jobs = Array.isArray(payload?.results) ? payload.results : null;
    if (!jobs) throw new HttpError(502, 'provider_invalid_response', 'reed: resposta inesperada (esperado results[]).');
    return jobs.map((job) => ({
      title: typeof job?.jobTitle === 'string' ? job.jobTitle : '',
      url: typeof job?.jobUrl === 'string' ? job.jobUrl : '',
      company: typeof job?.employerName === 'string' ? job.employerName : 'Reed',
      location: typeof job?.locationName === 'string' ? job.locationName : '',
      description: typeof job?.jobDescription === 'string' ? job.jobDescription.slice(0, 4000) : '',
      postedAt: typeof job?.datePosted === 'string' ? job.datePosted : null,
      easyApply: null,
    })).filter((job) => job.title && job.url);
  },

  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `Reed é um agregador — a candidatura acontece no site da empresa. Use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};