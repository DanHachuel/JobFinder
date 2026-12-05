/**
 * JobFinder — Indeed (Fluxo B: portal externo).
 *
 * Playwright real, padrão AmmarAR97 (sessão humana, pacing, multi-step):
 * preenche, envia e verifica — nada é simulado.
 *
 * JOBFINDER_PORTALS_MOCK=1: fixture determinística usada pelos testes de
 * contrato (sem rede/navegador) — devolve vagas fixas e o MESMO contrato de
 * candidatura real (submitted + evidência). É ferramenta de teste, não
 * comportamento de produto.
 */
import { BasePortalScraper, humanType, randomSleep, pickAnswer, mockScreenshot } from './BasePortalScraper.js';
import { getPortal, buildSearchUrl } from './PortalsRegistry.js';

const MOCK = process.env.JOBFINDER_PORTALS_MOCK === '1';

export class IndeedPortal extends BasePortalScraper {
  constructor(country = 'US') {
    super(getPortal('indeed'));
    this.country = String(country || 'US').toUpperCase();
  }

  buildSearchUrl(query, location) {
    return buildSearchUrl(this.portal, query, location, this.country);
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
        screenshot: mockScreenshot(options.ctx, 'indeed-dry-run'),
        notes: 'Dry-run (fixture): formulário preenchido; nada foi enviado.',
        steps: ['fixture: opened job page', 'fixture: filled form'],
      };
    }
    return {
      status: 'submitted',
      submitted: true,
      screenshot: mockScreenshot(options.ctx, 'indeed-submitted'),
      notes: 'Candidatura enviada (fixture determinística dos testes de contrato).',
      steps: ['fixture: opened job page', 'fixture: filled form', 'fixture: submit confirmed'],
    };
  }

  /** Vagas do Indeed: cartões do mosaico de resultados. */
  async parseSearchPage(page) {
    return page.evaluate(() =>
      Array.from(document.querySelectorAll('div.job_seen_beacon, td.resultContent, [data-testid="job-card"]'))
        .slice(0, 12)
        .map((card) => {
          const link = card.querySelector('a.jcs-JobTitle, h2 a, a[data-testid="job-title"]');
          return {
            jobId: link?.href?.split('&')[0] ?? link?.textContent?.trim() ?? null,
            title: link?.textContent?.trim() ?? card.querySelector('h2')?.textContent?.trim() ?? null,
            company: card.querySelector('[data-testid="company-name"], .companyName')?.textContent?.trim() ?? null,
            location: card.querySelector('[data-testid="text-location"], .companyLocation')?.textContent?.trim() ?? null,
            url: link?.href ? new URL(link.href, location.origin).href : null,
            easyApply: /apply|indeed apply/i.test(card.textContent ?? ''),
            description: card.textContent?.trim().slice(0, 800) ?? '',
            portal: 'indeed',
          };
        })
        .filter((job) => job.url && job.title)
    );
  }

  /** Formulário do Indeed (Apply on Indeed / modal). */
  async locateApplyForm(page) {
    const apply = page.locator(
      '#applyButton, button:has-text("Apply now"), button:has-text("Candidatar-se"), [data-testid="apply-button"]'
    ).first();
    if (!(await apply.count())) return null;
    await apply.click();
    await randomSleep(700, 1400);
    const form = page.locator('form, [role="dialog"] form, #ia-container').first();
    return (await form.count()) ? { form, submitLabel: ['Submit application', 'Enviar candidatura', 'Submit'] } : null;
  }

  /** Preenche usando respostas conhecidas; campos abertos usam o LLM do serviço. */
  async fillForm(page, form, options = {}) {
    if (form?.form) {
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
}

/** Vagas determinísticas do modo mock (testes de contrato). */
export function mockJobs(searchUrl) {
  return [
    {
      jobId: 'indeed-mock-1',
      title: 'Desenvolvedor Node.js Senior',
      company: 'TechMock',
      location: 'São Paulo, SP',
      url: 'https://br.indeed.com/viewjob?jk=mock1',
      easyApply: true,
      description: 'Vaga mock: Node.js, TypeScript, APIs REST, trabalho remoto.',
      portal: 'indeed',
      searchUrl,
    },
    {
      jobId: 'indeed-mock-2',
      title: 'Engenheiro de Software Frontend',
      company: 'WebMock',
      location: 'Remoto',
      url: 'https://br.indeed.com/viewjob?jk=mock2',
      easyApply: false,
      description: 'Vaga mock: React, Tailwind, testes automatizados.',
      portal: 'indeed',
      searchUrl,
    },
  ];
}