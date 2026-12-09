/**
 * JobFinder — provider registry (adaptação do padrão career-ops).
 *
 * Carrega dinamicamente os providers da pasta (arquivos `_*.mjs` são
 * helpers e nunca entram como provider — mesma convenção do career-ops).
 * Contrato de cada provider:
 *   { id, detect(entry) -> {url}|null, fetch(entry) -> [{title,url,company,location,description}],
 *     apply?(entry, job) -> { status, notes, url } }
 *
 * providersById é protegido por cache de processo; um provider que falha no
 * import é ignorado (o motor de portais continua de pé).
 */
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PROVIDERS_DIR = path.dirname(fileURLToPath(import.meta.url));

/** @type {Map<string, object>} */
let providersById = null;

/** Carrega (uma vez) todos os providers da pasta. */
export async function loadProviders() {
  if (providersById) return providersById;
  providersById = new Map();
  let files;
  try {
    files = readdirSync(PROVIDERS_DIR).filter((file) => file.endsWith('.mjs') && !file.startsWith('_')).sort();
  } catch {
    return providersById;
  }
  for (const file of files) {
    try {
      const mod = await import(pathToFileURL(path.join(PROVIDERS_DIR, file)).href);
      const provider = mod.default;
      if (provider?.id && typeof provider.fetch === 'function') {
        providersById.set(provider.id, provider);
      }
    } catch {
      // Provider quebrado não derruba o registro: os demais seguem.
    }
  }
  return providersById;
}

/** Provider por id (ou null). */
export function providerById(id) {
  return providersById?.get(String(id)) ?? null;
}

/** Todos os providers carregados (id -> provider). */
export function allProviders() {
  return providersById ?? new Map();
}

/**
 * Como a busca chega do usuário: `query` carrega a empresa/board nos ATSs
 * (URL completa ou slug) e as palavras-chave nos portais de busca.
 * Monta o entry do provider e aplica o detect dele (auto-detecção pela URL).
 * @param {object} args { providerId, portalId, query, country, location, entryUrl }
 * @returns {{ entry: object, provider: object } | null}
 */
export function resolveProviderEntry({ providerId, portalId, query, country, location, entryUrl }) {
  const provider = providerById(providerId);
  if (!provider) return null;
  const isAts = ['greenhouse', 'lever', 'ashby', 'workable'].includes(providerId);
  const raw = String(query ?? '').trim();
  const entry = isAts
    ? { company: raw || '', name: raw || portalId, url: raw && /^https?:\/\//.test(raw) ? raw : '' }
    : { company: '', name: portalId, url: entryUrl ?? (raw && /^https?:\/\//.test(raw) ? raw : '') };
  const detected = provider.detect?.(entry) ?? (entry.url ? { url: entry.url } : null);
  if (!detected) return null;
  return { entry: { ...entry, ...detected }, provider };
}