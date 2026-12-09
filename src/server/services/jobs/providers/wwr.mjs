/**
 * We Work Remotely provider — RSS feed público.
 * GET https://weworkremotely.com/remote-jobs.rss
 * (confirmado HTTP 200 RSS). Sem Playwright.
 */
import { HttpError } from '../../../middleware/errors.mjs';
import { decodeEntities, fetchProviderText } from './_http.mjs';

export const WWR_HOSTS = ['weworkremotely.com'];

/** Parse do RSS: cada <item> tem <title>, <link>, <description> (HTML). */
export function parseWwrRss(xml) {
  const items = [];
  const re = /<item>([\s\S]*?)<\/item>/gi;
  let match;
  while ((match = re.exec(xml)) !== null) {
    const block = match[1];
    const tag = (name) => {
      const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i').exec(block);
      return m ? decodeEntities(m[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim()) : '';
    };
    const title = tag('title');
    const url = tag('link');
    if (!title || !url) continue;
    // "Empresa: Título" — separa quando houver os dois pontos.
    const [maybeCompany, ...rest] = title.split(': ');
    items.push({
      title: rest.length ? rest.join(': ') : title,
      company: rest.length ? maybeCompany : 'We Work Remotely',
      url,
      location: 'Remote',
      description: tag('description').slice(0, 4000),
      easyApply: true,
    });
  }
  return items.slice(0, 50);
}

export default {
  id: 'wwr',
  hosts: WWR_HOSTS,

  detect(entry) {
    const url = typeof entry?.url === 'string' && entry.url.includes('weworkremotely.com') ? entry.url : null;
    return url ? { url } : null;
  },

  async fetch(entry) {
    // entry.url explícita (fixture/config avançada) sempre vence; a allowlist
    // do helper garante o host em produção.
    const url = typeof entry?.url === 'string' && /^https?:\/\//.test(entry.url) && entry.url.endsWith('.rss')
      ? entry.url
      : 'https://weworkremotely.com/remote-jobs.rss';
    const xml = await fetchProviderText(url, { allowedHosts: WWR_HOSTS, timeoutMs: 25_000 });
    const jobs = parseWwrRss(xml);
    if (jobs.length === 0) throw new HttpError(502, 'provider_invalid_response', 'wwr: RSS sem itens parseáveis.');
    return jobs;
  },

  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `We Work Remotely não expõe API pública de candidatura — use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};