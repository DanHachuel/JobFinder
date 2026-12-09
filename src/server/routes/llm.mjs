/**
 * JobFinder — rotas de provedores LLM (0.1.44).
 *
 *   GET  /api/llm/models?provider=<id>&apiKey=<chave>  -> { models: string[] }
 *   POST /api/llm/test { provider, apiKey, model }     -> { ok, error?, durationMs? }
 *
 * Regras de segurança/produto:
 *   - a chave NUNCA é persistida por estas rotas: ela vem da query/body e
 *     vive só na memória da requisição;
 *   - listar modelos sem chave devolve os modelos CONHECIDOS do provedor
 *     (a UI precisa popular o dropdown antes de o usuário digitar a chave);
 *   - o teste faz uma chamada mínima real ("Responda OK") no provedor
 *     escolhido — nada é simulado.
 */
import { Router } from 'express';

import { asyncRoute, badRequest } from '../middleware/errors.mjs';
import { listModels, providerChat, resolveSettings, providerOptions } from '../services/llm/providers.mjs';

export function llmRoutes(ctx) {
  const { logger } = ctx;
  const router = Router();

  /** Provedores suportados (a UI monta os dropdowns daqui). */
  router.get(
    '/llm/providers',
    asyncRoute((req, res) => {
      res.json({ providers: providerOptions() });
    })
  );

  /** IDs dos modelos de um provedor (chave em memória, nunca salva). */
  router.get(
    '/llm/models',
    asyncRoute(async (req, res) => {
      const provider = String(req.query.provider ?? '');
      const apiKey = String(req.query.apiKey ?? '');
      if (!provider) throw badRequest('provider é obrigatório (ex.: openai, nvidia, google).');
      const models = await listModels(provider, apiKey);
      logger?.info('llm', 'modelos listados', { provider, count: models.length, usedKey: Boolean(apiKey) });
      res.json({ provider, models });
    })
  );

  /** Teste de conexão: chamada mínima real no provedor/modelo informados. */
  router.post(
    '/llm/test',
    asyncRoute(async (req, res) => {
      const { provider, apiKey, model } = req.body ?? {};
      if (!provider) throw badRequest('provider é obrigatório.');
      const settings = resolveSettings({ provider, apiKey, model });
      const startedAt = Date.now();
      try {
        const result = await providerChat(settings, {
          system: 'Responda de forma extremamente curta.',
          prompt: 'Responda OK',
        });
        const durationMs = Date.now() - startedAt;
        logger.info('llm', 'teste de conexão ok', { provider, model: settings.model, durationMs });
        res.json({ ok: true, provider, model: settings.model, durationMs, sample: (result.text ?? '').slice(0, 80) });
      } catch (err) {
        const durationMs = Date.now() - startedAt;
        logger.warn('llm', 'teste de conexão falhou', { provider, model: settings.model, message: err?.message });
        res.json({ ok: false, provider, model: settings.model, durationMs, error: err?.message ?? String(err) });
      }
    })
  );

  return router;
}