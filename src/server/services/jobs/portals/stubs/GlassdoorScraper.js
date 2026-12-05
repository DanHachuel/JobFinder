/**
 * Glassdoor — STUB do Portal Connector Engine (FLUXO B).
 *
 * TODO(Fase 4+): implementar parseSearchPage(page) e locateApplyForm(page)
 * estendendo a BasePortalScraper. Entrada de catálogo: https://www.glassdoor.com
 * (região global, país *, locale en-US).
 *
 * Enquanto for stub, o portal aparece na UI como "em breve" e a busca o
 * ignora — nunca quebra a busca dos portais implementados.
 */
import { BasePortalScraper } from '../BasePortalScraper.js';

export class GlassdoorScraper extends BasePortalScraper {
  /** @returns {Promise<Array<object>>} vagas da página de resultados */
  async parseSearchPage() {
    throw new Error('glassdoor: scraper não implementado (stub)');
  }

  /** @returns {Promise<{ locator: object, submitLabels: string[] } | null>} */
  async locateApplyForm() {
    throw new Error('glassdoor: candidatura não implementada (stub)');
  }
}
