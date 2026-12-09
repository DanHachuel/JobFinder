/**
 * SmartRecruiters provider — API pública de postings.
 * GET https://api.smartrecruiters.com/v1/companies/{token}/postings
 * (endpoint confirmado: HTTP 200 com JSON {content:[...]})
 * Sem Playwright (regra de ouro).
 */
import { HttpError } from '../../../../middleware/errors.mjs';
import { assertProviderUrl, fetchProviderJson } from '../_http.mjs';

export const SMART_RECRUITERS_HOSTS = ['api.smartrecruiters.com'];

/** URL da API: entry.url explícita, careers URL ou o slug da empresa. */
export function resolvePostingsUrl(entry) {
  const raw = typeof entry?.url === 'string' ? entry.url.trim() : '';
  if (raw) {
    if (raw.includes('/postings')) return assertProviderUrl(raw.includes('?') ? raw : `${raw}?limit=100`, SMART_RECRUITERS_HOSTS);
    try {
      const parsed = new URL(raw);
      if (parsed.hostname.endsWith('smartrecruiters.com')) {
        const token = parsed.pathname.split('/').filter(Boolean).pop();
        if (token) return `https://api.smartrecruiters.com/v1/companies/${token}/postings?limit=100`;
      }
    } catch { /* cai para o slug */ }
  }
  const token = typeof entry?.company === 'string' ? entry.company.trim() : '';
  if (!token) return null;
  return `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(token)}/postings?limit=100`;
}

export default {
  id: 'smartrecruiters',
  hosts: SMART_RECRUITERS_HOSTS,

  detect(entry) {
    const url = resolvePostingsUrl(entry);
    return url ? { url } : null;
  },

  async fetch(entry) {
    const url = resolvePostingsUrl(entry);
    if (!url) throw new HttpError(400, 'company_required', 'smartrecruiters: informe a empresa (token do board) ou a URL.');
    const payload = await fetchProviderJson(url, { allowedHosts: SMART_RECRUITERS_HOSTS, timeoutMs: 25_000 });
    const jobs = Array.isArray(payload?.content) ? payload.content : null;
    if (!jobs) throw new HttpError(502, 'provider_invalid_response', 'smartrecruiters: resposta inesperada (esperado content[]).');
    return jobs.map((job) => ({
      title: typeof job?.name === 'string' ? job.name : '',
      url: typeof job?.applyUrl === 'string' ? job.applyUrl : '',
      company: typeof job?.company?.name === 'string' ? job.company.name : String(entry?.company ?? ''),
      location: [job?.location?.city, job?.location?.region, job?.location?.country].filter(Boolean).join(', '),
      description: '',
      easyApply: null,
    })).filter((job) => job.title && job.url);
  },

  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `SmartRecruiters não expõe API pública de candidatura — o envio exige o site da empresa. Use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};