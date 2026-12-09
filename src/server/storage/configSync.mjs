/**
 * JobFinder — live config synchronization.
 *
 * The server context keeps ONE config object (ctx.config) that every
 * service reads at request time (posting, outreach, jobs, LinkedIn
 * facade). The JSON store, however, replaces the cached object on every
 * write — so without this helper a `PUT /api/config` would leave the
 * services looking at a stale snapshot (e.g. changing the daily limits
 * would not change the runtime behavior until a restart).
 *
 * `syncLiveConfig` copies the freshly persisted values into the live
 * object, keeping every reference in sync.
 */

/** Read config.json from the store. */
export function readLiveConfig(store, fallback = {}) {
  return store.read('config.json', fallback);
}

/** Provedores LLM suportados (a CLI/UI só oferecem estes). */
const SUPPORTED_PROVIDERS = ['openai', 'anthropic', 'deepseek'];

/** Defaults aplicados ao migrar um provedor extinto (ex.: ollama). */
const LEGACY_PROVIDER_DEFAULTS = {
  ollama: { provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' },
};

/**
 * Migração de provedor LLM extinto (a "ollama" foi removida do produto:
 * o LLM agora é sempre via API — OpenAI, DeepSeek ou Anthropic, com a chave
 * configurada na tela). Sem isso um config.json antigo ficaria com um
 * provedor inválido e nenhuma chamada de LLM funcionaria.
 *
 * Idempotente; só escreve quando há algo a migrar.
 * @returns the (possibly migrated) config object
 */
export function migrateLegacyProvider(store, fallback = {}) {
  const current = store.read('config.json', fallback) ?? {};
  const provider = current?.llm?.provider;
  if (!provider || SUPPORTED_PROVIDERS.includes(provider)) return current;
  const preset = LEGACY_PROVIDER_DEFAULTS[provider] ?? LEGACY_PROVIDER_DEFAULTS.ollama;
  const next = {
    ...current,
    llm: {
      ...preset,
      ...(current.llm ?? {}),
      provider: preset.provider,
    },
  };
  store.write('config.json', next);
  return next;
}

/**
 * Migração da chave `dryRun` (modo de simulação, extinto na 0.1.36): um
 * config.json escrito por versão anterior ainda carrega a chave. Ela é
 * removida na leitura para que nenhum dado antigo reacenda o modo extinto.
 *
 * Idempotente; só escreve quando há algo a remover.
 * @returns the (possibly migrated) config object
 */
export function stripLegacyDryRun(store, fallback = {}) {
  const current = store.read('config.json', fallback) ?? {};
  if (!('dryRun' in current)) return current;
  const { dryRun: _removed, ...next } = current;
  store.write('config.json', next);
  return next;
}

/**
 * Migração do formato antigo de LLM (0.1.44): o config tinha UM provedor
 * (`llm: { provider, apiKey, model, ... }`). Ele passa a ser o PRIMEIRO item
 * da cascata (`llmProviders[0]`), preservando chave/modelo — o usuário não
 * perde configuração e ganha o failover sem reconfigurar nada.
 *
 * Idempotente; só escreve quando há algo a migrar.
 * @returns the (possibly migrated) config object
 */
export function migrateLegacyLlmProviders(store, fallback = {}) {
  const current = store.read('config.json', fallback) ?? {};
  const legacy = current?.llm;
  if (!legacy?.provider || !legacy?.apiKey) return current;
  const existing = Array.isArray(current?.llmProviders) ? current.llmProviders : [];
  const entry = {
    provider: String(legacy.provider),
    apiKey: String(legacy.apiKey),
    model: legacy.model ? String(legacy.model) : '',
    baseUrl: legacy.baseUrl ? String(legacy.baseUrl) : '',
    temperature: Number.isFinite(legacy.temperature) ? legacy.temperature : undefined,
    maxTokens: Number.isFinite(legacy.maxTokens) ? legacy.maxTokens : undefined,
    priority: 1,
  };
  // Não duplica: se já existe um item equivalente, apenas normaliza.
  const list = existing.length
    ? existing
    : [entry];
  const next = { ...current, llmProviders: list.map((item, index) => ({ ...item, priority: Number(item?.priority) > 0 ? Number(item.priority) : index + 1 })) };
  store.write('config.json', next);
  return next;
}

/**
 * Merge the persisted config into the live context object in place.
 *
 * The cache is invalidated first: in the worker process the API is an
 * external writer (the user changed limits/credentials in the UI), so a
 * cached read would keep the worker on a stale value until a restart. This
 * is the documented "external writer" case of atomic-write-guard.
 *
 * A chave extinta `dryRun` (modo de simulação, removido na 0.1.36) é
 * removida do config.json na leitura (stripLegacyDryRun), para que dados
 * de versões anteriores não carreguem o modo extinto.
 *
 * @returns the fresh config object
 */
export function syncLiveConfig(store, liveConfig) {
  store.invalidate('config.json');
  let latest = readLiveConfig(store, {});
  const provider = latest?.llm?.provider;
  if (provider && !SUPPORTED_PROVIDERS.includes(provider)) {
    latest = migrateLegacyProvider(store, {});
  }
  // Cascata LLM (0.1.44): config antigo com provedor único vira llmProviders[0].
  if (latest?.llm?.apiKey && !Array.isArray(latest?.llmProviders)) {
    latest = migrateLegacyLlmProviders(store, {});
  }
  if ('dryRun' in latest) {
    latest = stripLegacyDryRun(store, {});
  }
  if (liveConfig && typeof liveConfig === 'object') {
    Object.assign(liveConfig, latest);
  }
  return latest;
}
