/**
 * LlmProviders — lista dinâmica de provedores de IA com cascata (0.1.44).
 *
 * Substitui o dropdown único de provedor: o usuário cadastra VÁRIOS
 * provedores, ordena por prioridade (1, 2, 3…), testa cada um e salva a
 * lista. Em produção a primeira que responde é usada (failover sequencial).
 *
 * Regras honradas:
 *   - a chave NUNCA é exibida: a API devolve '***' quando já está salva e o
 *     campo aparece vazio (digitar uma nova substitui; deixar vazio mantém);
 *   - listar modelos não persiste chave (GET /api/llm/models?provider&apiKey);
 *   - "Testar API" faz uma chamada real mínima no provedor escolhido.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, KeyRound, Loader2, Plus, Trash2, Zap } from 'lucide-react';

import { api } from '../lib/api.js';
import { useToast } from './Toast.jsx';

const FALLBACK_PROVIDERS = [
  { provider: 'openai', label: 'OpenAI', model: 'gpt-4o-mini' },
  { provider: 'anthropic', label: 'Anthropic', model: 'claude-sonnet-4-5' },
  { provider: 'deepseek', label: 'DeepSeek', model: 'deepseek-chat' },
  { provider: 'nvidia', label: 'NVIDIA (NIM)', model: 'meta/llama-3.1-70b-instruct' },
  { provider: 'google', label: 'Google (Gemini)', model: 'gemini-1.5-pro' },
];

const EMPTY_ROW = { provider: 'openai', apiKey: '', model: '', models: [], modelsLoading: false, testing: false };

export default function LlmProviders({ value, onChange }) {
  const toast = useToast();
  const [providers, setProviders] = useState(FALLBACK_PROVIDERS);
  const [rows, setRows] = useState(() => normalize(value));

  useEffect(() => {
    let alive = true;
    api
      .get('/llm/providers')
      .then((data) => {
        if (alive && Array.isArray(data.providers) && data.providers.length) setProviders(data.providers);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const commit = useCallback(
    (next) => {
      setRows(next);
      onChange(next.map((row, index) => ({
        provider: row.provider,
        apiKey: row.apiKey === '***' ? '' : row.apiKey,
        model: row.model || '',
        priority: index + 1,
      })));
    },
    [onChange]
  );

  const addRow = () => commit([...rows, { ...EMPTY_ROW, provider: providers[0]?.provider ?? 'openai' }]);
  const removeRow = (index) => commit(rows.filter((_, i) => i !== index));
  const move = (index, direction) => {
    const target = index + direction;
    if (target < 0 || target >= rows.length) return;
    const next = [...rows];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    commit(next);
  };
  const patch = (index, changes) => commit(rows.map((row, i) => (i === index ? { ...row, ...changes } : row)));

  /** Lista modelos do provedor (a chave vai na query, NUNCA é salva aqui). */
  const loadModels = async (index) => {
    const row = rows[index];
    patch(index, { modelsLoading: true });
    try {
      const data = await api.get('/llm/models', { query: { provider: row.provider, apiKey: row.apiKey === '***' ? '' : row.apiKey } });
      patch(index, { models: data.models ?? [], modelsLoading: false });
      if (!row.model && (data.models ?? []).length) patch(index, { model: data.models[0] });
    } catch (err) {
      patch(index, { modelsLoading: false });
      return err.message;
    }
    return null;
  };

  /** Teste individual de API (chamada real mínima). */
  const testRow = async (index) => {
    const row = rows[index];
    patch(index, { testing: true });
    try {
      const result = await api.post('/llm/test', {
        provider: row.provider,
        apiKey: row.apiKey === '***' ? '' : row.apiKey,
        model: row.model,
      });
      patch(index, { testing: false });
      return result;
    } catch (err) {
      patch(index, { testing: false });
      return { ok: false, error: err.message };
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm text-gray-600 dark:text-gray-300">
          A lista é uma <strong>cascata com prioridade</strong>: o JobFinder tenta o 1º provedor; se ele falhar, tenta o 2º, e
          assim por diante. Ordem definida pelos botões ↑ ↓.
        </p>
        <button type="button" className="btn-secondary !px-3 !py-1.5 text-xs" onClick={addRow}>
          <Plus className="mr-1 h-3 w-3" />
          Adicionar provedor
        </button>
      </div>

      {rows.length === 0 && (
        <p className="rounded-lg border border-dashed border-gray-300 px-4 py-6 text-center text-sm text-gray-400">
          Nenhum provedor cadastrado. Adicione ao menos um para usar IA (match de vagas e geração de posts).
        </p>
      )}

      {rows.map((row, index) => (
        <div key={index} className="rounded-lg border border-gray-200 p-3 dark:border-gray-700">
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-40">
              <label className="label" htmlFor={`llm-provider-${index}`}>
                Provedor {index + 1}º
              </label>
              <select
                id={`llm-provider-${index}`}
                className="input"
                value={row.provider}
                onChange={async (event) => {
                  const provider = event.target.value;
                  const preset = providers.find((p) => p.provider === provider);
                  patch(index, { provider, model: preset?.model ?? '', models: [] });
                  await loadModels(rows.findIndex((r) => r === row));
                }}
              >
                {providers.map((p) => (
                  <option key={p.provider} value={p.provider}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-[12rem] flex-1">
              <label className="label" htmlFor={`llm-key-${index}`}>
                <KeyRound className="mr-1 inline h-3 w-3" />
                API Key
              </label>
              <input
                id={`llm-key-${index}`}
                type="password"
                className="input"
                autoComplete="new-password"
                placeholder={row.apiKey === '***' ? '•••• (já configurada — digite uma nova para trocar)' : ''}
                value={row.apiKey === '***' ? '' : row.apiKey}
                onChange={(event) => patch(index, { apiKey: event.target.value })}
              />
            </div>

            <div className="min-w-[12rem] flex-1">
              <div className="flex items-center justify-between">
                <label className="label" htmlFor={`llm-model-${index}`}>
                  Modelo
                </label>
                <button
                  type="button"
                  className="text-xs text-indigo-600 hover:underline"
                  onClick={() => loadModels(index)}
                  disabled={row.modelsLoading}
                >
                  {row.modelsLoading ? <Loader2 className="inline h-3 w-3 animate-spin" /> : 'listar modelos'}
                </button>
              </div>
              <select
                id={`llm-model-${index}`}
                className="input"
                value={row.model}
                onChange={(event) => patch(index, { model: event.target.value })}
              >
                <option value="">— selecione —</option>
                {(row.models.length ? row.models : [row.model].filter(Boolean)).map((model) => (
                  <option key={model} value={model}>
                    {model}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-1">
              <button type="button" className="btn-secondary !px-2 !py-2" title="Subir prioridade" disabled={index === 0} onClick={() => move(index, -1)}>
                <ChevronUp className="h-4 w-4" />
              </button>
              <button
                type="button"
                className="btn-secondary !px-2 !py-2"
                title="Descer prioridade"
                disabled={index === rows.length - 1}
                onClick={() => move(index, 1)}
              >
                <ChevronDown className="h-4 w-4" />
              </button>
              <button
                type="button"
                className="btn-secondary !px-2 !py-2"
                title="Testar API"
                disabled={row.testing}
                onClick={async () => {
                  const result = await testRow(index);
                  if (result?.ok) toast.success(`Provedor ${index + 1} respondeu (${result.model ?? row.model}).`);
                  else toast.error(`Provedor ${index + 1} falhou: ${result?.error ?? 'erro desconhecido'}`);
                }}
              >
                {row.testing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Zap className="h-4 w-4" />}
              </button>
              <button type="button" className="btn-secondary !px-2 !py-2" title="Remover provedor" onClick={() => removeRow(index)}>
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

/** Normaliza o valor vindo da API para as linhas do formulário. */
function normalize(value) {
  const list = Array.isArray(value) ? value : [];
  return list.map((entry) => ({
    provider: entry?.provider ?? 'openai',
    apiKey: entry?.apiKey ?? '',
    model: entry?.model ?? '',
    models: entry?.model ? [entry.model] : [],
    modelsLoading: false,
    testing: false,
  }));
}