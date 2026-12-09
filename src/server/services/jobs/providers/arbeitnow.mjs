/**
 * Arbeitnow provider — API JSON pública (vagas na Alemanha/remotas).
 * GET https://www.arbeitnow.com/api/job-board-api
 * (confirmado HTTP 200 JSON {data:[...]}). Sem Playwright.
 */
import { HttpError } from '../../../middleware/errors.mjs';
import { fetchProviderJson } from './_http.mjs';

export const ARBEITNOW_HOSTS = ['arbeitnow.com'];

export default {
  id: 'arbeitnow',
  hosts: ARBEITNOW_HOSTS,

  detect(entry) {
    const url = typeof entry?.url === 'string' && entry.url.includes('arbeitnow.com') ? entry.url : null;
    return url ? { url } : null;
  },

  async fetch(entry) {
    const base = typeof entry?.url === 'string' && entry.url.includes('/api/') ? entry.url : 'https://www.arbeitnow.com/api/job-board-api';
    const payload = await fetchProviderJson(base, { allowedHosts: ARBEITNOW_HOSTS, timeoutMs: 25_000 });
    const jobs = Array.isArray(payload?.data) ? payload.data : null;
    if (!jobs) throw new HttpError(502, 'provider_invalid_response', 'arbeitnow: resposta inesperada (esperado data[]).');
    const keywords = String(entry?.company ?? '').toLowerCase();
    const filtered = keywords ? jobs.filter((j) => `${j.title} ${j.description ?? ''}`.toLowerCase().includes(keywords)) : jobs;
    return filtered.map((job) => ({
      title: typeof job?.title === 'string' ? job.title : '',
      url: typeof job?.url === 'string' ? job.url : '',
      company: typeof job?.company_name === 'string' ? job.company_name : 'Arbeitnow',
      location: typeof job?.location === 'string' ? job.location : '',
      description: typeof job?.description === 'string' ? job.description.slice(0, 4000) : '',
      postedAt: typeof job?.created_at === 'number' ? new Date(job.created_at * 1000).toISOString() : null,
      easyApply: true,
    })).filter((job) => job.title && job.url);
  },

  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `Arbeitnow não expõe API pública de candidatura — use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};