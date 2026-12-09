/**
 * Ashby provider — API pública de postings (posting-api).
 * GET https://api.ashbyhq.com/posting-api/job-board/{slug}?includeCompensation=true
 * (documentação pública: https://developers.ashbyhq.com/docs/public-job-posting-api)
 *
 * Sem Playwright (regra de ouro 0.1.41).
 */
import { HttpError } from '../../../middleware/errors.mjs';
import { assertProviderUrl, fetchProviderJson, requireArrayField } from './_http.mjs';

export const ASHBY_HOSTS = ['api.ashbyhq.com'];

/** Aceita URL completa (jobs.ashbyhq.com/{slug}) ou o slug puro do board. */
export function resolveBoardUrl(entry) {
  const raw = typeof entry?.url === 'string' ? entry.url.trim() : '';
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (parsed.hostname.endsWith('ashbyhq.com')) {
        const slug = parsed.pathname.split('/').filter(Boolean)[0];
        if (slug) return `https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=true`;
      }
      if (raw.includes('/posting-api/job-board/')) return assertProviderUrl(raw, ASHBY_HOSTS);
    } catch {
      return null;
    }
  }
  const slug = typeof entry?.company === 'string' ? entry.company.trim() : '';
  if (!slug) return null;
  return `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}?includeCompensation=true`;
}

export default {
  id: 'ashby',

  detect(entry) {
    const url = resolveBoardUrl(entry);
    return url ? { url } : null;
  },

  async fetch(entry) {
    const url = resolveBoardUrl(entry);
    if (!url) throw new HttpError(400, 'company_required', 'ashby: informe a URL do board (ex.: https://jobs.ashbyhq.com/openai) ou o nome da empresa.');
    // Ashby tem piso de latência alto: timeout maior que o padrão.
    const payload = await fetchProviderJson(url, { allowedHosts: ASHBY_HOSTS, timeoutMs: 30_000 });
    const jobs = requireArrayField(payload, 'jobs', 'ashby');
    return jobs
      .map((job) => ({
        title: typeof job?.title === 'string' ? job.title.trim() : '',
        url: typeof job?.jobUrl === 'string' ? job.jobUrl : '',
        company: typeof entry?.company === 'string' && entry.company.trim() ? entry.company.trim() : new URL(url).pathname.split('/')[4] ?? '',
        location: typeof job?.location === 'string' ? job.location : '',
        description: typeof job?.descriptionPlain === 'string' ? job.descriptionPlain.slice(0, 4000) : '',
        postedAt: typeof job?.publishedAt === 'string' ? job.publishedAt : null,
        easyApply: true,
      }))
      .filter((job) => job.title && job.url);
  },

  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `Ashby não expõe API pública de candidatura — o envio exige o formulário da empresa. Use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};