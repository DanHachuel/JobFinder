/**
 * Vagas — dois fluxos separados (Fase 4):
 *   Fluxo A: LinkedIn (Easy Apply nativo, sessão por cookies do canal)
 *   Fluxo B: Portais externos (Engine: catálogo, checkboxes, POC Indeed/Gupy)
 *
 *   Aba "Meus Matches": vagas salvas com score (botão "Candidatar-se com IA"
 *   quando o match passa de 70). Candidaturas têm página própria.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Upload, Search, Save, Trash2, Send, FileText, Sparkles, Globe, Briefcase } from 'lucide-react';

import { api, ApiError } from '../lib/api.js';
import { useToast } from '../components/Toast.jsx';
import { useAppState } from '../components/Layout.jsx';

import { Spinner, EmptyState, MetricCard, ProgressBar } from '../components/Widgets.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { formatPercent, scoreBarColor, scoreTone } from '../lib/format.js';
import { COUNTRIES } from '../lib/countries.js';

const IA_THRESHOLD = 70;

/**
 * Países oferecidos na busca de portais (o mesmo filtro vale para a lista).
 * 'GLOBAL' não é país: lista apenas os portais globais ('*') — Indeed,
 * Glassdoor, Monster, Wellfound, Hired, Dice, Himalayas, RemoteOK e os ATSs
 * (Greenhouse, Lever, Ashby, Workday...). O LinkedIn não entra: tem aba
 * própria (Fluxo A).
 */
const COUNTRY_OPTIONS = [
  { value: 'GLOBAL', label: 'Global' },
  { value: 'BR', label: 'Brasil' },
  { value: 'US', label: 'Estados Unidos' },
  { value: 'CA', label: 'Canadá' },
  { value: 'DE', label: 'Alemanha' },
  { value: 'ES', label: 'Espanha' },
  { value: 'NL', label: 'Holanda' },
  { value: 'AU', label: 'Austrália' },
  { value: 'IL', label: 'Israel' },
  { value: 'FI', label: 'Finlândia' },
  { value: 'LT', label: 'Lituânia' },
  { value: 'DK', label: 'Dinamarca' },
  { value: 'CH', label: 'Suíça' },
  { value: 'UK', label: 'Reino Unido' },
];

/**
 * Portais EXTERNOS (Fluxo B). O LinkedIn tem aba própria (Fluxo A) e nunca
 * aparece na lista de portais: filtro pelo id (vale contra qualquer versão
 * do servidor) mais a flag `isInternalFlow` quando o registry a expõe.
 */
const isExternalPortal = (p) => p.id !== 'linkedin' && !p.isInternalFlow;

export default function Vagas() {
  const toast = useToast();
  const { linkedin } = useAppState();
  const fileInput = useRef(null);

  const [resume, setResume] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState([]);
  const [saved, setSaved] = useState({ items: [], total: 0, page: 1 });
  const [stats, setStats] = useState(null);
  const [page, setPage] = useState(1);
  const [flow, setFlow] = useState('linkedin'); // 'linkedin' | 'portais'

  // `location` (texto livre) é dos Portais externos; `country` (nome do país,
  // lista oficial) é o filtro da aba LinkedIn — a busca do LinkedIn é pública.
  const [filters, setFilters] = useState({ title: '', location: '', remote: false, country: 'Brasil' });

  // ---- Fluxo B: catálogo de portais ------------------------------------
  const [portals, setPortals] = useState([]);
  const [selected, setSelected] = useState([]);
  const [country, setCountry] = useState('BR');

  const load = useCallback(async () => {
    try {
      const [resumeData, savedData, statsData] = await Promise.all([
        api.get('/resume'),
        api.get('/jobs', { query: { status: 'saved', page, limit: 10 } }),
        api.get('/jobs/stats'),
      ]);
      setResume(resumeData.resume);
      setSaved(savedData);
      setStats(statsData);
    } catch (err) {
      toast.error(`Falha ao carregar: ${err.message}`);
    }
  }, [page, toast]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    api.get('/jobs/portals')
      .then((data) => {
        setPortals(data.portals ?? []);
        setSelected((data.portals ?? []).filter((p) => isExternalPortal(p) && p.status === 'implemented' && !p.requiresJs && !p.requiresOAuth && !(p.requiresKey && !p.keyConfigured)).map((p) => p.id));
      })
      .catch(() => setPortals([]));
  }, []);

  /** Rótulo amigável do país selecionado. */
  const countryLabel = (code) => COUNTRY_OPTIONS.find((option) => option.value === code)?.label ?? code;

  /**
   * Portais visíveis: os do país selecionado + os globais ('*').
   * A lista muda dinamicamente ao trocar o país — nada de porta do Canadá
   * numa busca da Alemanha.
   */
  const countryPortals = React.useMemo(
    () =>
      portals
        .filter(isExternalPortal)
        .filter((p) => p.countries?.includes('*') || p.countries?.includes(country))
        .sort((a, b) => Number(b.status === 'implemented') - Number(a.status === 'implemented') || a.name.localeCompare(b.name)),
    [portals, country]
  );

  /** Portal realmente buscável: implementado e sem travas de JS/OAuth/chave. */
  const isSearchable = (p) =>
    p.status === 'implemented' &&
    !p.requiresJs &&
    !p.requiresOAuth &&
    !(p.requiresKey && !p.keyConfigured);

  /** Trocar de país: mantém selecionados apenas os portais buscáveis. */
  useEffect(() => {
    const visible = portals.filter((p) => isExternalPortal(p) && (p.countries?.includes('*') || p.countries?.includes(country)) && isSearchable(p));
    setSelected(visible.map((p) => p.id));
  }, [country, portals]);

  const upload = async (file) => {
    if (!file) return;
    setUploading(true);
    try {
      const result = await api.post(`/resume?fileName=${encodeURIComponent(file.name)}&mimeType=${encodeURIComponent(file.type || '')}`, file, { raw: true, headers: { 'Content-Type': file.type || 'application/octet-stream' } });
      setResume(result.resume);
      toast.success(`Currículo processado: ${result.resume.skills.length} skills detectadas.`);
      if (fileInput.current) fileInput.current.value = '';
    } catch (err) {
      if (err instanceof ApiError) toast.error(err.message);
      else toast.error('Falha ao processar o currículo.');
    } finally {
      setUploading(false);
    }
  };

  // ---- Busca: Fluxo A (LinkedIn) ----------------------------------------
  const searchLinkedIn = async () => {
    if (!filters.title.trim()) {
      toast.error('Informe o cargo desejado.');
      return;
    }
    setSearching(true);
    try {
      const data = await api.post('/jobs/linkedin/search', { title: filters.title, country: filters.country, remote: filters.remote });
      setResults(data.jobs ?? []);
      if ((data.jobs ?? []).length === 0) toast.info('Nenhuma vaga encontrada para esta busca.');
    } catch (err) {
      toast.error(`Busca falhou: ${err.message}`);
    } finally {
      setSearching(false);
    }
  };

  // ---- Busca: Fluxo B (portais selecionados) -----------------------------
  const searchPortals = async () => {
    if (!filters.title.trim()) {
      toast.error('Informe o cargo desejado.');
      return;
    }
    if (selected.length === 0) {
      toast.error('Selecione ao menos um portal.');
      return;
    }
    setSearching(true);
    try {
      // Uma única request com todos os checkboxes: o servidor busca em cada
      // portal, ignora os stubs e devolve as fontes (quem falhou, quem foi).
      const data = await api.post('/jobs/portals/search', {
        portals: selected,
        country,
        query: filters.title,
        location: filters.location,
      });
      const seen = new Set();
      const unique = (data.jobs ?? []).filter((job) => (seen.has(job.url) ? false : (seen.add(job.url), true)));
      unique.sort((a, b) => (b.matchScore ?? 0) - (a.matchScore ?? 0));
      setResults(unique);
      const sourceError = (data.sources ?? []).find((s) => s.error)?.error;
      if (sourceError) toast.error(`Busca interrompida: ${sourceError}`);
      if ((data.requiresJs ?? []).length > 0) toast.info(`${data.requiresJs.join(', ')}: portal carrega vagas só com JavaScript — restrição do site, tente outro portal.`);
      if (unique.length === 0 && !sourceError) toast.info('Nenhuma vaga encontrada nos portais selecionados.');
      else if ((data.skipped ?? []).length > 0) toast.info(`${data.skipped.length} portal(is) sem implementação foram ignorados.`);
    } catch (err) {
      toast.error(`Busca falhou: ${err.message}`);
    } finally {
      setSearching(false);
    }
  };

  const search = flow === 'linkedin' ? searchLinkedIn : searchPortals;

  const saveJob = async (job, status) => {
    try {
      await api.post('/jobs', { job, status });
      toast.success(status === 'saved' ? 'Vaga salva.' : 'Vaga descartada.');
      load();
    } catch (err) {
      toast.error(err.message);
    }
  };

  const removeSaved = async (id) => {
    try {
      await api.del(`/jobs/${id}`);
      load();
    } catch (err) {
      toast.error(err.message);
    }
  };

  /**
   * Candidatar-se com IA. O modo é sempre real: o formulário é preenchido e
   * enviado de verdade; um formulário complexo pode retornar intervenção
   * manual, com screenshot salvo como histórico.
   */
  const applyWithAi = async (job, id) => {
    try {
      const isPortal = job.portal && job.portal !== 'linkedin-jobs';
      const endpoint = isPortal ? `/jobs/${id}/apply-portal` : '/jobs/linkedin/apply';
      const body = isPortal ? { portalId: job.portal } : {};
      const outcome = await api.post(endpoint, id ? body : { ...body, job });
      const status = outcome.application?.status ?? outcome.report?.status;
      if (status === 'submitted' || status === 'success') {
        toast.success(`Candidatura ENVIADA (${status}).`);
      } else {
        toast.error(`Candidatura registrada como: ${status ?? 'desconhecido'}.`);
      }
      load();
    } catch (err) {
      toast.error(`Falha ao candidatar: ${err.message}`);
    }
  };

  /** Aviso de execução real: toda candidatura é enviada de verdade. */
  const modeNotice = (
    <p className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-medium text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300">
      ⚠️ Atenção: o formulário será preenchido e ENVIADO de verdade ao LinkedIn (o print fica salvo como histórico).
    </p>
  );

  const AiButton = ({ job, id }) => (
    (job.matchScore ?? 0) >= IA_THRESHOLD ? (
      <button className="btn-primary !px-3 !py-1.5 text-xs" onClick={() => applyWithAi(job, id)} title="Preenche e envia de verdade">
        <Sparkles className="h-3.5 w-3.5" />
        Candidatar-se com IA
      </button>
    ) : null
  );

  const togglePortal = (portalId) =>
    setSelected((current) => (current.includes(portalId) ? current.filter((p) => p !== portalId) : [...current, portalId]));

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 md:grid-cols-4">
        <MetricCard label="Currículo" value={resume?.skills?.length ? `${resume.skills.length} skills` : 'Não enviado'} hint={resume?.fileName ?? 'PDF, DOCX ou TXT'} />
        <MetricCard label="Vagas salvas" value={saved.total} hint="match semântico" />
        <MetricCard label="Match médio" value={stats?.averageScore ?? '-'} hint="currículo vs vagas salvas" />
        <MetricCard label="Resultados na busca" value={results.length} hint="score semântico 0-100" />
      </div>

      {/* Resume */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="card">
          <h3 className="text-base font-semibold text-gray-800 dark:text-gray-100">Currículo</h3>
          <p className="mt-1 text-xs text-gray-500">Processamento automático (PDF via pdfjs, DOCX via mammoth).</p>
          <input ref={fileInput} type="file" accept=".pdf,.docx,.txt,application/pdf,text/plain" className="mt-4 hidden" onChange={(event) => upload(event.target.files?.[0])} />
          <button className="btn-primary mt-2" onClick={() => fileInput.current?.click()} disabled={uploading}>
            <Upload className="h-4 w-4" />
            {uploading ? 'Processando.' : 'Enviar currículo'}
          </button>

          {resume?.skills?.length > 0 && (
            <div className="mt-4">
              <p className="label">Skills detectadas</p>
              <div className="flex flex-wrap gap-1.5">
                {resume.skills.map((skill) => (
                  <span key={skill} className="badge bg-indigo-50 text-indigo-600">{skill}</span>
                ))}
              </div>
              <p className="mt-3 text-xs text-gray-400">
                {resume.titles?.length ? `Títulos: ${resume.titles.join(' · ')}` : ''}
                {resume.yearsExperience ? ` · ${resume.yearsExperience} anos de experiência` : ''}
                {resume.languages?.length ? ` · Idiomas: ${resume.languages.join(', ')}` : ''}
              </p>
            </div>
          )}
          {!resume?.skills?.length && (
            <p className="mt-4 rounded-lg border border-dashed border-gray-200 dark:border-gray-700 p-6 text-center text-xs text-gray-400">
              Envie seu currículo para ver o score de match em cada vaga.
            </p>
          )}
        </div>

        {/* Busca com abas de fluxo */}
        <div className="card">
          <div className="flex gap-1 rounded-lg bg-gray-100 p-1 dark:bg-gray-800">
            <button className={`flex flex-1 items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition ${flow === 'linkedin' ? 'bg-white text-indigo-600 shadow-sm dark:bg-gray-900' : 'text-gray-500'}`} onClick={() => setFlow('linkedin')}>
              <Briefcase className="h-4 w-4" />
              LinkedIn
            </button>
            <button className={`flex flex-1 items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition ${flow === 'portais' ? 'bg-white text-indigo-600 shadow-sm dark:bg-gray-900' : 'text-gray-500'}`} onClick={() => setFlow('portais')}>
              <Globe className="h-4 w-4" />
              Portais externos
            </button>
          </div>

          <div className="mt-4 space-y-3">
            <div>
              <label className="label" htmlFor="jobTitle">Cargo / palavras-chave</label>
              <input id="jobTitle" className="input" placeholder="Ex.: Engenheiro de Software" value={filters.title} onChange={(event) => setFilters({ ...filters, title: event.target.value })} />
            </div>
            {flow === 'linkedin' ? (
              <div>
                <label className="label" htmlFor="linkedinCountry">País da busca</label>
                <select id="linkedinCountry" className="input" value={filters.country} onChange={(event) => setFilters({ ...filters, country: event.target.value })}>
                  {COUNTRIES.map((name) => (
                    <option key={name} value={name}>{name}</option>
                  ))}
                </select>
              </div>
            ) : (
              <div>
                <label className="label" htmlFor="jobLocation">Localização</label>
                <input id="jobLocation" className="input" placeholder="Ex.: São Paulo, Remoto" value={filters.location} onChange={(event) => setFilters({ ...filters, location: event.target.value })} />
              </div>
            )}
            {flow === 'linkedin' ? (
              <label className="flex items-center gap-2 text-sm text-gray-600">
                <input type="checkbox" className="h-4 w-4 accent-indigo-500" checked={filters.remote} onChange={(event) => setFilters({ ...filters, remote: event.target.checked })} />
                Somente remotas
              </label>
            ) : (
              <>
                <div>
                  <label className="label" htmlFor="portalCountry">País da busca</label>
                  <select id="portalCountry" className="input" value={country} onChange={(event) => setCountry(event.target.value)}>
                    {COUNTRY_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <p className="label">Portais de {countryLabel(country)} ({selected.length} selecionado(s))</p>
                  <div className="max-h-40 space-y-1.5 overflow-y-auto rounded-lg border border-gray-100 p-3 dark:border-gray-800">
                    {countryPortals.map((portal) => {
                      const searchable = isSearchable(portal);
                      const blockedReason = portal.requiresOAuth
                        ? 'requer autenticação OAuth'
                        : portal.requiresJs
                          ? 'requer navegador (JS)'
                          : portal.requiresKey && !portal.keyConfigured
                            ? 'requer chave de API em Configurações'
                            : null;
                      return (
                        <label key={portal.id} className={`flex items-center gap-2 text-sm ${searchable ? 'text-gray-700 dark:text-gray-200' : 'text-gray-400'}`} title={searchable ? portal.name : `${portal.name} — ${blockedReason ?? 'em breve'}`}>
                          <input type="checkbox" className="h-4 w-4 accent-indigo-500" disabled={!searchable} checked={selected.includes(portal.id)} onChange={() => togglePortal(portal.id)} />
                          {portal.name}
                          {!searchable && blockedReason && <span className="text-xs italic text-gray-400">{blockedReason}</span>}
                          {!searchable && !blockedReason && <span className="text-xs italic text-gray-400">em breve</span>}
                          {searchable && <span className="text-xs text-emerald-600">funcional</span>}
                        </label>
                      );
                    })}
                    {countryPortals.length === 0 && (
                      <p className="text-xs text-gray-400">Nenhum portal mapeado para este país ainda.</p>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-gray-400">
                    Indeed e Gupy estão funcionais. Os demais portais do país já estão mapeados e chegam em breve.
                  </p>
                  <p className="mt-1 text-xs text-gray-400">
                    ATSs (Greenhouse, Lever, Ashby, Workable) buscam por empresa: informe o nome ou a URL do board na busca (ex.: <span className="font-medium">stripe</span>).
                  </p>
                  <p className="mt-1 text-xs text-gray-400">
                    O match de cada vaga é calculado pela IA configurada em Configurações (API Key da OpenAI).
                  </p>
                </div>
              </>
            )}
          </div>
          <button className="btn-primary mt-4 w-full" onClick={search} disabled={searching}>
            <Search className="h-4 w-4" />
            {searching ? 'Buscando.' : flow === 'linkedin' ? 'Buscar no LinkedIn' : 'Buscar nos portais'}
          </button>
          {flow === 'linkedin' && (
            <p className="mt-2 text-xs text-gray-400">
              {linkedin?.connected
                ? `Busca no LinkedIn (canal ${linkedin.mode === 'official' ? 'API Oficial' : 'cookies'}). Candidatar-se usa a conta conectada.`
                : 'Busca pública: nenhuma conta é necessária para buscar vagas. Conecte o LinkedIn em Integrações apenas para se candidatar.'}
            </p>
          )}
        </div>
      </div>

      {/* Results */}
      {results.length > 0 && (
        <div className="card">
          <h3 className="text-base font-semibold text-gray-800 dark:text-gray-100">Resultados ({results.length})</h3>
          <ul className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-2">
            {results.map((job) => (
              <li key={job.jobId ?? job.url} className="rounded-xl border border-gray-100 p-4 dark:border-gray-800">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-gray-800 dark:text-gray-100">{job.title}</p>
                    <p className="text-xs text-gray-500">{job.company} · {job.location}{job.easyApply !== null ? (job.easyApply ? ' · Easy Apply' : ' · candidatura externa') : ''}</p>
                    {job.portal && <span className="mt-1 inline-block badge bg-gray-100 text-gray-600 dark:bg-gray-800">{job.portal}</span>}
                    {job.source === 'llm' && <span className="ml-1 inline-block badge bg-violet-50 text-violet-600">match por IA</span>}
                  </div>
                  <span className={`text-2xl font-bold ${scoreTone(job.matchScore)}`}>{job.matchScore}</span>
                </div>
                <div className="mt-3">
                  <ProgressBar percent={job.matchScore} tone={scoreBarColor(job.matchScore)} showPercent={false} />
                </div>
                <p className="mt-2 text-xs font-medium text-gray-600">{job.matchSummary}</p>
                {(job.missingSkills ?? job.skillGaps)?.length > 0 && (
                  <p className="mt-1 text-xs text-gray-400">
                    Lacunas: {(job.missingSkills ?? job.skillGaps).join(', ')}
                  </p>
                )}
                <div className="mt-3 flex flex-wrap gap-2">
                  <button className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => saveJob(job, 'saved')}>
                    <Save className="h-3.5 w-3.5" />
                    Salvar
                  </button>
                  <button className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => saveJob(job, 'discarded')}>
                    <Trash2 className="h-3.5 w-3.5" />
                    Descartar
                  </button>
                  <button className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => applyWithAi(job, null)} title="Envia de verdade">
                    <Send className="h-3.5 w-3.5" />
                    Candidatar-se (envio real)
                  </button>
                  <AiButton job={job} id={null} />
                </div>
                {modeNotice}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Meus Matches */}
      <div className="card">
        <h3 className="text-base font-semibold text-gray-800 dark:text-gray-100">Meus Matches</h3>
        {saved.items.length === 0 ? (
          <EmptyState icon={FileText} title="Nenhuma vaga salva" hint="Busque vagas acima e salve as que fizerem sentido para seu perfil." />
        ) : (
          <ul className="mt-4 space-y-3">
            {saved.items.map((job) => (
              <li key={job.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-gray-100 p-4 dark:border-gray-800">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-gray-800 dark:text-gray-100">{job.title}</p>
                  <p className="text-xs text-gray-500">{job.company} · {job.location}</p>
                  {job.matchSummary && <p className="mt-1 text-xs text-gray-600">{job.matchSummary}</p>}
                  {(job.missingSkills ?? job.skillGaps)?.length > 0 && <p className="text-xs text-gray-400">Lacunas: {(job.missingSkills ?? job.skillGaps).join(', ')}</p>}
                </div>
                <StatusBadge status={job.status === 'discarded' ? 'discarded' : 'saved'} />
                <span className={`text-lg font-bold ${scoreTone(job.matchScore)}`}>{job.matchScore}</span>
                <div className="flex gap-2">
                  <button className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => applyWithAi(job, job.id)}>
                    <Send className="h-3.5 w-3.5" />
                    Candidatar-se
                  </button>
                  <AiButton job={job} id={job.id} />
                  <button className="btn-secondary !px-3 !py-1.5 text-xs !text-red-600" onClick={() => removeSaved(job.id)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-4 text-xs text-gray-400">
          Acompanhe o envio e o histórico em <a className="text-indigo-600 underline" href="/candidaturas">Candidaturas</a> — o worker processa a fila em background respeitando o limite diário.
        </p>
      </div>
    </div>
  );
}