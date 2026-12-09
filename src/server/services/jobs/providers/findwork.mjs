/**
 * FindWork provider — API com chave (Token).
 * GET https://findwork.dev/api/jobs/?search=...
 * (endpoint confirmado: 401 sem chave). Chave em config.portalApiKeys.findwork.
 * Sem Playwright.
 */
import { HttpError } from '../../../middleware/errors.mjs';
import { assertProviderUrl, fetchProviderJson } from './_http.mjs';

export const FINDWORK_HOSTS = ['findwork.dev'];

export default {
  id: 'findwork',
  hosts: FINDWORK_HOSTS,
  requiresKey: true,

  detect(entry) {
    return typeof entry?.url === 'string' && entry.url.includes('findwork.dev') ? { url: entry.url } : null;
  },

  async fetch(entry, { config } = {}) {
    const apiKey = config?.portalApiKeys?.findwork;
    if (!apiKey) return { jobs: [], requiresKey: true };
    // entry.url explícita (fixture/config avançada) sempre vence.
    const url = new URL(typeof entry?.url === 'string' && /^https?:\/\//.test(entry.url) ? entry.url : 'https://findwork.dev/api/jobs/');
    if (entry?.company) url.searchParams.set('search', String(entry.company));
    url.searchParams.set('ordering', '-date_posted');
    assertProviderUrl(url.toString(), FINDWORK_HOSTS);
    const payload = await fetchProviderJson(url.toString(), {
      allowedHosts: FINDWORK_HOSTS,
      timeoutMs: 25_000,
      headers: { authorization: `Token ${apiKey}` },
    });
    const jobs = Array.isArray(payload?.results) ? payload.results : null;
    if (!jobs) throw new HttpError(502, 'provider_invalid_response', 'findwork: resposta inesperada (esperado results[]).');
    return jobs.map((job) => ({
      title: typeof job?.name === 'string' ? job.name : typeof job?.title === 'string' ? job.title : '',
      url: typeof job?.url === 'string' ? job.url : '',
      company: typeof job?.company?.name === 'string' ? job.company.name : 'FindWork',
      location: typeof job?.location === 'string' ? job.location : 'Remote',
      description: typeof job?.text === 'string' ? job.text.slice(0, 4000) : '',
      postedAt: typeof job?.date_posted === 'string' ? job.date_posted : null,
      easyApply: true,
    })).filter((job) => job.title && job.url);
  },

  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `FindWork: a candidatura acontece no site da empresa. Use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};