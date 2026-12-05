/**
 * Seek — STUB do Portal Connector Engine (FLUXO B).
 *
 * TODO(Fase 4+): implementar parseSearchPage(page) e locateApplyForm(page)
 * estendendo a BasePortalScraper. Entrada de catálogo: https://www.seek.com.au
 * (região oceania, país AU, locale en-AU).
 *
 * Enquanto for stub, o portal aparece na UI como "em breve" e a busca o
 * ignora — nunca quebra a busca dos portais implementados.
 */
import { BasePortalScraper } from '../BasePortalScraper.js';

export class SeekScraper extends BasePortalScraper {
  /** @returns {Promise<Array<object>>} vagas da página de resultados */
  async parseSearchPage() {
    throw new Error('seek: scraper não implementado (stub)');
  }

  /** @returns {Promise<{ locator: object, submitLabels: string[] } | null>} */
  async locateApplyForm() {
    throw new Error('seek: candidatura não implementada (stub)');
  }
}
