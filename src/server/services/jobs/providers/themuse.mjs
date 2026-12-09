/**
 * The Muse provider — API JSON pública.
 * GET https://www.themuse.com/api/public/jobs?page=N
 * (endpoint documentado; respondeu 403 sob anti-bot deste IP — em rede
 * comum devolve 200). Sem Playwright.
 */
import { HttpError } from '../../../middleware/errors.mjs';
import { fetchProviderJson } from './_http.mjs';

export const MUSE_HOSTS = ['themuse.com'];

export default {
  id: 'themuse',
  hosts: MUSE_HOSTS,

  detect(entry) {
    const url = typeof entry?.url === 'string' && entry.url.includes('themuse.com') ? entry.url : null;
    return url ? { url } : null;
  },

  async fetch(entry) {
    const base = typeof entry?.url === 'string' && entry.url.includes('/api/') ? entry.url : 'https://www.themuse.com/api/public/jobs';
    const url = new URL(base);
    url.searchParams.set('page', '1');
    const payload = await fetchProviderJson(url.toString(), { allowedHosts: MUSE_HOSTS, timeoutMs: 25_000 });
    const jobs = Array.isArray(payload?.results) ? payload.results : null;
    if (!jobs) throw new HttpError(502, 'provider_invalid_response', 'themuse: resposta inesperada (esperado results[]).');
    return jobs.map((job) => {
      const company = job?.company && typeof job.company === 'object' ? job.company.name : 'The Muse';
      const locations = Array.isArray(job?.locations) ? job.locations.map((l) => l?.name).filter(Boolean).join(', ') : '';
      return {
        title: typeof job?.contents === 'string' ? job.contents.replace(/<[^>]+>/g, '').slice(0, 120) : '',
        url: typeof job?.refs?.landing_page === 'string' ? job.refs.landing_page : '',
        company,
        location: locations,
        description: typeof job?.contents === 'string' ? job.contents.slice(0, 4000) : '',
        postedAt: typeof job?.publication_date === 'string' ? job.publication_date : null,
        easyApply: true,
      };
    }).filter((job) => job.title && job.url);
  },

  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `The Muse não expõe API pública de candidatura — use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};