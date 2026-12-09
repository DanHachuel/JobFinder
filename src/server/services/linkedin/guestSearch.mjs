/**
 * JobFinder — busca PÚBLICA de vagas no LinkedIn (guest, sem conta).
 *
 * Regra de negócio (0.1.39): buscar vagas é ação PÚBLICA. O usuário não
 * precisa de cookies/API para buscar e visualizar — o login só é exigido
 * para CANDIDATURAS (Easy Apply), convites e DMs (easyApply.mjs /
 * requireLiveLinkedInClient).
 *
 * Implementação: Playwright anônimo (sem cookies) na URL pública de vagas
 * do LinkedIn. Nada é inventado:
 *   - authwall/login -> HttpError 503 `guest_blocked` (mensagem amigável)
 *   - página pública sem cards -> lista vazia (busca honesta sem resultado)
 *   - navegador indisponível -> HttpError 503 `service_unavailable`
 *
 * A fixture determinística (JOBFINDER_LINKEDIN_GUEST_MOCK=1) existe apenas
 * para os testes de contrato — mesmo padrão dos scrapers dos portais
 * (JOBFINDER_PORTALS_MOCK): o contrato devolvido é o mesmo da execução real.
 */
import { HttpError } from '../../middleware/errors.mjs';

const PUBLIC_SEARCH_URL = 'https://www.linkedin.com/jobs/search';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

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
 * Monta a URL pública de busca. O país selecionado no dropdown vai no
 * parâmetro `location` da query string (o LinkedIn aceita o nome do país).
 * `country` tem prioridade; `location` (texto livre) segue aceito para
 * retrocompatibilidade. Keywords vazios não poluem a URL.
 */
export function buildGuestSearchUrl(filters = {}) {
  const url = new URL(PUBLIC_SEARCH_URL);
  const keywords = String(filters.title ?? filters.keywords ?? '').trim();
  const location = String(filters.country ?? filters.location ?? '').trim();
  if (keywords) url.searchParams.set('keywords', keywords);
  if (location) url.searchParams.set('location', location);
  return url.toString();
}

/** Busca pública de vagas (sem cookies): devolve vagas reais ou falha clara. */
export async function searchJobsGuest(filters = {}) {
  if (process.env.JOBFINDER_LINKEDIN_GUEST_MOCK === '1') {
    return guestMockJobs(filters);
  }

  const chromium = await loadPlaywright();
  const browser = await chromium.launch({
    headless: true,
    args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'],
  });
  const context = await browser.newContext({
    locale: 'pt-BR',
    userAgent: USER_AGENT,
    viewport: { width: 1366, height: 900 },
  });
  const page = await context.newPage();
  try {
    await page.goto(buildGuestSearchUrl(filters), { waitUntil: 'domcontentloaded', timeout: 45_000 });

    // Authwall/login: a busca pública foi barrada — erro claro, nada inventado.
    if (/linkedin\.com\/(?:[a-z-]+\/)?(?:login|authwall|uas)/i.test(page.url())) {
      throw new HttpError(
        503,
        'guest_blocked',
        'O LinkedIn pediu autenticação para esta busca pública. Conecte sua conta em Integrações para buscar com a sessão.'
      );
    }

    const cards = await page.$$eval('.base-card', (nodes) =>
      nodes.map((node) => {
        const text = (selector) => node.querySelector(selector)?.textContent?.trim() ?? null;
        return {
          jobId: node.querySelector('a.base-card__full-link')?.getAttribute('href')?.match(/\/jobs\/view\/(\d+)/)?.[1] ?? null,
          title: text('.base-search-card__title'),
          company: text('.base-search-card__subtitle'),
          location: text('.job-search-card__location'),
          listedAt: node.querySelector('time')?.getAttribute('datetime') ?? null,
          url: node.querySelector('a.base-card__full-link')?.getAttribute('href') ?? null,
        };
      })
    );

    if (cards.length === 0) {
      // Sem cards e sem authwall detectada: a página pode ter mudado. Confirma
      // pelo conteúdo antes de devolver vazio (nunca inventa vagas).
      const html = await page.content();
      if (/authwall|login|Entrar|Sign in/i.test(html)) {
        throw new HttpError(
          503,
          'guest_blocked',
          'O LinkedIn pediu autenticação para esta busca pública. Conecte sua conta em Integrações para buscar com a sessão.'
        );
      }
      return [];
    }

    return cards
      .filter((card) => card.title && card.url)
      .map((card) => ({
        jobId: card.jobId ?? card.url,
        title: card.title,
        company: card.company,
        location: card.location,
        listedAt: card.listedAt,
        easyApply: null,
        url: new URL(card.url, PUBLIC_SEARCH_URL).toString(),
        description: '',
      }));
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

/** Playwright carregado sob demanda (falha -> erro claro, nunca simulação). */
async function loadPlaywright() {
  try {
    const { chromium } = await import('playwright');
    return chromium;
  } catch {
    throw new HttpError(
      503,
      'service_unavailable',
      'O navegador de automação não está disponível no momento. Feche e abra o JobFinder para preparar o ambiente.'
    );
  }
}