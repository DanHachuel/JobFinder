/**
 * JobFinder — cascata de redundância LLM (failover, 0.1.44).
 *
 * REGRA DE OURO: as LLMs NUNCA são chamadas ao mesmo tempo. O motor percorre
 * a lista ordenada por `priority` e usa a PRIMEIRA que responder. Se o
 * provedor falhar (chave errada, cota, timeout, HTTP 4xx/5xx), a tentativa é
 * registrada e o próximo provedor é chamado — em série.
 *
 * Config (config.json):
 *   "llmProviders": [
 *     { "provider": "openai",  "apiKey": "...", "model": "gpt-4o",         "priority": 1 },
 *     { "provider": "nvidia",  "apiKey": "...", "model": "meta/llama3-70b", "priority": 2 },
 *     { "provider": "google",  "apiKey": "...", "model": "gemini-1.5-pro",  "priority": 3 }
 *   ]
 *
 * Migração: um config antigo com o objeto único `llm` é convertido em
 * `llmProviders[0]` por `migrateLegacyLlmProviders` (storage/configSync.mjs).
 */
import { badRequest, badGateway } from '../../middleware/errors.mjs';
import { resolveSettings, providerChat } from './providers.mjs';

/**
 * Erro lançado quando TODOS os provedores da cascata falharam.
 * `expose: true` + status 502: a mensagem com o histórico de tentativas
 * chega ao usuário em vez do "Internal server error" genérico.
 */
export class AllLLMProvidersFailed extends Error {
  constructor(attempts) {
    const reasons = attempts.map((a) => `#${a.order} ${a.provider} (${a.model}): ${a.message}`).join(' | ');
    super(`Todos os provedores de IA falharam — ${reasons}`);
    this.name = 'AllLLMProvidersFailed';
    this.status = 502;
    this.code = 'llm_all_providers_failed';
    this.expose = true;
    this.attempts = attempts;
  }
}

/**
 * Normaliza `llmProviders` do config numa lista válida e ordenada.
 * Aceita (tolerante): array, objeto único (formato legado) ou vazio.
 * @returns {Array<object>} entradas normalizadas e ordenadas por priority
 */
export function normalizeProviderList(raw) {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
  return list
    .filter((entry) => entry && typeof entry === 'object' && PROVIDER_IDS_SAFE(entry.provider))
    .map((entry, index) => ({
      provider: String(entry.provider),
      apiKey: String(entry.apiKey ?? ''),
      model: entry.model ? String(entry.model) : '',
      baseUrl: entry.baseUrl ? String(entry.baseUrl) : '',
      priority: Number.isFinite(Number(entry.priority)) && Number(entry.priority) > 0 ? Number(entry.priority) : index + 1,
      temperature: Number.isFinite(Number(entry.temperature)) ? Number(entry.temperature) : undefined,
      maxTokens: Number.isFinite(Number(entry.maxTokens)) ? Number(entry.maxTokens) : undefined,
    }))
    .sort((a, b) => a.priority - b.priority);
}

/** Provider válido? (evita depender do catálogo em runtime de teste). */
function PROVIDER_IDS_SAFE(provider) {
  return typeof provider === 'string' && provider.length > 0;
}

/**
 * Lista efetiva de provedores de UM config: `llmProviders` (formato novo,
 * cascata) ou o `llm` legado (provedor único) como prioridade 1.
 * A compatibilidade mantém qualquer consumidor antigo funcionando — a
 * migração em storage/configSync.mjs só reescreve o arquivo em disco.
 */
export function providerListFromConfig(config) {
  const list = Array.isArray(config?.llmProviders) && config.llmProviders.length
    ? config.llmProviders
    : config?.llm?.provider && config?.llm?.apiKey
      ? [config.llm]
      : [];
  return normalizeProviderList(list);
}

/** True quando há pelo menos um provedor com chave na cascata. */
export function hasUsableProvider(config) {
  return providerListFromConfig(config).some((entry) => entry.apiKey);
}

/**
 * Gera texto usando a cascata de provedores (sequencial, com failover).
 *
 * @param {object} config config.json contents
 * @param {object} options { system, prompt, timeoutMs? }
 * @returns {Promise<{ text, provider, model, attempts, durationMs }>}
 * @throws {AllLLMProvidersFailed} se todos falharem
 */
export async function generateText(config, options = {}) {
  const { system, prompt } = options;
  if (!prompt || !String(prompt).trim()) {
    throw badRequest('prompt é obrigatório para gerar texto.');
  }
  const providers = providerListFromConfig(config).filter((entry) => entry.apiKey);
  if (!providers.length) {
    throw badGateway(
      'Nenhum provedor de IA configurado',
      {
        hint: 'Configure ao menos um provedor com API key em Configurações → Provedores de IA (a lista é ordenada por prioridade; o primeiro que responde é usado).',
      }
    );
  }

  const startedAt = Date.now();
  const attempts = [];
  for (const [index, entry] of providers.entries()) {
    const order = index + 1;
    const settings = resolveSettings(entry);
    try {
      const result = await providerChat(settings, { system, prompt });
      if (attempts.length) {
        logAttempt(`[LLM Cascade] Provedor ${attempts[attempts.length - 1].provider} falhou: ${attempts[attempts.length - 1].message}. Tentando o próximo...`);
      }
      return {
        text: result.text ?? '',
        provider: settings.provider,
        model: settings.model,
        attempts: attempts.length + 1,
        durationMs: Date.now() - startedAt,
      };
    } catch (err) {
      const message = err?.message ?? String(err);
      attempts.push({ order, provider: settings.provider, model: settings.model, message });
      logAttempt(`[LLM Cascade] Provedor ${settings.provider} falhou: ${message}. Tentando o próximo...`);
    }
  }
  throw new AllLLMProvidersFailed(attempts);
}

/** Log da cascata: sempre visível no logger do servidor quando existir. */
function logAttempt(message) {
  try {
    // eslint-disable-next-line no-console
    console.log(message);
  } catch {
    /* console indisponível (stdio fechado): seguir em frente */
  }
}