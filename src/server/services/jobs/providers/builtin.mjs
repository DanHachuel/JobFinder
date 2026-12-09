/**
 * BuiltIn provider — extração do JSON __NEXT_DATA__ do HTML servidor-renderizado.
 * GET https://builtin.com/jobs?search={keywords}
 * (confirmado HTTP 200 HTML). Sem Playwright: sem dados SSR -> requiresJs.
 */
import { HttpError } from '../../../middleware/errors.mjs';
import { fetchProviderText } from './_http.mjs';

export const BUILTIN_HOSTS = ['builtin.com'];

/** Extrai window.__NEXT_DATA__ do HTML e devolve as vagas dele. */
export function parseBuiltinHtml(html) {
  const m = /<script[^>]+id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (!m) return [];
  let data;
  try {
    data = JSON.parse(m[1]);
  } catch {
    return [];
  }
  // O caminho exato varia entre páginas; a busca é ampla e defensiva.
  const found = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object' || found.length >= 50) return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (typeof node.id !== 'undefined' && typeof node.title === 'string' && (typeof node.company_name === 'string' || typeof node.company === 'string')) {
      found.push({
        title: node.title,
        url: typeof node.canonical_url === 'string' ? node.canonical_url : typeof node.url === 'string' ? node.url : '',
        company: node.company_name ?? node.company ?? 'BuiltIn',
        location: typeof node.location === 'string' ? node.location : '',
        description: typeof node.description === 'string' ? node.description.slice(0, 4000) : '',
        easyApply: null,
      });
      return;
    }
    Object.values(node).forEach(walk);
  };
  walk(data);
  return found.filter((job) => job.title && job.url);
}

export default {
  id: 'builtin',
  hosts: BUILTIN_HOSTS,

  detect(entry) {
    const url = typeof entry?.url === 'string' && entry.url.includes('builtin.com') ? entry.url : null;
    return url ? { url } : null;
  },

  async fetch(entry) {
    // entry.url explícita (fixture/config avançada) sempre vence.
    const base = typeof entry?.url === 'string' && /builtin\.com\/jobs/.test(entry.url)
      ? entry.url
      : typeof entry?.url === 'string' && /^https?:\/\//.test(entry.url)
        ? entry.url
        : 'https://builtin.com/jobs';
    const url = new URL(base);
    const keywords = String(entry?.company ?? '').trim();
    if (keywords) url.searchParams.set('search', keywords);
    let html;
    try {
      html = await fetchProviderText(url.toString(), { allowedHosts: BUILTIN_HOSTS, timeoutMs: 25_000 });
    } catch {
      return { jobs: [], requiresJs: true };
    }
    const jobs = parseBuiltinHtml(html);
    return jobs.length ? { jobs } : { jobs: [], requiresJs: true };
  },

  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `BuiltIn não expõe API pública de candidatura — use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};