/**
 * Greenhouse provider — API pública do job board.
 * GET https://boards-api.greenhouse.io/v1/boards/{board_token}/jobs
 * (docs: https://developers.greenhouse.io/job-board.html)
 *
 * detect: entry.url/entry.api já é a URL da API, ou careers_url compatível.
 * Sem Playwright (regra de ouro 0.1.41: HTTP/API para portais/ATSs).
 */
import { HttpError } from '../../../middleware/errors.mjs';
import { assertProviderUrl, fetchProviderJson, htmlToPlainText, requireArrayField } from './_http.mjs';

export const GREENHOUSE_HOSTS = ['boards-api.greenhouse.io'];

/** Aceita URL completa do board ou o token puro (slug da empresa). */
export function resolveBoardUrl(entry) {
  const raw = typeof entry?.url === 'string' ? entry.url.trim() : '';
  if (raw) {
    try {
      return assertProviderUrl(raw.includes('/v1/boards/') ? raw : `https://boards-api.greenhouse.io/v1/boards/${slugFromUrl(raw)}/jobs`, GREENHOUSE_HOSTS);
    } catch {
      return null;
    }
  }
  const token = typeof entry?.company === 'string' ? entry.company.trim() : '';
  if (!token) return null;
  return `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/jobs`;
}

/** Slug do board a partir de qualquer URL Greenhouse (boards/job-boards/embed). */
export function slugFromUrl(url) {
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const embedFor = parsed.searchParams.get('for');
    if (segments[0] === 'embed' && embedFor) return embedFor;
    return segments[0] ?? '';
  } catch {
    return '';
  }
}

export default {
  id: 'greenhouse',

  detect(entry) {
    const url = resolveBoardUrl(entry);
    return url ? { url } : null;
  },

  async fetch(entry) {
    const url = resolveBoardUrl(entry);
    if (!url) throw new HttpError(400, 'company_required', 'greenhouse: informe a URL do board (ex.: https://boards.greenhouse.io/stripe) ou o nome da empresa.');
    // content=true embute a descrição de cada vaga (um request só).
    const withContent = new URL(url);
    withContent.searchParams.set('content', 'true');
    const payload = await fetchProviderJson(withContent.href, { allowedHosts: GREENHOUSE_HOSTS, timeoutMs: 30_000 });
    const jobs = requireArrayField(payload, 'jobs', 'greenhouse');
    return jobs
      .map((job) => ({
        title: typeof job?.title === 'string' ? job.title.trim() : '',
        url: typeof job?.absolute_url === 'string' ? job.absolute_url : '',
        company: typeof entry?.company === 'string' && entry.company.trim() ? entry.company.trim() : slugFromUrl(url),
        location: typeof job?.location?.name === 'string' ? job.location.name : '',
        description: htmlToPlainText(job?.content, 4000),
        postedAt: typeof job?.first_published === 'string' ? new Date(job.first_published).toISOString() : null,
        easyApply: true,
      }))
      .filter((job) => job.title && job.url);
  },

  // Candidatura: o Greenhouse não expõe endpoint público de submissão — o
  // formulário da empresa exige sessão/JS. Sinaliza intervenção honesta.
  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `Greenhouse não expõe API pública de candidatura — o envio exige o formulário da empresa. Use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};