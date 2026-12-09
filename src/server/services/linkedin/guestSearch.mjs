/**
 * JobFinder — busca PÚBLICA de vagas no LinkedIn (guest API via HTTP).
 *
 * Regra de negócio (0.1.39): buscar vagas é ação PÚBLICA. O usuário não
 * precisa de cookies/API para buscar e visualizar — o login só é exigido
 * para CANDIDATURAS (Easy Apply), convites e DMs (easyApply.mjs /
 * requireLiveLinkedInClient).
 *
 * Regra de ouro (0.1.44): a busca NÃO usa Playwright (exclusivo do Easy
 * Apply). A busca bate na API Guest pública do LinkedIn via HTTP puro
 * (`jobs-guest/.../seeMoreJobPostings/search`) e faz parsing do HTML
 * devolvido — muito mais rápida que renderizar a página num navegador.
 *
 * Nada é inventado:
 *   - 429 (rate limit) -> para a paginação e devolve o que já foi obtido
 *   - 403/999 (anti-bot) -> HttpError 503 `guest_blocked` (mensagem amigável)
 *   - resposta sem cards -> lista vazia (busca honesta sem resultado)
 *
 * A fixture determinística (JOBFINDER_LINKEDIN_GUEST_MOCK=1) existe apenas
 * para os testes de contrato — mesmo padrão dos scrapers dos portais
 * (JOBFINDER_PORTALS_MOCK): o contrato devolvido é o mesmo da execução real.
 */
import { HttpError } from '../../middleware/errors.mjs';

const GUEST_API_URL = 'https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search';
const PAGE_SIZE = 25;
const MAX_PAGES = 4;
const REQUEST_DELAY_MS = 1500;
const REQUEST_TIMEOUT_MS = 15_000;
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Vagas fixture dos testes de contrato (nunca usada em produção). */
export function guestMockJobs(filters = {}) {
  const keywords = String(filters.title ?? filters.keywords ?? 'vaga');
  return [
    {
      jobId: 'guest-mock-1',
      title: `Desenvolvedor Node.js (${keywords})`,
      company: 'Tech Brasil',
      location: 'São Paulo, SP',
      listedAt: new Date().toISOString(),
      easyApply: null,
      url: 'https://www.linkedin.com/jobs/view/guest-mock-1',
      description: 'Vaga pública de Node.js, TypeScript e APIs REST.',
    },
    {
      jobId: 'guest-mock-2',
      title: `Front-end React (${keywords})`,
      company: 'Produto Digital',
      location: 'Remoto',
      listedAt: new Date().toISOString(),
      easyApply: null,
      url: 'https://www.linkedin.com/jobs/view/guest-mock-2',
      description: 'Vaga pública de React, TypeScript e testes.',
    },
  ];
}

/**
 * Monta a URL da API Guest. O país selecionado no dropdown vai no parâmetro
 * `location` da query string (o LinkedIn aceita o nome do país). `country`
 * tem prioridade; `location` (texto livre) segue aceito (retrocompatibilidade).
 * JOBFINDER_GUEST_API_URL (apenas em testes) redireciona para o fixture local.
 */
export function buildGuestSearchUrl(filters = {}, start = 0) {
  const base = process.env.JOBFINDER_GUEST_API_URL || GUEST_API_URL;
  const url = new URL(base);
  const keywords = String(filters.title ?? filters.keywords ?? '').trim();
  const location = String(filters.country ?? filters.location ?? '').trim();
  url.searchParams.set('keywords', keywords);
  url.searchParams.set('location', location);
  url.searchParams.set('start', String(start));
  return url.toString();
}

/** Strip de tags + entidades básicas (parser próprio — zero dependência). */
function stripTags(html) {
  return String(html ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&/gi, '&')
    .replace(/</gi, '<')
    .replace(/>/gi, '>')
    .replace(/"/gi, '"')
    .replace(/'/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&aacute;/gi, 'á')
    .replace(/&atilde;/gi, 'ã')
    .replace(/&ccedil;/gi, 'ç')
    .replace(/&eacute;/gi, 'é')
    .replace(/&iacute;/gi, 'í')
    .replace(/&oacute;/gi, 'ó')
    .replace(/&uacute;/gi, 'ú')
    .replace(/&/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Primeiro grupo de captura que bater, já limpo. */
function firstMatch(block, re) {
  const m = re.exec(block);
  return m ? stripTags(m[1]) : '';
}

/** href de um <a class="...base-card__full-link..."> (atributo em qualquer ordem). */
function fullLinkHref(block) {
  const anchor = /<a\b[^>]*>/i.exec(block);
  if (!anchor) return '';
  const tag = anchor[0];
  if (!/base-card__full-link/.test(tag)) return '';
  const href = /href="([^"]*)"/i.exec(tag);
  return href ? stripTags(href[1]) : '';
}

/**
 * Parsing do HTML da API Guest: cada `<li data-entity-urn="urn:li:jobPosting:…">`
 * é um card de vaga. Exportado para os testes de contrato.
 */
export function parseGuestJobsHtml(html) {
  const jobs = [];
  const liRe = /<li\b([^>]*)>([\s\S]*?)<\/li>/gi;
  let match;
  while ((match = liRe.exec(html)) !== null) {
    const attrs = match[1] ?? '';
    const block = match[2] ?? '';
    const urn = /data-entity-urn="urn:li:jobPosting:(\d+)"/i.exec(attrs);
    if (!urn) continue;
    const title = firstMatch(block, /<h3\b[^>]*class="[^"]*base-search-card__title[^"]*"[^>]*>([\s\S]*?)<\/h3>/i);
    const company = firstMatch(block, /<h4\b[^>]*class="[^"]*base-search-card__subtitle[^"]*"[^>]*>([\s\S]*?)<\/h4>/i);
    const location = firstMatch(block, /<span\b[^>]*class="[^"]*job-search-card__location[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
    const rawUrl = fullLinkHref(block);
    const listedAt = (/<time\b[^>]*datetime="([^"]*)"/i.exec(block) ?? [])[1] ?? null;
    if (!title || !rawUrl) continue;
    let url;
    try {
      url = new URL(rawUrl, GUEST_API_URL).toString();
    } catch {
      continue;
    }
    jobs.push({
      id: urn[1],
      title,
      company,
      location,
      listedAt,
      url,
    });
  }
  return jobs;
}

/**
 * GET de uma página da API Guest (25 vagas). Sem Playwright.
 * @returns {Promise<{ jobs: object[], rateLimited: boolean }>}
 */
export async function fetchGuestJobs(filters = {}, start = 0) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(buildGuestSearchUrl(filters, start), {
      headers: {
        'user-agent': USER_AGENT,
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'pt-BR,pt;q=0.9,en;q=0.8',
      },
      signal: controller.signal,
      redirect: 'follow',
    });
  } catch (err) {
    throw new HttpError(502, 'guest_unreachable', `Não foi possível consultar o LinkedIn (${err?.message ?? err}). Verifique sua conexão e tente novamente.`);
  } finally {
    clearTimeout(timer);
  }

  if (res.status === 429) {
    // Rate limit: não insiste — quem chama devolve o que já tem.
    return { jobs: [], rateLimited: true };
  }
  if (res.status === 403 || res.status === 999) {
    throw new HttpError(
      503,
      'guest_blocked',
      'O LinkedIn bloqueou esta consulta pública (anti-bot). Aguarde alguns minutos e tente novamente; conectar sua conta em Integrações não é necessário para buscar.'
    );
  }
  if (!res.ok) {
    throw new HttpError(502, `guest_http_${res.status}`, `O LinkedIn respondeu HTTP ${res.status} na busca pública.`);
  }
  const html = await res.text();
  return { jobs: parseGuestJobsHtml(html), rateLimited: false };
}

/**
 * Busca pública completa com paginação controlada (até 4 páginas = 100 vagas),
 * delay de 1,5 s entre requisições e parada imediata em 429.
 */
export async function searchGuestJobsPaginated(filters = {}) {
  const jobs = [];
  let start = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const { jobs: pageJobs, rateLimited } = await fetchGuestJobs(filters, start);
    if (rateLimited) break;
    if (pageJobs.length === 0) break;
    jobs.push(...pageJobs);
    if (pageJobs.length < PAGE_SIZE) break;
    start += PAGE_SIZE;
    if (page < MAX_PAGES - 1) await wait(REQUEST_DELAY_MS);
  }
  return jobs;
}

/** Busca pública de vagas (sem cookies): devolve vagas reais ou falha clara. */
export async function searchJobsGuest(filters = {}) {
  if (process.env.JOBFINDER_LINKEDIN_GUEST_MOCK === '1') {
    return guestMockJobs(filters);
  }
  const raw = await searchGuestJobsPaginated(filters);
  return raw.map((job) => ({
    jobId: job.id,
    title: job.title,
    company: job.company,
    location: job.location,
    listedAt: job.listedAt,
    easyApply: null,
    url: job.url,
    description: '',
  }));
}