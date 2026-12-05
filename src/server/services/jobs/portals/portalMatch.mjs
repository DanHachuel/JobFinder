/**
 * JobFinder — match de vagas com o LLM CONFIGURADO PELO USUÁRIO.
 *
 * NADA de provider hardcoded: o serviço de LLM (services/llm) lê
 * config.llm — provider, modelo, chave e baseUrl definidos na tela de
 * Configurações (OpenAI, DeepSeek, Anthropic, ou qualquer endpoint
 * OpenAI-compatible que o usuário apontar). O JobFinder não força nem
 * depende de provedor local específico.
 *
 * Estratégia em duas camadas:
 *   1. LLM (quando disponível): score 0-100 + lacunas + leitura da vaga
 *   2. Fallback local: matcher TF-IDF (offline, sempre disponível)
 * Falha do LLM NUNCA derruba a busca — cai no fallback e registra.
 */

import { chat } from '../../llm/index.mjs';
import { matchScore as localMatch, recommend } from '../matcher.mjs';

const SYSTEM_PROMPT =
  'Você é um avaliador de candidaturas. Compare o currículo com a vaga e ' +
  'responda APENAS com JSON válido: {"score":0-100,"skillGaps":["..."],"matchedSkills":["..."],' +
  '"recommendation":"frase curta em português"}';

/**
 * Marca uma vaga com o LLM configurado; falha/indisponibilidade -> matcher local.
 * @param {object} ctx { config }
 * @param {object} resume resume.json parseado
 * @param {object} job vaga
 * @returns {Promise<{ matchScore, skillGaps, matchedSkills, recommendation, source: 'llm'|'local', lmmError? }>}
 */
export async function matchJobWithLLM(ctx, resume, job) {
  const local = localMatch(resume, job);
  const base = {
    skillGaps: local.skillGaps,
    matchedSkills: local.matchedSkills,
    recommendation: recommend(local.score),
  };

  const config = ctx?.config;
  const hasCredentials = Boolean(config?.llm?.apiKey);
  if (!resume?.text || !hasCredentials) {
    // Sem credencial configurada: matcher local (não improvisa provider).
    return { ...base, matchScore: local.score, source: hasCredentials ? 'local' : 'local' };
  }

  try {
    const { text } = await chat(config, {
      system: SYSTEM_PROMPT,
      prompt: `CURRÍCULO:\n${String(resume.text).slice(0, 6000)}\n\nVAGA:\n${job?.title ?? ''} — ${job?.company ?? ''}\n${String(job?.description ?? '').slice(0, 4000)}`,
    });
    const parsed = parseMatchJson(text);
    if (!parsed) return { ...base, matchScore: local.score, source: 'local', llmError: 'resposta do LLM não é JSON válido' };
    return {
      matchScore: clampScore(parsed.score ?? local.score),
      skillGaps: Array.isArray(parsed.skillGaps) ? parsed.skillGaps : local.skillGaps,
      matchedSkills: Array.isArray(parsed.matchedSkills) ? parsed.matchedSkills : local.matchedSkills,
      recommendation: parsed.recommendation || recommend(local.score),
      source: 'llm',
    };
  } catch (err) {
    // LLM indisponível (sem chave, sem rede, endpoint errado): local.
    return { ...base, matchScore: local.score, source: 'local', llmError: err?.message ?? String(err) };
  }
}

/** Extrai o JSON da resposta do LLM (tolera bloco ```json). */
export function parseMatchJson(text) {
  const raw = String(text ?? '').trim();
  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  if (!jsonMatch) return null;
  try {
    return JSON.parse(jsonMatch[0]);
  } catch {
    return null;
  }
}

/** Garante score inteiro 0-100. */
export function clampScore(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, n));
}

/**
 * Resposta para pergunta aberta do formulário ("Por que quer trabalhar aqui?").
 * LLM configurado; falha devolve string vazia (o campo fica para intervenção).
 */
export async function answerOpenQuestion(config, { question, job, resume }) {
  const hasCredentials = Boolean(config?.llm?.apiKey);
  if (!hasCredentials) return '';
  try {
    const { text } = await chat(config, {
      system:
        'Você escreve respostas curtas (máx. 400 caracteres), profissionais e específicas para ' +
        'formulários de candidatura, em português, com base no currículo e na vaga.',
      prompt: `PERGUNTA: ${String(question ?? '').slice(0, 500)}\n\nVAGA: ${job?.title ?? ''} — ${job?.company ?? ''}\n${String(job?.description ?? '').slice(0, 1500)}\n\nCURRÍCULO:\n${String(resume?.text ?? '').slice(0, 3000)}`,
    });
    return String(text ?? '').trim().slice(0, 1200);
  } catch {
    return ''; // sem LLM: o campo fica sem resposta (intervenção manual)
  }
}