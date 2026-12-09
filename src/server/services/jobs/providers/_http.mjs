/**
 * JobFinder — provider HTTP helper (providers/*.mjs).
 *
 * Regra de ouro (0.1.41): portais e ATSs NÃO usam Playwright — apenas HTTP
 * (APIs públicas ou parsing de HTML servidor-side). Playwright é exclusivo
 * do LinkedIn (Easy Apply).
 *
 * Guardas: allowlist de hostname por provider (nada de SSRF), timeout e
 * teto de bytes (um board gigante não pode derrubar o servidor), e parsing
 * defensivo (envelope inesperado = erro claro, nunca "zero vagas").
 *
 * Teste de contrato: JOBFINDER_PROVIDER_TEST_HOST=127.0.0.1:PORT libera um
 * host local para o servidor fixture dos testes (nunca em produção).
 */
import { HttpError } from '../../../middleware/errors.mjs';

export const PROVIDER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_BYTES = 16 * 1024 * 1024;

/** Host extra liberado apenas sob a env de teste (servidor fixture local). */
function testHostAllowance() {
  const raw = process.env.JOBFINDER_PROVIDER_TEST_HOST;
  return raw ? raw.trim().toLowerCase() : null;
}

/**
 * Valida a URL contra a allowlist do provider. A allowlist casa o hostname
 * exato OU qualquer subdomínio de um sufixo listado — boards de ATS vivem
 * em `{slug}.host` (breezy.hr, recruitee.com, teamtailor.com...).
 * https obrigatório; sem credenciais. O host de teste (127.0.0.1:porta)
 * entra só sob JOBFINDER_PROVIDER_TEST_HOST.
 * @param {string} url
 * @param {string[]} allowedHosts
 */
export function assertProviderUrl(url, allowedHosts) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new HttpError(400, 'provider_bad_url', `provider: URL inválida: ${url}`);
  }
  const isTestHost = testHostAllowance() && `${parsed.hostname}:${parsed.port || (parsed.protocol === 'https:' ? 443 : 80)}` === testHostAllowance();
  if (!isTestHost) {
    if (parsed.protocol !== 'https:') {
      throw new HttpError(400, 'provider_bad_url', `provider: apenas HTTPS é permitido: ${url}`);
    }
    if (parsed.username || parsed.password) {
      throw new HttpError(400, 'provider_bad_url', `provider: URL não pode carregar credenciais: ${url}`);
    }
    const hostAllowed = allowedHosts.some((host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`));
    if (!hostAllowed) {
      throw new HttpError(400, 'provider_bad_host', `provider: host não permitido: ${parsed.hostname}`);
    }
  }
  return url;
}

async function fetchWithTimeout(url, { headers, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      headers: { 'user-agent': PROVIDER_USER_AGENT, accept: '*/*', ...headers },
      signal: controller.signal,
      redirect: 'error',
    });
  } catch (err) {
    throw new HttpError(502, 'provider_unreachable', `provider: não foi possível conectar (${err?.message ?? err})`);
  } finally {
    clearTimeout(timer);
  }
}

async function readBodyText(res, maxBytes) {
  const declared = Number(res.headers.get('content-length') ?? '0');
  if (declared > maxBytes) {
    throw new HttpError(502, 'provider_too_large', `provider: resposta acima de ${Math.round(maxBytes / 1048576)} MB`);
  }
  const text = await res.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new HttpError(502, 'provider_too_large', `provider: resposta acima de ${Math.round(maxBytes / 1048576)} MB`);
  }
  return text;
}

/**
 * GET de JSON com guardas. A resposta é devolvida como texto cru também,
 * para providers que fazem parsing próprio.
 */
export async function fetchProvider(url, { allowedHosts, timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = DEFAULT_MAX_BYTES, headers = {}, kind = 'json' }) {
  assertProviderUrl(url, allowedHosts);
  const res = await fetchWithTimeout(url, { headers, timeoutMs });
  if (res.status === 404) {
    throw new HttpError(404, 'provider_not_found', `provider: board/empresa não encontrado em ${url} (verifique o nome/URL informados)`);
  }
  if (!res.ok) {
    throw new HttpError(502, `provider_http_${res.status}`, `provider: respondeu HTTP ${res.status}`);
  }
  const text = await readBodyText(res, maxBytes);
  if (kind === 'text') return { text, url };
  try {
    return { json: JSON.parse(text), text, url };
  } catch {
    throw new HttpError(502, 'provider_invalid_response', 'provider: resposta não é JSON válido');
  }
}

/** GET de JSON (atalho). */
export async function fetchProviderJson(url, opts) {
  const { json } = await fetchProvider(url, opts);
  return json;
}

/** GET de texto/HTML (atalho). */
export async function fetchProviderText(url, opts) {
  const { text } = await fetchProvider(url, { ...opts, kind: 'text' });
  return text;
}

/**
 * Parse defensivo do envelope documentado: a lista vazia só vale quando o
 * campo existe e é array; qualquer outro formato é mudança/quebra da API e
 * vira erro (nunca "zero vagas" silencioso).
 */
export function requireArrayField(payload, field, providerId) {
  if (payload && Array.isArray(payload[field])) return payload[field];
  const got = payload && typeof payload === 'object' ? Object.keys(payload).join(', ') : payload === null ? 'null' : typeof payload;
  throw new HttpError(502, 'provider_invalid_response', `${providerId}: resposta inesperada (esperado "${field}[]", veio: [${got}])`);
}

/** Decodifica entidades HTML básicas (& por último). */
export function decodeEntities(value) {
  return String(value ?? '')
    .replace(/</gi, '<')
    .replace(/>/gi, '>')
    .replace(/"/gi, '"')
    .replace(/'/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&aacute;/gi, 'á')
    .replace(/&atilde;/gi, 'ã')
    .replace(/&ccedil;/gi, 'ç')
    .replace(/&eacute;/gi, 'é')
    .replace(/&iacute;/gi, 'í')
    .replace(/&oacute;/gi, 'ó')
    .replace(/&uacute;/gi, 'ú')
    .replace(/&/gi, '&');
}

/** Strip simples de HTML para texto (descrições). */
export function htmlToPlainText(html, cap = 4000) {
  const text = String(html ?? '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeEntities(text)
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, cap);
}