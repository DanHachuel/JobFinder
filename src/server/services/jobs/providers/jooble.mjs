/**
 * Jooble provider — API com chave (POST).
 * POST https://jooble.org/api/{key}  body { keywords, location }
 * (endpoint confirmado: 403 sem chave — a chave vai no path).
 * Chave em config.portalApiKeys.jooble. Sem Playwright.
 */
import { HttpError } from '../../../middleware/errors.mjs';
import { assertProviderUrl } from './_http.mjs';

export const JOOBLE_HOSTS = ['jooble.org'];

export default {
  id: 'jooble',
  hosts: JOOBLE_HOSTS,
  requiresKey: true,

  detect(entry) {
    return typeof entry?.url === 'string' && entry.url.includes('jooble.org') ? { url: entry.url } : null;
  },

  async fetch(entry, { config, location = '' } = {}) {
    const apiKey = config?.portalApiKeys?.jooble;
    if (!apiKey) return { jobs: [], requiresKey: true };
    // entry.url explícita (fixture/config avançada) sempre vence (~/{key} no path).
    const url = typeof entry?.url === 'string' && /^https?:\/\//.test(entry.url)
      ? entry.url
      : `https://jooble.org/api/${encodeURIComponent(apiKey)}`;
    assertProviderUrl(url, JOOBLE_HOSTS);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25_000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ keywords: String(entry?.company ?? ''), location: String(location ?? '') }),
        signal: controller.signal,
        redirect: 'error',
      });
      if (res.status === 429) return { jobs: [], rateLimited: true };
      if (!res.ok) throw new HttpError(502, `provider_http_${res.status}`, `jooble: respondeu HTTP ${res.status}.`);
      const payload = await res.json();
      const jobs = Array.isArray(payload?.jobs) ? payload.jobs : null;
      if (!jobs) throw new HttpError(502, 'provider_invalid_response', 'jooble: resposta inesperada (esperado jobs[]).');
      return jobs.map((job) => ({
        title: typeof job?.title === 'string' ? job.title : '',
        url: typeof job?.link === 'string' ? job.link : '',
        company: typeof job?.company === 'string' ? job.company : 'Jooble',
        location: typeof job?.location === 'string' ? job.location : '',
        description: typeof job?.snippet === 'string' ? job.snippet.slice(0, 4000) : '',
        postedAt: typeof job?.updated === 'string' ? job.updated : null,
        easyApply: true,
      })).filter((job) => job.title && job.url);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(502, 'provider_unreachable', `jooble: não foi possível conectar (${err?.message ?? err}).`);
    } finally {
      clearTimeout(timer);
    }
  },

  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `Jooble: a candidatura acontece no site da empresa. Use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};