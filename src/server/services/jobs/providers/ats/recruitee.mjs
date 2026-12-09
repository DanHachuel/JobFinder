/**
 * Recruitee provider — API pública de ofertas.
 * GET https://{slug}.recruitee.com/api/offers/
 * (formato documentado pelo Recruitee; 404 = empresa sem board nesse ATS)
 * Sem Playwright (regra de ouro).
 */
import { HttpError } from '../../../../middleware/errors.mjs';
import { assertProviderUrl, fetchProviderJson } from '../_http.mjs';

export const RECRUITEE_HOSTS = ['recruitee.com'];

/** URL da API: entry.url explícita ou https://{slug}.recruitee.com/api/offers/. */
export function resolveOffersUrl(entry) {
  const raw = typeof entry?.url === 'string' ? entry.url.trim() : '';
  if (raw) {
    if (raw.includes('/api/offers')) return assertProviderUrl(raw, RECRUITEE_HOSTS);
    try {
      const parsed = new URL(raw);
      if (parsed.hostname.endsWith('recruitee.com')) {
        const slug = parsed.hostname.split('.')[0];
        if (slug && slug !== 'www' && slug !== 'api') return assertProviderUrl(`https://${slug}.recruitee.com/api/offers/`, RECRUITEE_HOSTS);
      }
    } catch { /* cai para o slug */ }
  }
  const slug = typeof entry?.company === 'string' ? entry.company.trim() : '';
  if (!slug) return null;
  return `https://${encodeURIComponent(slug)}.recruitee.com/api/offers/`;
}

export default {
  id: 'recruitee',
  hosts: RECRUITEE_HOSTS,

  detect(entry) {
    const url = resolveOffersUrl(entry);
    return url ? { url } : null;
  },

  async fetch(entry) {
    const url = resolveOffersUrl(entry);
    if (!url) throw new HttpError(400, 'company_required', 'recruitee: informe a empresa (slug) ou a URL do board.');
    const payload = await fetchProviderJson(url, { allowedHosts: RECRUITEE_HOSTS, timeoutMs: 25_000 });
    const jobs = Array.isArray(payload?.offers) ? payload.offers : null;
    if (!jobs) throw new HttpError(502, 'provider_invalid_response', 'recruitee: resposta inesperada (esperado offers[]).');
    return jobs.map((job) => ({
      title: typeof job?.title === 'string' ? job.title : '',
      url: typeof job?.url === 'string' ? job.url : typeof job?.careers_url === 'string' ? job.careers_url : '',
      company: typeof job?.company_name === 'string' ? job.company_name : String(entry?.company ?? ''),
      location: [job?.city, job?.country].filter(Boolean).join(', '),
      description: '',
      easyApply: null,
    })).filter((job) => job.title && job.url);
  },

  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `Recruitee não expõe API pública de candidatura — o envio exige o site da empresa. Use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};