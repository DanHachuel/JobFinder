/**
 * Workable provider — widget API pública (sem auth).
 * GET https://apply.workable.com/api/v1/widget/accounts/{account}/jobs?details=true
 *
 * Sem Playwright (regra de ouro 0.1.41).
 */
import { HttpError } from '../../../middleware/errors.mjs';
import { assertProviderUrl, fetchProviderJson, htmlToPlainText, requireArrayField } from './_http.mjs';

export const WORKABLE_HOSTS = ['apply.workable.com'];

/** Aceita URL completa (apply.workable.com/{slug} ou /api/.../accounts/{slug}) ou o slug puro. */
export function resolveAccountUrl(entry) {
  const raw = typeof entry?.url === 'string' ? entry.url.trim() : '';
  if (raw) {
    try {
      const parsed = new URL(raw);
      // URL explícita da widget API (fixture de teste ou configuração avançada).
      if (parsed.pathname.match(/\/api\/v\d+\/(?:widget\/)?accounts\//i)) {
        return assertProviderUrl(raw, WORKABLE_HOSTS);
      }
      if (parsed.hostname === 'apply.workable.com') {
        const apiMatch = parsed.pathname.match(/\/api\/v\d+\/(?:widget\/)?accounts\/([^/]+)/i);
        if (apiMatch) return assertProviderUrl(`https://apply.workable.com/api/v1/widget/accounts/${apiMatch[1]}/jobs?details=true`, WORKABLE_HOSTS);
        const slug = parsed.pathname.split('/').filter(Boolean)[0];
        if (slug && slug !== 'j') return `https://apply.workable.com/api/v1/widget/accounts/${slug}/jobs?details=true`;
      }
    } catch {
      return null;
    }
  }
  const slug = typeof entry?.company === 'string' ? entry.company.trim() : '';
  if (!slug) return null;
  return `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(slug)}/jobs?details=true`;
}

export default {
  id: 'workable',

  detect(entry) {
    const url = resolveAccountUrl(entry);
    return url ? { url } : null;
  },

  async fetch(entry) {
    const url = resolveAccountUrl(entry);
    if (!url) throw new HttpError(400, 'company_required', 'workable: informe a URL da conta (ex.: https://apply.workable.com/stripe) ou o nome da empresa.');
    const payload = await fetchProviderJson(url, {
      allowedHosts: WORKABLE_HOSTS,
      timeoutMs: 30_000,
      headers: { 'accept-language': 'en-US,en;q=0.9', referer: `https://apply.workable.com/${encodeURIComponent(String(entry?.company ?? ''))}/` },
    });
    const jobs = requireArrayField(payload, 'jobs', 'workable');
    return jobs
      .map((job) => {
        const place = [job?.city, job?.state, job?.country].filter((part) => typeof part === 'string' && part.trim());
        return {
          title: typeof job?.title === 'string' ? job.title.trim() : '',
          url: typeof job?.shortlink === 'string' ? job.shortlink : typeof job?.url === 'string' ? job.url : '',
          company: typeof entry?.company === 'string' && entry.company.trim() ? entry.company.trim() : typeof payload?.name === 'string' ? payload.name : '',
          location: place.length ? place.join(', ') : job?.telecommuting ? 'Remote' : '',
          description: htmlToPlainText(job?.description, 4000),
          postedAt: typeof job?.published_on === 'string' ? job.published_on : null,
          easyApply: true,
        };
      })
      .filter((job) => job.title && job.url);
  },

  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `Workable não expõe API pública de candidatura — o envio exige o formulário da empresa. Use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};