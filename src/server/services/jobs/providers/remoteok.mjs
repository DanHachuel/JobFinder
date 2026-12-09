/**
 * RemoteOK provider — API pública JSON (https://remoteok.com/api).
 * Documentada pelo próprio site como API gratuita de vagas remotas.
 *
 * Sem Playwright (regra de ouro 0.1.41). Parse defensivo: resposta que não
 * é array = erro claro (nunca "zero vagas" silencioso).
 */
import { HttpError } from '../../../middleware/errors.mjs';
import { fetchProviderJson } from './_http.mjs';

export const REMOTEOK_HOSTS = ['remoteok.com'];

export default {
  id: 'remoteok',

  detect(entry) {
    const url = typeof entry?.url === 'string' ? entry.url.trim() : '';
    return url.includes('remoteok.com') ? { url } : null;
  },

  async fetch(entry) {
    // entry.url explícita (testes de contrato com fixture local) tem prioridade.
    const explicit = typeof entry?.url === 'string' ? entry.url.trim() : '';
    const tag = typeof entry?.company === 'string' ? entry.company.trim() : '';
    const url = explicit && /\/api/.test(explicit)
      ? explicit
      : tag
        ? `https://remoteok.com/api?tag=${encodeURIComponent(tag)}`
        : 'https://remoteok.com/api';
    const payload = await fetchProviderJson(url, { allowedHosts: REMOTEOK_HOSTS, timeoutMs: 30_000 });
    if (!Array.isArray(payload)) {
      throw new HttpError(502, 'provider_invalid_response', 'remoteok: resposta inesperada (esperado array de vagas)');
    }
    return payload
      .filter((job) => job && typeof job === 'object' && typeof job?.position === 'string')
      .map((job) => ({
        title: job.position,
        url: typeof job?.url === 'string' ? job.url : typeof job?.apply_url === 'string' ? job.apply_url : '',
        company: typeof job?.company === 'string' ? job.company : 'RemoteOK',
        location: typeof job?.location === 'string' ? job.location : 'Remote',
        description: Array.isArray(job?.tags) ? `Tags: ${job.tags.join(', ')}` : '',
        postedAt: typeof job?.date === 'string' ? job.date : null,
        easyApply: true,
      }))
      .filter((job) => job.title && job.url);
  },

  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `RemoteOK não expõe API pública de candidatura — o envio exige o site da empresa. Use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};