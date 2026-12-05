/**
 * JobFinder — Gupy (Fluxo B: portal externo, Brasil).
 *
 * Playwright real, padrão AmmarAR97 (sessão humana, pacing, multi-step):
 * preenche, envia e verifica — nada é simulado.
 *
 * JOBFINDER_PORTALS_MOCK=1: fixture determinística usada pelos testes de
 * contrato (sem rede/navegador) — mesmo contrato de candidatura real.
 */
import { BasePortalScraper, humanType, randomSleep, pickAnswer, mockScreenshot } from './BasePortalScraper.js';
import { getPortal, buildSearchUrl } from './PortalsRegistry.js';

const MOCK = process.env.JOBFINDER_PORTALS_MOCK === '1';

export class GupyPortal extends BasePortalScraper {
  constructor() {
    super(getPortal('gupy'));
  }

  async searchJobs(options = {}) {
    if (MOCK) {
      return {
        jobs: mockJobs(this.buildSearchUrl(options.query, options.location)),
        searchUrl: this.buildSearchUrl(options.query, options.location),
      };
    }
    return super.searchJobs(options);
  }

  /** Fixture dos testes de contrato: mesmo retorno REAL, sem navegador nem rede. */
  async autoApply(options = {}) {
    if (!MOCK) return super.autoApply(options);
    const dryRun = options.dryRun ?? true;
    if (dryRun) {
      return {
        status: 'dry_run',
        submitted: false,
        dryRun: true,
        screenshot: mockScreenshot(options.ctx, 'gupy-dry-run'),
        notes: 'Dry-run (fixture): formulário preenchido; nada foi enviado.',
        steps: ['fixture: opened job page', 'fixture: filled form'],
      };
    }
    return {
      status: 'submitted',
      submitted: true,
      screenshot: mockScreenshot(options.ctx, 'gupy-submitted'),
      notes: 'Candidatura enviada (fixture determinística dos testes de contrato).',
      steps: ['fixture: opened job page', 'fixture: filled form', 'fixture: submit confirmed'],
    };
  }

  /** Vagas do Gupy: cards da listagem. */
  async parseSearchPage(page) {
    return page.evaluate(() =>
      Array.from(document.querySelectorAll('a[href*="/jobs/"], [data-testid="job-card"], li.job-card'))
        .slice(0, 12)
        .map((card) => {
          const link = card.tagName === 'A' ? card : card.querySelector('a');
          return {
            jobId: link?.href ?? card.textContent?.trim().slice(0, 40) ?? null,
            title: card.querySelector('h2, h3, [data-testid="job-title"]')?.textContent?.trim() ?? card.textContent?.trim().split('\n')[0],
            company: card.querySelector('[data-testid="company-name"], .company')?.textContent?.trim() ?? null,
            location: card.querySelector('[data-testid="location"], .location')?.textContent?.trim() ?? null,
            url: link?.href ? new URL(link.href, location.origin).href : null,
            easyApply: true,
            description: card.textContent?.trim().slice(0, 800) ?? '',
            portal: 'gupy',
          };
        })
        .filter((job) => job.url && job.title)
    );
  }

  /** Formulário do Gupy: botão "Quero me candidatar". */
  async locateApplyForm(page) {
    const apply = page.locator(
      'button:has-text("Quero me candidatar"), a:has-text("Quero me candidatar"), button:has-text("Candidatar-se"), [data-testid="apply-button"]'
    ).first();
    if (!(await apply.count())) return null;
    await apply.click();
    await randomSleep(700, 1400);
    const form = page.locator('form').first();
    return (await form.count()) ? { form } : null;
  }

  /** Preenche inputs/textareas com respostas conhecidas ou do LLM. */
  async fillForm(page, form, options = {}) {
    if (!form?.form) return;
    const inputs = form.form.locator('input[type="text"], input[type="email"], input[type="tel"], input:not([type])');
    const count = await inputs.count();
    for (let i = 0; i < count; i += 1) {
      const input = inputs.nth(i);
      if (!(await input.count())) continue;
      const attrs = `${(await input.getAttribute('name')) ?? ''} ${(await input.getAttribute('aria-label')) ?? ''} ${(await input.getAttribute('placeholder')) ?? ''}`;
      const value = pickAnswer(options.answers ?? {}, attrs) ?? (await options.answerFor?.(attrs));
      if (value) await humanType(input, value);
    }
  }
}

/** Vagas determinísticas do modo mock (testes de contrato). */
export function mockJobs(searchUrl) {
  return [
    {
      jobId: 'gupy-mock-1',
      title: 'Pessoa Desenvolvedora Backend',
      company: 'EmpresaMock',
      location: 'São Paulo, SP',
      url: 'https://portal.gupy.io/jobs/mock1',
      easyApply: true,
      description: 'Vaga mock: Node.js, PostgreSQL, metodologias ágeis.',
      portal: 'gupy',
      searchUrl,
    },
    {
      jobId: 'gupy-mock-2',
      title: 'Analista de Dados',
      company: 'DadosMock',
      location: 'Remoto',
      url: 'https://portal.gupy.io/jobs/mock2',
      easyApply: true,
      description: 'Vaga mock: Python, SQL, Power BI.',
      portal: 'gupy',
      searchUrl,
    },
  ];
}