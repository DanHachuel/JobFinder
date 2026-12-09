/**
 * Adzuna provider — API com chave (app_id/app_key).
 * GET https://api.adzuna.com/v1/api/jobs/{country}/search/{page}
 *     ?app_id=&app_key=&results_per_page=&what=
 * (endpoint confirmado: 401 sem chave). Chave em config.portalApiKeys.adzuna.
 * Sem Playwright.
 */
import { HttpError } from '../../../middleware/errors.mjs';
import { assertProviderUrl, fetchProviderJson } from './_http.mjs';

export const ADZUNA_HOSTS = ['api.adzuna.com'];
const SUPPORTED = ['us', 'gb', 'at', 'au', 'be', 'br', 'ca', 'ch', 'de', 'es', 'fr', 'in', 'it', 'mx', 'nl', 'nz', 'pl', 'sg', 'za'];

export default {
  id: 'adzuna',
  hosts: ADZUNA_HOSTS,
  requiresKey: true,

  detect(entry) {
    return typeof entry?.url === 'string' && entry.url.includes('adzuna.com') ? { url: entry.url } : null;
  },

  async fetch(entry, { config, country = 'us' } = {}) {
    const creds = config?.portalApiKeys?.adzuna;
    if (!creds?.appId || !creds?.appKey) return { jobs: [], requiresKey: true };
    const cc = SUPPORTED.includes(String(country).toLowerCase()) ? String(country).toLowerCase() : 'us';
    // entry.url explícita (fixture/config avançada) sempre vence.
    const url = new URL(typeof entry?.url === 'string' && /^https?:\/\//.test(entry.url) ? entry.url : `https://api.adzuna.com/v1/api/jobs/${cc}/search/1`);
    url.searchParams.set('app_id', creds.appId);
    url.searchParams.set('app_key', creds.appKey);
    url.searchParams.set('results_per_page', '50');
    if (entry?.company) url.searchParams.set('what', String(entry.company));
    assertProviderUrl(url.toString(), ADZUNA_HOSTS);
    const payload = await fetchProviderJson(url.toString(), { allowedHosts: ADZUNA_HOSTS, timeoutMs: 25_000 });
    const jobs = Array.isArray(payload?.results) ? payload.results : null;
    if (!jobs) throw new HttpError(502, 'provider_invalid_response', 'adzuna: resposta inesperada (esperado results[]).');
    return jobs.map((job) => ({
      title: typeof job?.title === 'string' ? job.title : '',
      url: typeof job?.redirect_url === 'string' ? job.redirect_url : '',
      company: typeof job?.company?.display_name === 'string' ? job.company.display_name : 'Adzuna',
      location: typeof job?.location?.display_name === 'string' ? job.location.display_name : '',
      description: typeof job?.description === 'string' ? job.description.slice(0, 4000) : '',
      postedAt: typeof job?.created === 'string' ? job.created : null,
      easyApply: null,
    })).filter((job) => job.title && job.url);
  },

  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `Adzuna é um agregador — a candidatura acontece no site da empresa. Use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};