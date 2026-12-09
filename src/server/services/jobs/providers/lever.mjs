/**
 * Lever provider — API pública de postings.
 * GET https://api.lever.co/v0/postings/{company}?mode=json
 * (documentação pública do Lever; usada por integrações open-source)
 *
 * Sem Playwright (regra de ouro 0.1.41).
 */
import { HttpError } from '../../../middleware/errors.mjs';
import { assertProviderUrl, fetchProviderJson, htmlToPlainText } from './_http.mjs';

export const LEVER_HOSTS = ['api.lever.co', 'api.eu.lever.co'];

/** Aceita URL completa (jobs.lever.co/{slug}) ou o slug puro. */
export function resolvePostingsUrl(entry) {
  const raw = typeof entry?.url === 'string' ? entry.url.trim() : '';
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (parsed.hostname.endsWith('lever.co')) {
        const slug = parsed.pathname.split('/').filter(Boolean)[0];
        if (slug) return assertProviderUrl(`https://api.${parsed.hostname.startsWith('api.eu') ? 'eu.' : ''}lever.co/v0/postings/${slug}?mode=json`, LEVER_HOSTS);
      }
      if (raw.includes('/v0/postings/')) return assertProviderUrl(raw.includes('mode=json') ? raw : `${raw}${raw.includes('?') ? '&' : '?'}mode=json`, LEVER_HOSTS);
    } catch {
      return null;
    }
  }
  const slug = typeof entry?.company === 'string' ? entry.company.trim() : '';
  if (!slug) return null;
  return `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`;
}

export default {
  id: 'lever',

  detect(entry) {
    const url = resolvePostingsUrl(entry);
    return url ? { url } : null;
  },

  async fetch(entry) {
    const url = resolvePostingsUrl(entry);
    if (!url) throw new HttpError(400, 'company_required', 'lever: informe a URL do board (ex.: https://jobs.lever.co/stripe) ou o nome da empresa.');
    const payload = await fetchProviderJson(url, { allowedHosts: LEVER_HOSTS, timeoutMs: 30_000 });
    // mode=json devolve um array de postings; envelope diferente = erro claro.
    if (!Array.isArray(payload)) {
      throw new HttpError(502, 'provider_invalid_response', 'lever: resposta inesperada (esperado array de postings)');
    }
    return payload
      .map((job) => ({
        title: typeof job?.text === 'string' ? job.text.trim() : '',
        url: typeof job?.hostedUrl === 'string' ? job.hostedUrl : '',
        company: typeof entry?.company === 'string' && entry.company.trim() ? entry.company.trim() : new URL(url).pathname.split('/')[3] ?? '',
        location: typeof job?.categories?.location === 'string' ? job.categories.location : '',
        description: htmlToPlainText(job?.descriptionPlain || job?.description, 4000),
        postedAt: typeof job?.createdAt === 'number' ? new Date(job.createdAt).toISOString() : null,
        easyApply: true,
      }))
      .filter((job) => job.title && job.url);
  },

  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `Lever não expõe API pública de candidatura — o envio exige o formulário da empresa. Use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};