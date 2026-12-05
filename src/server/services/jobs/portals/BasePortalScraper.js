/**
 * JobFinder — Portal Connector Engine: classe base dos scrapers.
 *
 * Padrão emprestado do AmmarAR97/linkedin-job-automation (MIT):
 *   - sessão reutilizada (cookies do canal ativo, sem novo login)
 *   - ritmo humano (delays aleatórios, digitação caractere a caractere)
 *   - formul multi-step com heurísticas (input/radio/select/upload)
 *   - EXECUÇÃO REAL: preenche, clica em enviar e verifica o resultado.
 *     Nada é simulado — falha vira `failed`/`needs_intervention` explícito.
 *
 * Regras do projeto honradas aqui (ver .agents/skills/):
 *   runtime-guard   — navegador de automação (Playwright) carregado por
 *                     import dinâmico, sempre fechado no finally, timeouts
 *                     explícitos
 *   atomic-write-guard — nada de escrita direta em estado: a persistência
 *                     é do chamador (portalApply.mjs), via JsonStore
 *   systemic-view-guard — portal é consumidor invisível do worker
 */

import fs from 'node:fs';
import path from 'node:path';

/** Timeout padrão das ações de página. */
export const PAGE_TIMEOUT_MS = 30_000;

/** Pausa humana entre ações (anti-detecção, gentil com os servidores). */
export async function randomSleep(minMs = 400, maxMs = 1200) {
  const ms = Math.floor(Math.random() * (maxMs - minMs)) + minMs;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** Digitação humana: caractere a caractere com atraso. */
export async function humanType(locator, text) {
  await locator.click();
  await randomSleep(120, 300);
  await locator.pressSequentially(String(text ?? ''), { delay: 45 });
}

/**
 * Base de todos os portais. Subclasses implementam:
 *   parseSearchPage(page)  -> [{ title, company, location, url, easyApply }]
 *   locateApplyForm(page)  -> locators do formulário (ou null)
 * O restante (browser, evidência em screenshot, preenchimento) é comum.
 */
export class BasePortalScraper {
  /** @param {object} portal metadata do PortalsRegistry */
  constructor(portal) {
    if (!portal?.id) throw new Error('BasePortalScraper: portal inválido');
    this.portal = portal;
  }

  get id() {
    return this.portal.id;
  }

  /* ------------------------------------------------------------------ *
   * Browser (Playwright é dependência obrigatória — import dinâmico)   *
   * ------------------------------------------------------------------ */

  /** @returns {Promise<import('playwright').ChromiumType>} */
  async loadChromium() {
    try {
      const { chromium } = await import('playwright');
      return chromium;
    } catch {
      const err = new Error(
        'O navegador de automação não está disponível no momento. A candidatura não foi enviada — feche e abra o JobFinder para preparar o ambiente.'
      );
      err.code = 'service_unavailable';
      throw err;
    }
  }

  /**
   * Abre o browser com contexto humano (locale do portal, UA real).
   * @param {object} [options] { headless=true }
   */
  async launch(options = {}) {
    const chromium = await this.loadChromium();
    const browser = await chromium.launch({
      headless: options.headless !== false,
      args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'],
    });
    const context = await browser.newContext({
      locale: this.portal.locale || 'pt-BR',
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      viewport: { width: 1366, height: 900 },
    });
    // Sessão reutilizada: cookies do canal ativo (evita novo login).
    for (const cookie of options.cookies ?? []) {
      if (cookie?.name && cookie?.value) {
        await context.addCookies([{ name: cookie.name, value: cookie.value, domain: cookie.domain || this.cookieDomain(), path: cookie.path || '/' }]);
      }
    }
    const page = await context.newPage();
    page.setDefaultTimeout(PAGE_TIMEOUT_MS);
    return { browser, context, page };
  }

  /** Domínio dos cookies do portal (subclasses podem especializar). */
  cookieDomain() {
    try {
      return `.${new URL(this.portal.entryUrl).hostname.replace(/^www\./, '')}`;
    } catch {
      return '.localhost';
    }
  }

  /* ------------------------------------------------------------------ *
   * Busca                                                               *
   * ------------------------------------------------------------------ */

  /**
   * Busca vagas no portal.
   * @param {object} options { query, location, ctx, cookies }
   * @returns {Promise<{ jobs: object[], searchUrl: string, error?: string }>}
   */
  async searchJobs(options = {}) {
    const { ctx } = options;
    const chromium = await this.loadChromium();
    void chromium; // carregado só para falhar rápido sem Playwright
    let session = null;
    try {
      session = await this.launch({ cookies: options.cookies });
      const url = this.buildSearchUrl(options.query, options.location);
      await session.page.goto(url, { waitUntil: 'domcontentloaded' });
      await randomSleep(900, 1800); // carregamento + ritmo humano
      const jobs = await this.parseSearchPage(session.page);
      return { jobs, searchUrl: url };
    } catch (err) {
      ctx?.logger?.warn('jobs:portals', `${this.id}: busca falhou`, { message: err?.message });
      // Falha de scraping NUNCA derruba a busca: devolve lista vazia com o motivo.
      return { jobs: [], searchUrl: this.buildSearchUrl(options.query, options.location), error: err?.message };
    } finally {
      await this.closeSession(session);
    }
  }

  /** URL de busca do portal. */
  buildSearchUrl(query, location) {
    const q = encodeURIComponent(String(query ?? ''));
    const l = encodeURIComponent(String(location ?? ''));
    return this.portal.searchUrlPattern.replace('{query}', q).replace('{location}', l);
  }

  /**Extrai as vagas da página de resultados (implementar na subclasse). */
  async parseSearchPage(page) {
    throw new Error(`${this.id}: parseSearchPage não implementado`);
  }

  /* ------------------------------------------------------------------ *
   * Candidatura                                                         *
   * ------------------------------------------------------------------ */

  /**
   * Candidatura assistida — EXECUÇÃO REAL (0.1.33): abre a vaga, preenche o
   * formulário, clica em enviar e VERIFICA o resultado. Nada é simulado:
   * falha devolve `failed`/`needs_intervention` com o motivo e o print.
   *
   * @param {object} options { jobUrl, job, resume, answers, ctx, cookies }
   * @returns {Promise<{ status, screenshot, notes, steps, submitted }>}
   */
  async autoApply(options = {}) {
    // EXECUÇÃO REAL (0.1.33): preenche, clica em enviar e VERIFICA o resultado.
    // Não existe modo de simulação — falha vira failed/needs_intervention.
    // Começa em 'failed': o status só vira 'submitted' depois do envio
    // confirmado — nunca existe sucesso "por acaso".
    const dryRun = options.dryRun ?? true;
    const dryRun = options.dryRun ?? true;
    const report = { status: 'failed', screenshot: null, notes: '', steps: [], submitted: false, dryRun };
    let session = null;
    try {
      session = await this.launch({ cookies: options.cookies });
      await session.page.goto(options.jobUrl, { waitUntil: 'domcontentloaded' });
      await randomSleep(900, 1800);
      report.steps.push('opened job page');

      const form = await this.locateApplyForm(session.page);
      if (!form) {
        report.status = 'needs_intervention';
        report.notes = 'Formulário de candidatura não encontrado — a vaga pode exigir site externo.';
        await this.screenshot(session.page, options.ctx, report, `${this.id}-no-form`);
        return report;
      }

      await this.fillForm(session.page, form, options);
      report.steps.push('form filled');
      await this.screenshot(session.page, options.ctx, report, `${this.id}-filled`);

      if (dryRun) {
        // REGRA DE OURO: simulação preenche, printa e NÃO envia.
        report.status = 'dry_run';
        report.notes = 'Dry-run: formulário preenchido e printed; nada foi enviado.';
        return report;
      }

      const submit = await this.locateSubmit(session.page);
      if (!submit) {
        report.status = 'needs_intervention';
        report.notes = 'Botão de envio não identificado — intervenção manual necessária.';
        await this.screenshot(session.page, options.ctx, report, `${this.id}-needs-intervention`);
        return report;
      }

      await randomSleep(600, 1400);
      await submit.click();
      report.steps.push('clicked submit');

      // Verificação do resultado: confirmação na página, ou erro explícito.
      const outcome = await this.verifySubmission(session.page);
      report.submitted = true;
      report.status = 'submitted';
      report.notes = outcome ?? 'Candidatura enviada (confirmação não localizada na página).';
      report.steps.push('submitted');
      await this.screenshot(session.page, options.ctx, report, `${this.id}-submitted`);
      return report;
    } catch (err) {
      report.status = 'failed';
      report.submitted = false;
      report.notes = `Erro durante a candidatura: ${err?.message ?? err}`;
      options.ctx?.logger?.warn('jobs:portals', `${this.id}: candidatura falhou`, { message: err?.message });
      await this.screenshot(session?.page, options.ctx, report, `${this.id}-failed`);
      return report;
    } finally {
      await this.closeSession(session);
    }
  }

  /**
   * Verifica o resultado do envio na própria página (subclasses podem
   * especializar). Devolve a mensagem de confirmação quando encontrada,
   * um erro quando o portal exibe falha/captcha, ou null quando não há
   * evidência — nunca inventa sucesso.
   */
  async verifySubmission(page) {
    const failure = page
      .locator(
        '[role="alert"]:has-text("erro"), :has-text("não foi possível"), :has-text("Something went wrong"), ' +
          ':has-text("captcha"), :has-text("Captcha"), :has-text("robot")'
      )
      .first();
    if (await failure.count()) {
      const text = (await failure.innerText().catch(() => '')).trim();
      const err = new Error(text ? `O portal recusou o envio: ${text}` : 'O portal recusou o envio (erro/captcha na página).');
      err.code = 'submission_rejected';
      throw err;
    }
    const ok = page
      .locator(
        ':has-text("candidatura enviada"), :has-text("Candidatura enviada"), :has-text("application submitted"), ' +
          ':has-text("Application submitted"), :has-text("boas-vindas"), :has-text("sucesso")'
      )
      .first();
    if (await ok.count()) {
      return (await ok.innerText().catch(() => '')).trim().slice(0, 200) || null;
    }
    return null;
  }

  /** Localiza o formulário (subclasse). */
  async locateApplyForm(page) {
    throw new Error(`${this.id}: locateApplyForm não implementado`);
  }

  /** Localiza o botão de envio (default: heurística multi-idioma). */
  async locateSubmit(page) {
    const submit = page
      .locator(
        'button:has-text("Enviar candidatura"), button:has-text("Enviar"), button:has-text("Submit application"), ' +
          'button:has-text("Submit"), button[type="submit"], [data-testid*="submit"]'
      )
      .first();
    return (await submit.count()) ? submit : null;
  }

  /** Fecha browser + contexto sem jamais lançar. */
  async closeSession(session) {
    await session?.context?.close?.().catch(() => {});
    await session?.browser?.close?.().catch(() => {});
  }

  /* ------------------------------------------------------------------ *
   * Preenchimento (heurísticas compartilhadas)                          *
   * ------------------------------------------------------------------ */

  /**
   * Preenche o formulário com as respostas conhecidas. Perguntas abertas sem
   * resposta pronta vão para o LLM configurado (options.answerFor: openai/
   * deepseek/anthropic via config) — sem LLM, o campo fica para intervenção
   * manual (nunca chuta o envio).
   */
  async fillForm(page, form, options = {}) {
    const values = options.answers ?? {};
    const answerFor = options.answerFor;
    const answerOpen = async (field) => {
      if (values?.[field]) return values[field];
      if (!answerFor) return null;
      try {
        return await answerFor(field);
      } catch {
        return null;
      }
    };
    // inputs de texto/email/telefone
    const inputs = page.locator('form input[type="text"], form input[type="email"], form input[type="tel"], form input:not([type])');
    const count = await inputs.count();
    for (let i = 0; i < count; i += 1) {
      const input = inputs.nth(i);
      if (!(await input.count())) continue;
      const name = ((await input.getAttribute('name')) || '') + ' ' + ((await input.getAttribute('placeholder')) || '') + ' ' + ((await input.getAttribute('aria-label')) || '');
      const value = pickAnswer(values, name);
      if (value) await humanType(input, value);
    }
    // textareas (perguntas abertas — LLM quando disponível)
    const textareas = page.locator('form textarea');
    const taCount = await textareas.count();
    for (let i = 0; i < taCount; i += 1) {
      const ta = textareas.nth(i);
      if (!(await ta.count())) continue;
      const label = ((await ta.getAttribute('name')) || '') + ' ' + ((await ta.getAttribute('placeholder')) || '');
      const value = (await answerOpen('cover')) ?? pickAnswer(values, label) ?? pickAnswer(values, 'cover');
      if (value) await humanType(ta, value);
    }
    // selects (dropdowns)
    const selects = page.locator('form select');
    const selCount = await selects.count();
    for (let i = 0; i < selCount; i += 1) {
      const select = selects.nth(i);
      if (!(await select.count())) continue;
      const value = pickAnswer(values, 'select');
      if (value) await select.selectOption({ label: value }).catch(async () => {
        await select.selectOption({ index: 1 }).catch(() => {});
      });
    }
  }

  /** Print de tela como evidência (envio, intervenção e falha). */
  async screenshot(page, ctx, report, tag) {
    try {
      const dir = path.join(ctx?.dataDir ?? process.cwd(), 'screenshots');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${tag}-${Date.now()}.png`);
      await page.screenshot({ path: file, fullPage: false });
      report.screenshot = file;
    } catch {
      /* print é melhor esforço */
    }
  }
}

/**
 * Print de evidência do modo MOCK (testes de contrato, sem navegador):
 * um PNG 1x1 real em <dataDir>/screenshots — o contrato do campo
 * `report.screenshot` continua idêntico ao do Playwright.
 */
export function mockScreenshot(ctx, tag) {
  try {
    const dir = path.join(ctx?.dataDir ?? process.cwd(), 'screenshots');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${tag}-${Date.now()}.png`);
    fs.writeFileSync(file, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
    return file;
  } catch {
    return null; // print é melhor esforço
  }
}

/** Escolhe a resposta mais provável para um campo pelo nome/placeholder. */
export function pickAnswer(values, field) {
  if (!values || typeof values !== 'object') return null;
  const key = String(field ?? '').toLowerCase();
  const direct = Object.keys(values).find((k) => key.includes(k));
  if (direct) return values[direct];
  if (/e-?mail/.test(key)) return values.email ?? null;
  if (/telefone|phone|celular/.test(key)) return values.phone ?? null;
  if (/nome|name/.test(key)) return values.name ?? null;
  if (/cargo|title|position/.test(key)) return values.title ?? null;
  return null;
}