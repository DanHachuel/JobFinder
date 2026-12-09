/**
 * tests/test_llm_cascade.js — Cascata de redundância LLM (0.1.44).
 *
 * Contratos verificados por COMPORTAMENTO (servidor HTTP local fazendo o
 * papel dos provedores — nada de mock do módulo sob teste):
 *   1. um único provedor configurado responde e o texto volta
 *   2. FAILOVER: prioridade 1 falha (500) -> prioridade 2 responde
 *   3. a cascata é SEQUENCIAL (nunca dois provedores ao mesmo tempo)
 *   4. todos falhando -> AllLLMProvidersFailed com o histórico de tentativas
 *   5. sem provedor configurado -> erro claro (não inventa texto)
 *   6. a lista é ordenada por `priority` (a ordem do array não importa)
 *   7. chat Google (generateContent) é parseado no contrato certo
 *   8. listModels: OpenAI-compatible (NVIDIA), Google e sem chave
 *
 * Rodar com: node --test tests/test_llm_cascade.js
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

import {
  generateText,
  normalizeProviderList,
  hasUsableProvider,
  AllLLMProvidersFailed,
} from '../src/server/services/llm/cascade.mjs';
import { listModels, providerChat, resolveSettings } from '../src/server/services/llm/providers.mjs';

/** Sobe um servidor OpenAI-compatible com roteamento por modelo. */
function startFakeProvider(handler) {
  const server = http.createServer(async (req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', async () => {
      const parsed = body ? JSON.parse(body) : {};
      const { status, payload, delayMs } = await handler(req.url, parsed);
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

const okOpenAi = (text) => ({
  status: 200,
  payload: { choices: [{ message: { content: text } }], usage: { total_tokens: 1 } },
});

test('cascata: um único provedor configurado devolve o texto', async () => {
  const { server, port } = await startFakeProvider(() => okOpenAi('texto do provedor 1'));
  try {
    const config = { llmProviders: [{ provider: 'openai', apiKey: 'k', model: 'm', baseUrl: `http://127.0.0.1:${port}/v1`, priority: 1 }] };
    const out = await generateText(config, { prompt: 'oi' });
    assert.equal(out.text, 'texto do provedor 1');
    assert.equal(out.provider, 'openai');
    assert.equal(out.attempts, 1);
  } finally {
    server.close();
  }
});

test('cascata: falha na prioridade 1 aciona a prioridade 2 (failover real)', async () => {
  const seen = [];
  const { server, port } = await startFakeProvider((url, parsed) => {
    seen.push(parsed.model);
    if (parsed.model === 'modelo-ruim') return { status: 500, payload: { error: { message: 'cota estourada' } } };
    return okOpenAi('texto do provedor 2');
  });
  try {
    const config = {
      llmProviders: [
        { provider: 'openai', apiKey: 'k1', model: 'modelo-ruim', baseUrl: `http://127.0.0.1:${port}/v1`, priority: 1 },
        { provider: 'deepseek', apiKey: 'k2', model: 'modelo-bom', baseUrl: `http://127.0.0.1:${port}/v1`, priority: 2 },
      ],
    };
    const out = await generateText(config, { prompt: 'oi' });
    assert.equal(out.text, 'texto do provedor 2', 'o segundo provedor respondeu');
    assert.equal(out.provider, 'deepseek');
    assert.equal(out.attempts, 2);
    assert.deepEqual(seen, ['modelo-ruim', 'modelo-bom'], 'as chamadas foram sequenciais e na ordem');
  } finally {
    server.close();
  }
});

test('cascata: é sequencial — nenhuma chamada simultânea', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const { server, port } = await startFakeProvider(async () => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 40));
    inFlight -= 1;
    return okOpenAi('ok');
  });
  try {
    const config = {
      llmProviders: [
        { provider: 'openai', apiKey: 'k', model: 'a', baseUrl: `http://127.0.0.1:${port}/v1`, priority: 1 },
        { provider: 'openai', apiKey: 'k', model: 'b', baseUrl: `http://127.0.0.1:${port}/v1`, priority: 2 },
        { provider: 'openai', apiKey: 'k', model: 'c', baseUrl: `http://127.0.0.1:${port}/v1`, priority: 3 },
      ],
    };
    const out = await generateText(config, { prompt: 'oi' });
    assert.equal(out.text, 'ok');
    assert.equal(maxInFlight, 1, 'nunca duas chamadas LLM ao mesmo tempo');
  } finally {
    server.close();
  }
});

test('cascata: todos falham -> AllLLMProvidersFailed com histórico', async () => {
  const { server, port } = await startFakeProvider(() => ({ status: 503, payload: { error: { message: 'fora do ar' } } }));
  try {
    const config = {
      llmProviders: [
        { provider: 'openai', apiKey: 'k', model: 'a', baseUrl: `http://127.0.0.1:${port}/v1`, priority: 1 },
        { provider: 'nvidia', apiKey: 'k', model: 'b', baseUrl: `http://127.0.0.1:${port}/v1`, priority: 2 },
      ],
    };
    await assert.rejects(
      () => generateText(config, { prompt: 'oi' }),
      (err) => {
        assert.ok(err instanceof AllLLMProvidersFailed, 'erro do tipo AllLLMProvidersFailed');
        assert.equal(err.attempts.length, 2);
        assert.match(err.message, /openai/);
        assert.match(err.message, /nvidia/);
        return true;
      }
    );
  } finally {
    server.close();
  }
});

test('cascata: sem provedor configurado -> erro claro, nada inventado', async () => {
  await assert.rejects(
    () => generateText({ llmProviders: [] }, { prompt: 'oi' }),
    /Nenhum provedor de IA configurado/
  );
  assert.equal(hasUsableProvider({ llmProviders: [{ provider: 'openai', apiKey: '' }] }), false);
  assert.equal(hasUsableProvider({ llmProviders: [{ provider: 'openai', apiKey: 'k' }] }), true);
});

test('cascata: a ordem vem de `priority`, não da posição no array', async () => {
  const seen = [];
  const { server, port } = await startFakeProvider((url, parsed) => {
    seen.push(parsed.model);
    return okOpenAi('ok');
  });
  try {
    const config = {
      llmProviders: [
        { provider: 'openai', apiKey: 'k', model: 'segundo', baseUrl: `http://127.0.0.1:${port}/v1`, priority: 2 },
        { provider: 'openai', apiKey: 'k', model: 'primeiro', baseUrl: `http://127.0.0.1:${port}/v1`, priority: 1 },
      ],
    };
    await generateText(config, { prompt: 'oi' });
    assert.equal(seen[0], 'primeiro', 'priority 1 foi chamado primeiro');
    const normalized = normalizeProviderList(config.llmProviders);
    assert.deepEqual(normalized.map((p) => p.model), ['primeiro', 'segundo']);
  } finally {
    server.close();
  }
});

test('google: chat generateContent é parseado no contrato certo', async () => {
  const { server, port } = await startFakeProvider(() => ({
    status: 200,
    payload: { candidates: [{ content: { parts: [{ text: 'resposta do gemini' }] } }] },
  }));
  try {
    const settings = resolveSettings({ provider: 'google', apiKey: 'k', model: 'gemini-1.5-pro', baseUrl: `http://127.0.0.1:${port}` });
    const out = await providerChat(settings, { system: 'sistema', prompt: 'oi' });
    assert.equal(out.text, 'resposta do gemini');
  } finally {
    server.close();
  }
});

test('listModels: OpenAI-compatible (NVIDIA), Google e sem chave', async () => {
  const { server, port } = await startFakeProvider((url) =>
    // Google distingue-se pelo `?key=` na listagem; OpenAI-compatible usa /models puro.
    url.includes('key=')
      ? { status: 200, payload: { models: [{ name: 'models/gemini-1.5-pro' }, { name: 'models/gemini-1.5-flash' }] } }
      : { status: 200, payload: { data: [{ id: 'meta/llama-3.1-70b-instruct' }, { id: 'nvidia/nemotron' }] } }
  );
  try {
    // NVIDIA (OpenAI-compatible) — endpoint real apontado para o servidor local.
    const nvidia = await listModels('nvidia', 'chave', { baseUrl: `http://127.0.0.1:${port}/v1` });
    assert.deepEqual(nvidia, ['meta/llama-3.1-70b-instruct', 'nvidia/nemotron']);

    // Google — endpoint próprio (generateContent/models).
    const google = await listModels('google', 'chave', { baseUrl: `http://127.0.0.1:${port}` });
    assert.deepEqual(google, ['gemini-1.5-pro', 'gemini-1.5-flash']);

    // Sem chave: modelos conhecidos do provedor (a UI popula o dropdown).
    const semChave = await listModels('nvidia', '');
    assert.ok(semChave.includes('meta/llama-3.1-70b-instruct'));
  } finally {
    server.close();
  }
});