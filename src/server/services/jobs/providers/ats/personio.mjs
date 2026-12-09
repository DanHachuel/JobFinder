/**
 * Personio provider — parsing HTML SSR da página de vagas.
 * GET https://{slug}.personio.de/ (a lista de vagas é servidor-renderizada;
 * o XML legado respondeu 401/404 — nada de endpoint inventado aqui)
 * Sem Playwright (regra de ouro): sem markup -> requiresJs.
 */
import { HttpError } from '../../../../middleware/errors.mjs';
import { assertProviderUrl, decodeEntities, fetchProviderText, htmlToPlainText } from '../_http.mjs';

export const PERSONIO_HOSTS = ['personio.de', 'personio.com'];

/** URL da página de vagas: entry.url explícita ou https://{slug}.personio.de/. */
export function resolveBoardUrl(entry) {
  const raw = typeof entry?.url === 'string' ? entry.url.trim() : '';
  if (raw && /^https?:\/\//.test(raw)) return raw;
  const slug = typeof entry?.company === 'string' ? entry.company.trim() : '';
  if (!slug) return null;
  return `https://${encodeURIComponent(slug)}.personio.de/`;
}

function stripTagsLocal(value) {
  return htmlToPlainText(value, 200);
}

/**
 * Parse do HTML do Personio: links <a href="/job/...">Title</a>
 * (a página SSR traz a lista; sem matches -> requiresJs honesto).
 */
export function parsePersonioHtml(html, baseUrl, company) {
  const jobs = [];
  const re = /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]{4,180}?)<\/a>/gi;
  let match;
  while ((match = re.exec(html)) !== null) {
    const href = match[1];
    const title = stripTagsLocal(match[2]);
    if (!title || !/\/job\//i.test(href)) continue;
    try {
      jobs.push({
        title: decodeEntities(title),
        url: new URL(href, baseUrl).toString(),
        company,
        location: '',
        description: '',
        easyApply: null,
      });
    } catch { /* href inválido */ }
  }
  return jobs.slice(0, 25);
}

export default {
  id: 'personio',
  hosts: PERSONIO_HOSTS,

  detect(entry) {
    const url = resolveBoardUrl(entry);
    return url ? { url } : null;
  },

  async fetch(entry) {
    const url = resolveBoardUrl(entry);
    if (!url) throw new HttpError(400, 'company_required', 'personio: informe a empresa (slug) ou a URL do board.');
    assertProviderUrl(url, PERSONIO_HOSTS);
    const company = String(entry?.company ?? '');
    let html;
    try {
      html = await fetchProviderText(url, { allowedHosts: PERSONIO_HOSTS, timeoutMs: 25_000 });
    } catch {
      return { jobs: [], requiresJs: true };
    }
    const jobs = parsePersonioHtml(html, url, company);
    return jobs.length ? { jobs } : { jobs: [], requiresJs: true };
  },

  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `Personio não expõe API pública de candidatura — o envio exige o portal da empresa. Use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};