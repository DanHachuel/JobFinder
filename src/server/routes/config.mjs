/**
 * JobFinder — configuration routes.
 *
 * GET  /api/config   -> current config (secrets redacted)
 * PUT  /api/config   -> partial merge into config.json
 */
import { Router } from 'express';

import { asyncRoute, badRequest } from '../middleware/errors.mjs';
import { syncLiveConfig } from '../storage/configSync.mjs';

/** Hide secrets before sending anything to the browser. */
function redactConfig(config) {
  const providers = Array.isArray(config.llmProviders)
    ? config.llmProviders.map((entry) => ({
        ...entry,
        apiKey: entry?.apiKey ? '***' : '',
      }))
    : [];
  return {
    ...config,
    llmProviders: providers,
    llm: {
      ...config.llm,
      apiKey: config.llm?.apiKey ? '***' : '',
    },
    linkedin: {
      ...config.linkedin,
      officialClientId: config.linkedin?.officialClientId ? '***' : '',
      officialClientSecret: config.linkedin?.officialClientSecret ? '***' : '',
    },
  };
}

export function configRoutes({ store, logger, rateLimiter, config }) {
  const router = Router();

  router.get(
    '/config',
    asyncRoute((req, res) => {
      const config = store.read('config.json', {});
      res.json({ config: redactConfig(config), dataDir: req.app.locals.dataDir });
    })
  );

  router.put(
    '/config',
    asyncRoute(async (req, res) => {
      const patch = req.body?.config ?? req.body;
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        throw badRequest('Body must be a JSON object with the fields to update');
      }
      if (patch.port !== undefined && (!Number.isInteger(patch.port) || patch.port < 1 || patch.port > 65535)) {
        throw badRequest('port must be an integer between 1 and 65535');
      }
      if (patch.limits) {
        for (const key of ['invitationsPerWeek', 'dmsPerDay', 'applicationsPerDay', 'dmIntervalMinutes']) {
          const value = patch.limits[key];
          if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
            throw badRequest(`limits.${key} must be a non-negative integer`);
          }
        }
      }
      if (patch.llm && patch.llm.provider) {
        const allowed = ['openai', 'anthropic', 'deepseek'];
        if (!allowed.includes(patch.llm.provider)) {
          throw badRequest(`llm.provider must be one of ${allowed.join(', ')}`);
        }
      }
      // Cascata LLM (0.1.44): lista ordenada de provedores.
      if (patch.llmProviders !== undefined) {
        if (!Array.isArray(patch.llmProviders)) {
          throw badRequest('llmProviders deve ser uma lista de provedores.');
        }
        for (const entry of patch.llmProviders) {
          if (!entry || typeof entry !== 'object') {
            throw badRequest('cada item de llmProviders deve ser um objeto { provider, apiKey, model, priority }.');
          }
          if (!entry.provider || typeof entry.provider !== 'string') {
            throw badRequest('llmProviders[].provider é obrigatório.');
          }
        }
      }
      if (patch.linkedin && patch.linkedin.authMode) {
        const allowed = ['official', 'cookie'];
        if (!allowed.includes(patch.linkedin.authMode)) {
          throw badRequest(`linkedin.authMode must be one of ${allowed.join(', ')}`);
        }
      }
      // Cascata LLM: a UI devolve a chave como '***' (ou vazia) quando o usuário
      // não a redigitou — NUNCA isso pode sobrescrever a chave salva.
      const llmProviders = Array.isArray(patch.llmProviders)
        ? patch.llmProviders.map((entry, index) => {
            const prior = (Array.isArray(store.read('config.json', {}).llmProviders) ? store.read('config.json', {}).llmProviders : [])
              .find((e) => e?.provider === entry.provider) ?? null;
            const apiKey = entry.apiKey && entry.apiKey !== '***' ? String(entry.apiKey) : (prior?.apiKey ?? '');
            return { ...entry, apiKey, priority: index + 1 };
          })
        : undefined;

      await store.update('config.json', (current) => ({
        ...current,
        ...deepMerge(current, patch),
        ...(llmProviders ? { llmProviders } : {}),
      }));
      const updated = syncLiveConfig(store, config);
      rateLimiter.setConfig(updated);
      req.app.locals.config = config;
      logger.info('config', 'configuration updated', { keys: Object.keys(patch) });
      res.json({ config: redactConfig(updated) });
    })
  );

  return router;
}

/** Shallow merge for nested objects (llm, linkedin, limits, outreach). */
function deepMerge(current, patch) {
  const out = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && current[key] && typeof current[key] === 'object') {
      out[key] = { ...current[key], ...value };
    } else {
      out[key] = value;
    }
  }
  return out;
}
