/**
 * 4 Day Week provider — API JSON pública (vagas com semana de 4 dias).
 * GET https://4dayweek.io/api/jobs
 * (confirmado HTTP 200 JSON {jobs:[...]}). Sem Playwright.
 */
import { HttpError } from '../../../middleware/errors.mjs';
import { fetchProviderJson } from './_http.mjs';

export const FOURDAYWEEK_HOSTS = ['4dayweek.io'];

export default {
  id: 'fourdayweek',
  hosts: FOURDAYWEEK_HOSTS,

  detect(entry) {
    const url = typeof entry?.url === 'string' && entry.url.includes('4dayweek.io') ? entry.url : null;
    return url ? { url } : null;
  },

  async fetch(entry) {
    const url = typeof entry?.url === 'string' && entry.url.includes('/api/') ? entry.url : 'https://4dayweek.io/api/jobs';
    const payload = await fetchProviderJson(url, { allowedHosts: FOURDAYWEEK_HOSTS, timeoutMs: 25_000 });
    const jobs = Array.isArray(payload?.jobs) ? payload.jobs : null;
    if (!jobs) throw new HttpError(502, 'provider_invalid_response', '4dayweek: resposta inesperada (esperado jobs[]).');
    const keywords = String(entry?.company ?? '').toLowerCase();
    const filtered = keywords ? jobs.filter((j) => `${j.title} ${j.description ?? ''}`.toLowerCase().includes(keywords)) : jobs;
    return filtered.map((job) => ({
      title: typeof job?.title === 'string' ? job.title : '',
      url: typeof job?.url === 'string' ? job.url : '',
      company: typeof job?.company === 'string' ? job.company : '4 Day Week',
      location: [job?.city, job?.country].filter(Boolean).join(', ') || 'Remote',
      description: typeof job?.description === 'string' ? job.description.slice(0, 4000) : '',
      easyApply: true,
    })).filter((job) => job.title && job.url);
  },

  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `4 Day Week não expõe API pública de candidatura — use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};