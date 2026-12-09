/**
 * Workday provider — API interna CXS (pública, não documentada oficialmente
 * mas amplamente utilizada por integrações open-source).
 * POST https://{tenant}.wd{N}.myworkdayjobs.com/wday/cxs/{tenant}/jobs
 *   body: { appliedFacets:{}, limit, offset, searchText }
 * (host confirmado vivo; 429 sob rate limit deste IP)
 * Sem Playwright (regra de ouro).
 */
import { HttpError } from '../../../../middleware/errors.mjs';
import { assertProviderUrl, fetchProviderJson, PROVIDER_USER_AGENT } from '../_http.mjs';

export const WORKDAY_HOSTS = ['myworkdayjobs.com', 'myworkdaysite.com'];

/** URL CXS: entry.url explícita ou derivada de {tenant} informado. */
export function resolveCxsUrl(entry) {
  const raw = typeof entry?.url === 'string' ? entry.url.trim() : '';
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (parsed.hostname.endsWith('myworkdayjobs.com') || parsed.hostname.endsWith('myworkdaysite.com')) {
        const tenant = parsed.hostname.split('.')[0];
        const wd = parsed.hostname.match(/\.(wd\d+)\./)?.[1] ?? 'wd5';
        if (tenant) return `https://${tenant}.${wd}.myworkdayjobs.com/wday/cxs/${tenant}/jobs`;
      }
      if (raw.includes('/wday/cxs/')) return assertProviderUrl(raw.split('?')[0], WORKDAY_HOSTS);
    } catch { /* cai para o slug */ }
  }
  const tenant = typeof entry?.company === 'string' ? entry.company.trim() : '';
  if (!tenant) return null;
  return `https://${tenant.replace(/[^a-zA-Z0-9-]/g, '')}.wd5.myworkdayjobs.com/wday/cxs/${tenant.replace(/[^a-zA-Z0-9-]/g, '')}/jobs`;
}

export default {
  id: 'workday',
  hosts: WORKDAY_HOSTS,

  detect(entry) {
    const url = resolveCxsUrl(entry);
    return url ? { url } : null;
  },

  async fetch(entry) {
    const url = resolveCxsUrl(entry);
    if (!url) throw new HttpError(400, 'company_required', 'workday: informe o tenant (empresa) ou a URL do board.');
    const payload = await fetchCxsJson(url, {
      appliedFacets: {},
      limit: 20,
      offset: 0,
      searchText: String(entry?.searchText ?? entry?.company ?? ''),
    });
    const postings = Array.isArray(payload?.jobPostings) ? payload.jobPostings : null;
    if (!postings) throw new HttpError(502, 'provider_invalid_response', 'workday: resposta inesperada (esperado jobPostings[]).');
    return postings.map((job) => ({
      title: typeof job?.title === 'string' ? job.title : '',
      url: job?.externalPath ? new URL(job.externalPath, url).toString() : '',
      company: String(entry?.company ?? ''),
      location: typeof job?.locationsText === 'string' ? job.locationsText : '',
      description: '',
      postedAt: typeof job?.postedOn === 'string' ? job.postedOn : null,
      easyApply: null,
    })).filter((job) => job.title && job.url);
  },

  apply(entry, job) {
    return {
      status: 'needs_intervention',
      notes: `Workday não expõe API pública de candidatura — o envio exige o portal da empresa. Use o link: ${job?.url ?? entry?.url ?? ''}`,
      url: job?.url ?? entry?.url ?? null,
    };
  },
};

/** POST JSON na CXS (o helper padrão é GET-only). */
async function fetchCxsJson(url, body) {
  assertProviderUrl(url, WORKDAY_HOSTS);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'user-agent': PROVIDER_USER_AGENT,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
      redirect: 'error',
    });
    if (res.status === 429) {
      throw new HttpError(429, 'provider_rate_limited', 'workday: limite de requisições — tente novamente em instantes.');
    }
    if (!res.ok) {
      throw new HttpError(502, `provider_http_${res.status}`, `workday: respondeu HTTP ${res.status}.`);
    }
    return await res.json();
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(502, 'provider_unreachable', `workday: não foi possível conectar (${err?.message ?? err}).`);
  } finally {
    clearTimeout(timer);
  }
}