/**
 * iCIMS provider — busca via POST no endpoint público do portal.
 * POST https://careers-{slug}.icims.com/search?in_iframe=1  (form-urlencoded)
 *   corpo: searchTerm={keywords}
 * (o host respondeu 405 em GET — a busca do iCIMS é POST; formato conhecido
 * do ecossistema)
 * Sem Playwright (regra de ouro).
 */
import { HttpError } from '../../../../middleware/errors.mjs';
import { assertProviderUrl, decodeEntities, fetchProviderText, PROVIDER_USER_AGENT } from '../_http.mjs';

export const ICIMS_HOSTS = ['icims.com'];

/** URL da busca: entry.url explícita ou careers-{slug}.icims.com/search. */
export function resolveSearchUrl(entry) {
  const raw = typeof entry?.url === 'string' ? entry.url.trim() : '';
  if (raw) return assertProviderUrl(raw.includes('/search') ? raw : `${raw.replace(/\/$/, '')}/search`, ICIMS_HOSTS);
  const slug = typeof entry?.company === 'string' ? entry.company.trim() : '';
  if (!slug) return null;
  return `https://careers-${encodeURIComponent(slug)}.icims.com/search`;
}

/** Parse do HTML do iCIMS: títulos/links em .title a[href^="/jobs/"] ou data-*. */
export function parseIcsmsHtml(html, baseUrl, company) {
  const jobs = [];
  const re = /<a\b[^>]*href="([^"]+)"[^>]*class="[^"]*(?:title|jobTitle)[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = re.exec(html)) !== null) {
    const href = match[1];
    const title = stripTagsLocal(match[2]);
    if (!title || !/\/job|\/careers?[ /]/i.test(href)) continue;
    try {
      jobs.push({ title, url: new URL(href, baseUrl).toString(), company, location: '', description: '', easyApply: null });
    } catch { /* href inválido */ }
  }
  return jobs.slice(0, 25);
}

function stripTagsLocal(value) {
  return decodeEntities(String(value ?? '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

export default {
  id: 'icims',
  hosts: ICIMS_HOSTS,

  detect(entry) {
    const url = resolveSearchUrl(entry);
    return url ? { url } : null;
  },

  async fetch(entry) {
    const url = resolveSearchUrl(entry);
    if (!url) throw new HttpError(400, 'company_required', 'icims: informe a empresa (slug) ou a URL do portal.');
    const company = String(entry?.company ?? '');
    const body = `searchTerm=${encodeURIComponent(String(entry?.searchText ?? ''))}`;
    assertProviderUrl(url, ICIMS_HOSTS);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25_000);
    try {
      const res = await fetch(`${url}?in_iframe=1`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'text/html',
          'user-agent': PROVIDER_USER_AGENT,
        },
        body,
        signal: controller.signal,
        redirect: 'follow',
      });
      if (res.status === 429) return { jobs: [], requiresJs: false };
      if (!res.ok) throw new HttpError(502, `provider_http_${res.status}`, `icims: respondeu HTTP ${res.status}.`);
      const html = await res.text();
      const jobs = parseIcsmsHtml(html, url, company);
      return jobs.length ? { jobs } : { jobs: [], requiresJs: true };
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(502, 'provider_unreachable', `icims: não foi possível conectar (${err?.message ?? err}).`);
    } finally {
      clearTimeout(timer);
    }
  },

  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `iCIMS não expõe API pública de candidatura — o envio exige o portal da empresa. Use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};