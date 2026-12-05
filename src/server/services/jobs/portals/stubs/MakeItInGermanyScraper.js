/**
 * make-it-in-germany — STUB do Portal Connector Engine (FLUXO B).
 *
 * TODO(Fase 4+): implementar parseSearchPage(page) e locateApplyForm(page)
 * estendendo a BasePortalScraper. Entrada de catálogo: https://www.make-it-in-germany.com
 * (região alemanha, país DE, locale en-DE).
 *
 * Enquanto for stub, o portal aparece na UI como "em breve" e a busca o
 * ignora — nunca quebra a busca dos portais implementados.
 */
import { BasePortalScraper } from '../BasePortalScraper.js';

export class MakeItInGermanyScraper extends BasePortalScraper {
  /** @returns {Promise<Array<object>>} vagas da página de resultados */
  async parseSearchPage() {
    throw new Error('make-it-in-germany: scraper não implementado (stub)');
  }

  /** @returns {Promise<{ locator: object, submitLabels: string[] } | null>} */
  async locateApplyForm() {
    throw new Error('make-it-in-germany: candidatura não implementada (stub)');
  }
}
