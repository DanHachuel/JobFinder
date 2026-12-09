/**
 * JobFinder — catálogo de provedores LLM (0.1.44).
 *
 * Fonte única dos provedores suportados. Cada entrada define:
 *   label    — nome exibido na UI
 *   baseUrl  — endpoint base (OpenAI-compatible usado por NVIDIA/DeepSeek)
 *   model    — modelo padrão
 *   kind     — 'openai' (chat completions) | 'anthropic' (Messages API)
 *              | 'google' (REST própria generateContent)
 *
 * A chave de API NUNCA é persistida por este módulo: ele recebe a chave por
 * chamada (listagem de modelos e teste de conexão) ou do config.json
 * (geração de texto via cascade).
 *
 * Novos provedores: acrescentar uma linha em PROVIDER_DEFAULTS — a UI, o
 * cascade e as rotas passam a oferecê-lo automaticamente.
 */

/** Modelos conhecidos por provedor (fallback quando a listagem falha). */
const KNOWN_MODELS = {
  openai: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'gpt-4.1', 'o4-mini'],
  deepseek: ['deepseek-chat', 'deepseek-reasoner'],
  anthropic: ['claude-sonnet-4-5', 'claude-opus-4-1', 'claude-haiku-4-5'],
  nvidia: [
    'meta/llama-3.1-70b-instruct',
    'meta/llama-3.1-8b-instruct',
    'mistralai/mixtral-8x7b-instruct-v0.1',
    'nvidia/llama-3.1-nemotron-70b-instruct',
  ],
  google: ['gemini-1.5-pro', 'gemini-1.5-flash', 'gemini-2.0-flash', 'gemini-2.5-pro'],
};

export const PROVIDER_DEFAULTS = {
  openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', kind: 'openai' },
  deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', kind: 'openai' },
  anthropic: { label: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-5', kind: 'anthropic' },
  // NVIDIA NIM — catálogo de modelos da NVIDIA, compatível com OpenAI.
  nvidia: { label: 'NVIDIA (NIM)', baseUrl: 'https://integrate.api.nvidia.com/v1', model: 'meta/llama-3.1-70b-instruct', kind: 'openai' },
  // Google Gemini — API REST própria (generateContent).
  google: { label: 'Google (Gemini)', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-1.5-pro', kind: 'google' },
};

/** Provedor padrão quando nada está configurado. */
export const DEFAULT_PROVIDER = 'openai';

/** Ordem de exibição na UI. */
export const PROVIDER_IDS = ['openai', 'anthropic', 'deepseek', 'nvidia', 'google'];

/** Lista para a UI: [{ provider, label, model }]. */
export function providerOptions() {
  return PROVIDER_IDS.map((id) => ({ provider: id, label: PROVIDER_DEFAULTS[id].label, model: PROVIDER_DEFAULTS[id].model }));
}

/** Normaliza uma entrada de config (provedor + chave) para settings completos. */
export function resolveSettings(entry = {}) {
  const provider = PROVIDER_DEFAULTS[entry.provider] ? entry.provider : DEFAULT_PROVIDER;
  const defaults = PROVIDER_DEFAULTS[provider];
  return {
    provider,
    label: defaults.label,
    kind: defaults.kind,
    baseUrl: String(entry.baseUrl || defaults.baseUrl).replace(/\/+$/, ''),
    model: entry.model || defaults.model,
    apiKey: entry.apiKey || '',
    temperature: Number.isFinite(entry.temperature) ? entry.temperature : 0.7,
    maxTokens: Number.isFinite(entry.maxTokens) ? entry.maxTokens : 1024,
  };
}

/**
 * Erro com o contexto do provedor (mensagem acionável).
 * `expose: true` + 502: quando o erro chega a uma rota (listagem de modelos,
 * teste), a mensagem real do provedor aparece para o usuário em vez do
 * "Internal server error" genérico do handler central.
 */
export function providerError(settings, message) {
  const err = new Error(`${settings.label} (${settings.model}): ${message}`);
  err.provider = settings.provider;
  err.model = settings.model;
  err.status = 502;
  err.code = 'llm_provider_error';
  err.expose = true;
  return err;
}

/** Timeout padrão das chamadas (30 s) — um provedore travado não segura a fila. */
const DEFAULT_TIMEOUT_MS = 30_000;

async function guardedFetch(url, options, settings, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    const reason = err?.name === 'AbortError' ? `timeout de ${timeoutMs}ms` : err?.message ?? String(err);
    throw providerError(settings, `indisponível (${reason})`);
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ *
 * Chat                                                                *
 * ------------------------------------------------------------------ */

/** Chat completion em UM provedor (a cascata escolhe a ordem). */
export async function providerChat(settings, { system, prompt }) {
  if (!settings.apiKey) {
    throw providerError(settings, 'API key não configurada');
  }
  if (settings.kind === 'google') {
    return googleChat(settings, { system, prompt });
  }
  if (settings.kind === 'anthropic') {
    return anthropicChat(settings, { system, prompt });
  }
  return openAiCompatibleChat(settings, { system, prompt });
}

async function openAiCompatibleChat(settings, { system, prompt }) {
  const res = await guardedFetch(
    `${settings.baseUrl}/chat/completions`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.apiKey}`,
      },
      body: JSON.stringify({
        model: settings.model,
        messages: [
          ...(system ? [{ role: 'system', content: system }] : []),
          { role: 'user', content: prompt },
        ],
        temperature: settings.temperature,
        max_tokens: settings.maxTokens,
      }),
    },
    settings
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw providerError(settings, data?.error?.message ?? data?.message ?? `HTTP ${res.status}`);
  }
  return { text: data?.choices?.[0]?.message?.content ?? '', usage: data?.usage ?? null };
}

async function anthropicChat(settings, { system, prompt }) {
  const res = await guardedFetch(
    `${settings.baseUrl}/messages`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': settings.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: settings.model,
        max_tokens: settings.maxTokens,
        ...(system ? { system } : {}),
        messages: [{ role: 'user', content: prompt }],
        temperature: settings.temperature,
      }),
    },
    settings
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw providerError(settings, data?.error?.message ?? `HTTP ${res.status}`);
  }
  const text = (data?.content ?? [])
    .filter((block) => block?.type === 'text')
    .map((block) => block.text)
    .join('\n');
  return { text, usage: data?.usage ?? null };
}

async function googleChat(settings, { system, prompt }) {
  const url = `${settings.baseUrl}/models/${encodeURIComponent(settings.model)}:generateContent?key=${encodeURIComponent(settings.apiKey)}`;
  const res = await guardedFetch(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
        generationConfig: {
          temperature: settings.temperature,
          maxOutputTokens: settings.maxTokens,
        },
      }),
    },
    settings
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw providerError(settings, data?.error?.message ?? `HTTP ${res.status}`);
  }
  const parts = data?.candidates?.[0]?.content?.parts ?? [];
  return {
    text: parts.map((part) => part?.text ?? '').join(''),
    usage: data?.usageMetadata ?? null,
  };
}

/* ------------------------------------------------------------------ *
 * Listagem de modelos (a chave NÃO é persistida)                      *
 * ------------------------------------------------------------------ */

/**
 * Lista os IDs de modelos de um provedor. Usa o endpoint oficial quando
 * existe; cai para a lista conhecida se a listagem não estiver disponível.
 * @param {string} provider id do provedor
 * @param {string} apiKey chave (só em memória)
 * @param {{ baseUrl?: string }} [options] override do endpoint (testes)
 * @returns {Promise<string[]>} ids dos modelos
 */
export async function listModels(provider, apiKey, options = {}) {
  const settings = resolveSettings({ provider, apiKey, baseUrl: options.baseUrl });
  if (settings.kind === 'google') {
    return listGoogleModels(settings);
  }
  if (settings.kind === 'anthropic') {
    // A Anthropic não expõe /models estável: usa a lista conhecida.
    return [...KNOWN_MODELS.anthropic];
  }
  return listOpenAiCompatibleModels(settings);
}

async function listOpenAiCompatibleModels(settings) {
  if (!settings.apiKey) {
    // Sem chave não há listagem: devolve os modelos conhecidos (a UI ainda
    // precisa popular o dropdown para o usuário escolher).
    return [...(KNOWN_MODELS[settings.provider] ?? [])];
  }
  const res = await guardedFetch(`${settings.baseUrl}/models`, { method: 'GET', headers: { Authorization: `Bearer ${settings.apiKey}` } }, settings);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw providerError(settings, data?.error?.message ?? `HTTP ${res.status}`);
  }
  const ids = (data?.data ?? data?.models ?? [])
    .map((item) => item?.id ?? item?.name ?? null)
    .filter((id) => typeof id === 'string');
  return ids.length ? ids.map((id) => id.replace(/^models\//, '')) : [...(KNOWN_MODELS[settings.provider] ?? [])];
}

async function listGoogleModels(settings) {
  if (!settings.apiKey) {
    return [...KNOWN_MODELS.google];
  }
  const res = await guardedFetch(`${settings.baseUrl}/models?key=${encodeURIComponent(settings.apiKey)}`, { method: 'GET' }, settings);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw providerError(settings, data?.error?.message ?? `HTTP ${res.status}`);
  }
  const ids = (data?.models ?? [])
    .map((item) => item?.name ?? null)
    .filter((name) => typeof name === 'string')
    .map((name) => name.replace(/^models\//, ''))
    .filter((name) => /gemini/i.test(name));
  return ids.length ? ids : [...KNOWN_MODELS.google];
}

/** Modelos conhecidos (usado pela UI quando não há chave digitada). */
export function knownModels(provider) {
  return [...(KNOWN_MODELS[provider] ?? [])];
}