/**
 * Generic HTTP provider — portais sem API pública (Glassdoor, Monster,
 * Wellfound, Hired, Dice, Catho, Stepstone...).
 *
 * Estratégia honesta: GET na URL de busca do portal e parse do HTML
 * servidor-side. Sem markup de vagas no HTML (JS/anti-bot), devolve
 * `{ jobs: [], requiresJs: true }` — sinaliza a limitação em vez de fingir
 * resultado. NUNCA usa Playwright (regra de ouro 0.1.41).
 *
 * Parse 1: JSON-LD (schema.org JobPosting) — vários portais publicam.
 * Parse 2: heurística mínima de <a> cujo href/texto pareçam link de vaga.
 */
import { HttpError } from '../../../middleware/errors.mjs';
import { decodeEntities, fetchProviderText, htmlToPlainText } from './_http.mjs';

/**
 * Bloqueia hosts privados/metadados (SSRF). Exceção: o host do servidor
 * fixture de testes (JOBFINDER_PROVIDER_TEST_HOST).
 */
function isPrivateHost(hostname) {
  const host = hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (host === '169.254.169.254') return true;
  const v4 = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const [, a, b] = v4.map(Number);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
  }
  return host.includes(':');
}

/** Extrai blocos JSON-LD do HTML. */
function jsonLdBlocks(html) {
  const blocks = [];
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = re.exec(html)) !== null) blocks.push(match[1]);
  return blocks;
}

function normalizeJsonLdJobs(blocks, portalName) {
  const jobs = [];
  for (const block of blocks) {
    let data;
    try {
      data = JSON.parse(decodeEntities(block));
    } catch {
      continue;
    }
    const list = Array.isArray(data) ? data : data?.['@graph'] ? [].concat(data['@graph']) : [data];
    for (const node of list) {
      if (!node || typeof node !== 'object') continue;
      const type = String(node['@type'] ?? '');
      if (!type.includes('JobPosting')) continue;
      const title = typeof node.title === 'string' ? node.title.trim() : '';
      const url = typeof node.url === 'string' ? node.url : typeof node['@id'] === 'string' ? node['@id'] : '';
      if (!title || !url) continue;
      const org = node.hiringOrganization && typeof node.hiringOrganization === 'object' ? node.hiringOrganization.name : undefined;
      const loc = node.jobLocation && typeof node.jobLocation === 'object'
        ? [node.jobLocation.address?.addressLocality, node.jobLocation.address?.addressRegion, node.jobLocation.address?.addressCountry].filter(Boolean).join(', ')
        : typeof node.jobLocation === 'string' ? node.jobLocation : '';
      jobs.push({
        title,
        url,
        company: typeof org === 'string' ? org : portalName,
        location: loc,
        description: htmlToPlainText(node.description, 4000),
        easyApply: null,
      });
    }
  }
  return jobs;
}

/** Heurística: links <a href="/job|/vaga|/careers..."> com texto de título. */
function normalizeAnchorJobs(html, baseUrl, portalName) {
  const jobs = [];
  const re = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{4,120}?)<\/a>/gi;
  let match;
  while ((match = re.exec(html)) !== null) {
    const href = match[1];
    const text = htmlToPlainText(match[2], 120);
    if (!text) continue;
    if (!/\/job|\/vaga|\/career|\/oportunidad|\/position|\/requisition/i.test(href)) continue;
    try {
      jobs.push({
        title: text,
        url: new URL(href, baseUrl).toString(),
        company: portalName,
        location: '',
        description: '',
        easyApply: null,
      });
    } catch {
      /* href relativo inválido: ignora o card */
    }
  }
  return jobs.slice(0, 25);
}

export default {
  id: 'generic-http',

  detect(entry) {
    const url = typeof entry?.url === 'string' ? entry.url.trim() : '';
    return /^https?:\/\//.test(url) ? { url } : null;
  },

  /**
   * @returns {Promise<{ jobs: object[], requiresJs?: boolean }>}
   */
  async fetch(entry) {
    const url = typeof entry?.url === 'string' ? entry.url.trim() : '';
    if (!/^https?:\/\//.test(url)) {
      throw new HttpError(400, 'provider_bad_url', 'generic-http: entry.url deve ser a URL de busca do portal.');
    }
    const parsed = new URL(url);
    const testHost = process.env.JOBFINDER_PROVIDER_TEST_HOST;
    const isFixture = testHost && `${parsed.hostname}:${parsed.port}` === testHost;
    if (!isFixture && isPrivateHost(parsed.hostname)) {
      throw new HttpError(400, 'provider_bad_host', `generic-http: host não permitido: ${parsed.hostname}`);
    }
    let html;
    try {
      html = await fetchProviderText(url, { timeoutMs: 25_000 });
    } catch {
      return { jobs: [], requiresJs: true };
    }
    const jsonLd = normalizeJsonLdJobs(jsonLdBlocks(html), entry?.company ?? parsed.hostname);
    const jobs = jsonLd.length > 0 ? jsonLd : normalizeAnchorJobs(html, url, entry?.company ?? parsed.hostname);
    if (jobs.length === 0) return { jobs: [], requiresJs: true };
    return { jobs };
  },

  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `Portal sem API pública de candidatura — o envio exige o site da empresa. Use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};