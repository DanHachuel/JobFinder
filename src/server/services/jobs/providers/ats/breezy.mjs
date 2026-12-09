/**
 * Breezy HR provider — feed JSON público do board.
 * GET https://{slug}.breezy.hr/json
 * (formato documentado pelo Breezy; 404 = empresa sem board nesse ATS)
 * Sem Playwright (regra de ouro).
 */
import { HttpError } from '../../../../middleware/errors.mjs';
import { assertProviderUrl, fetchProviderJson } from '../_http.mjs';

export const BREEZY_HOSTS = ['breezy.hr'];

/** URL da API: entry.url explícita ou https://{slug}.breezy.hr/json. */
export function resolveJsonUrl(entry) {
  const raw = typeof entry?.url === 'string' ? entry.url.trim() : '';
  if (raw) {
    if (raw.endsWith('/json')) return assertProviderUrl(raw, BREEZY_HOSTS);
    try {
      const parsed = new URL(raw);
      if (parsed.hostname.endsWith('breezy.hr')) {
        const slug = parsed.hostname.replace(/\.breezy\.hr$/, '');
        if (slug && slug !== 'www') return `https://${slug}.breezy.hr/json`;
      }
    } catch { /* cai para o slug */ }
  }
  const slug = typeof entry?.company === 'string' ? entry.company.trim() : '';
  if (!slug) return null;
  return `https://${encodeURIComponent(slug)}.breezy.hr/json`;
}

export default {
  id: 'breezy',
  hosts: BREEZY_HOSTS,

  detect(entry) {
    const url = resolveJsonUrl(entry);
    return url ? { url } : null;
  },

  async fetch(entry) {
    const url = resolveJsonUrl(entry);
    if (!url) throw new HttpError(400, 'company_required', 'breezy: informe a empresa (slug) ou a URL do board.');
    const payload = await fetchProviderJson(url, { allowedHosts: BREEZY_HOSTS, timeoutMs: 25_000 });
    const jobs = Array.isArray(payload) ? payload : null;
    if (!jobs) throw new HttpError(502, 'provider_invalid_response', 'breezy: resposta inesperada (esperado array de vagas).');
    return jobs.map((job) => ({
      title: typeof job?.name === 'string' ? job.name : '',
      url: typeof job?.url === 'string' ? job.url : '',
      company: typeof job?.company?.name === 'string' ? job.company.name : String(entry?.company ?? ''),
      location: [job?.location?.city, job?.location?.state, job?.location?.country].filter(Boolean).join(', '),
      description: '',
      easyApply: null,
    })).filter((job) => job.title && job.url);
  },

  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `Breezy não expõe API pública de candidatura — o envio exige o site da empresa. Use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};