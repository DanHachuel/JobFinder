/**
 * Remotive provider — API JSON pública de vagas remotas.
 * GET https://remotive.com/api/remote-jobs?search={keywords}
 * (confirmado HTTP 200 JSON). Sem Playwright.
 */
import { HttpError } from '../../../middleware/errors.mjs';
import { fetchProviderJson } from './_http.mjs';

export const REMOTIVE_HOSTS = ['remotive.com'];

export default {
  id: 'remotive',
  hosts: REMOTIVE_HOSTS,

  detect(entry) {
    const url = typeof entry?.url === 'string' && entry.url.includes('remotive.com') ? entry.url : null;
    return url ? { url } : null;
  },

  async fetch(entry) {
    const base = typeof entry?.url === 'string' && entry.url.includes('/api/') ? entry.url : 'https://remotive.com/api/remote-jobs';
    const keywords = String(entry?.company ?? '').trim();
    const url = new URL(base);
    if (keywords) url.searchParams.set('search', keywords);
    url.searchParams.set('limit', '50');
    const payload = await fetchProviderJson(url.toString(), { allowedHosts: REMOTIVE_HOSTS, timeoutMs: 25_000 });
    const jobs = Array.isArray(payload?.jobs) ? payload.jobs : null;
    if (!jobs) throw new HttpError(502, 'provider_invalid_response', 'remotive: resposta inesperada (esperado jobs[]).');
    return jobs.map((job) => ({
      title: typeof job?.title === 'string' ? job.title : '',
      url: typeof job?.url === 'string' ? job.url : '',
      company: typeof job?.company_name === 'string' ? job.company_name : 'Remotive',
      location: typeof job?.candidate_required_location === 'string' ? job.candidate_required_location : 'Remote',
      description: typeof job?.description === 'string' ? job.description.slice(0, 4000) : '',
      easyApply: true,
    })).filter((job) => job.title && job.url);
  },

  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `Remotive não expõe API pública de candidatura — o envio exige o site da empresa. Use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};