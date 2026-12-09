/**
 * Jobicy provider — API JSON pública de vagas remotas.
 * GET https://jobicy.com/api/v2/remote-jobs?count=50
 * (confirmado HTTP 200 JSON). Sem Playwright.
 */
import { HttpError } from '../../../middleware/errors.mjs';
import { fetchProviderJson } from './_http.mjs';

export const JOBICY_HOSTS = ['jobicy.com'];

export default {
  id: 'jobicy',
  hosts: JOBICY_HOSTS,

  detect(entry) {
    const url = typeof entry?.url === 'string' && entry.url.includes('jobicy.com') ? entry.url : null;
    return url ? { url } : null;
  },

  async fetch(entry) {
    const base = typeof entry?.url === 'string' && entry.url.includes('/api/') ? entry.url : 'https://jobicy.com/api/v2/remote-jobs';
    const url = new URL(base);
    url.searchParams.set('count', '50');
    const keywords = String(entry?.company ?? '').trim();
    if (keywords) url.searchParams.set('tag', keywords);
    const payload = await fetchProviderJson(url.toString(), { allowedHosts: JOBICY_HOSTS, timeoutMs: 25_000 });
    const jobs = Array.isArray(payload?.jobs) ? payload.jobs : null;
    if (!jobs) throw new HttpError(502, 'provider_invalid_response', 'jobicy: resposta inesperada (esperado jobs[]).');
    return jobs.map((job) => ({
      title: typeof job?.jobTitle === 'string' ? job.jobTitle : '',
      url: typeof job?.url === 'string' ? job.url : '',
      company: typeof job?.companyName === 'string' ? job.companyName : 'Jobicy',
      location: typeof job?.jobGeo === 'string' ? job.jobGeo : 'Remote',
      description: typeof job?.jobExcerpt === 'string' ? job.jobExcerpt : '',
      postedAt: typeof job?.pubDate === 'string' ? job.pubDate : null,
      easyApply: true,
    })).filter((job) => job.title && job.url);
  },

  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `Jobicy não expõe API pública de candidatura — use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};