/**
 * Working Nomads provider — API JSON pública de vagas remotas.
 * GET https://www.workingnomads.com/api/exposed_jobs/
 * (confirmado HTTP 200 JSON array). Sem Playwright.
 */
import { HttpError } from '../../../middleware/errors.mjs';
import { fetchProviderJson } from './_http.mjs';

export const WORKING_NOMADS_HOSTS = ['workingnomads.com'];

export default {
  id: 'workingnomads',
  hosts: WORKING_NOMADS_HOSTS,

  detect(entry) {
    const url = typeof entry?.url === 'string' && entry.url.includes('workingnomads.com') ? entry.url : null;
    return url ? { url } : null;
  },

  async fetch(entry) {
    const url = typeof entry?.url === 'string' && entry.url.includes('/api/') ? entry.url : 'https://www.workingnomads.com/api/exposed_jobs/';
    const payload = await fetchProviderJson(url, { allowedHosts: WORKING_NOMADS_HOSTS, timeoutMs: 25_000 });
    if (!Array.isArray(payload)) throw new HttpError(502, 'provider_invalid_response', 'workingnomads: resposta inesperada (esperado array).');
    const keywords = String(entry?.company ?? '').toLowerCase();
    const filtered = keywords ? payload.filter((j) => `${j.title} ${j.description ?? ''}`.toLowerCase().includes(keywords)) : payload;
    return filtered.map((job) => ({
      title: typeof job?.title === 'string' ? job.title : '',
      url: typeof job?.url === 'string' ? job.url : '',
      company: typeof job?.company_name === 'string' ? job.company_name : 'Working Nomads',
      location: typeof job?.location === 'string' ? job.location : 'Remote',
      description: typeof job?.description === 'string' ? job.description.slice(0, 4000) : '',
      easyApply: true,
    })).filter((job) => job.title && job.url);
  },

  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `Working Nomads não expõe API pública de candidatura — use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};