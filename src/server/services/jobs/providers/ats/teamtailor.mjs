/**
 * Teamtailor provider — feed JSON público do board.
 * GET https://{company}.teamtailor.com/jobs.json
 * (formato documentado pelo Teamtailor; 404 = empresa sem board nesse ATS)
 * Sem Playwright (regra de ouro).
 */
import { HttpError } from '../../../../middleware/errors.mjs';
import { assertProviderUrl, fetchProviderJson } from '../_http.mjs';

export const TEAMTAILOR_HOSTS = ['teamtailor.com'];

/** URL da API: entry.url explícita ou https://{slug}.teamtailor.com/jobs.json. */
export function resolveJobsUrl(entry) {
  const raw = typeof entry?.url === 'string' ? entry.url.trim() : '';
  if (raw) {
    if (raw.includes('jobs.json')) return assertProviderUrl(raw, TEAMTAILOR_HOSTS);
    try {
      const parsed = new URL(raw);
      if (parsed.hostname.endsWith('teamtailor.com')) {
        const slug = parsed.hostname.replace(/\.teamtailor\.com$/, '');
        if (slug && slug !== 'www' && slug !== 'jobs') return `https://${slug}.teamtailor.com/jobs.json`;
      }
    } catch { /* cai para o slug */ }
  }
  const slug = typeof entry?.company === 'string' ? entry.company.trim() : '';
  if (!slug) return null;
  return `https://${encodeURIComponent(slug)}.teamtailor.com/jobs.json`;
}

export default {
  id: 'teamtailor',
  hosts: TEAMTAILOR_HOSTS,

  detect(entry) {
    const url = resolveJobsUrl(entry);
    return url ? { url } : null;
  },

  async fetch(entry) {
    const url = resolveJobsUrl(entry);
    if (!url) throw new HttpError(400, 'company_required', 'teamtailor: informe a empresa (slug) ou a URL do board.');
    const payload = await fetchProviderJson(url, { allowedHosts: TEAMTAILOR_HOSTS, timeoutMs: 25_000 });
    const jobs = Array.isArray(payload?.jobs) ? payload.jobs : null;
    if (!jobs) throw new HttpError(502, 'provider_invalid_response', 'teamtailor: resposta inesperada (esperado jobs[]).');
    return jobs.map((job) => ({
      title: typeof job?.title === 'string' ? job.title : '',
      url: typeof job?.url === 'string' ? job.url : typeof job?.apply_url === 'string' ? job.apply_url : '',
      company: String(entry?.company ?? ''),
      location: [job?.city, job?.region, job?.country].filter(Boolean).join(', '),
      description: typeof job?.intro === 'string' ? job.intro.slice(0, 4000) : '',
      easyApply: null,
    })).filter((job) => job.title && job.url);
  },

  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `Teamtailor não expõe API pública de candidatura — o envio exige o site da empresa. Use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};