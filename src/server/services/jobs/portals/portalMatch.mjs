/**
 * JobFinder — match de vagas com a API de IA.
 *
 * Regra de ouro (0.1.44): o match é SEMPRE calculado pela CASCATA de
 * provedores configurada em Configurações (llmProviders ordenados por
 * prioridade — OpenAI, Anthropic, DeepSeek, NVIDIA NIM, Google Gemini). A
 * chamada é sequencial: o primeiro provedor que responde é usado; se ele
 * falhar, o próximo é chamado automaticamente (failover).
 *
 * NÃO existe fallback local (TF-IDF), heurística offline nem simulação:
 * sem provedor configurado o match falha com erro claro — nada de score
 * inventado.
 *
 * O prompt enviado contém o texto do currículo e a descrição da vaga; a
 * resposta preenche matchScore (0-100), missingSkills e matchSummary.
 */

import { generateText } from '../../llm/cascade.mjs';
import { hasUsableProvider } from '../../llm/cascade.mjs';
import { HttpError } from '../../../middleware/errors.mjs';

const SYSTEM_PROMPT =
  'Você é um avaliador de candidaturas. Compare o currículo com a vaga e ' +
  'responda APENAS com JSON válido: {"score":0-100,"missingSkills":["..."],' +
  '"matchedSkills":["..."],"matchSummary":"parágrafo em português explicando o score"}';

/**
 * Marca uma vaga com a API de IA. Falha (sem chave, sem rede, resposta
 * inválida) devolve HTTPError com mensagem acionável — nunca um score
 * fabricado por heurística local. Sem currículo salvo não há o que
 * comparar: score 0 com aviso, sem chamar a API.
 * @param {object} ctx { config }
 * @param {object} resume resume.json parseado (texto cru do currículo)
 * @param {object} job vaga { title, company, description }
 * @returns {Promise<{ matchScore:number, missingSkills:string[], matchedSkills:string[], matchSummary:string, source:'llm'|'none' }>}
 */
export async function matchJobWithLLM(ctx, resume, job) {
  if (!resume?.text) {
    return {
      matchScore: 0,
      missingSkills: [],
      matchedSkills: [],
      matchSummary: 'Envie seu currículo para ver o match.',
      source: 'none',
    };
  }
  if (!hasUsableProvider(ctx?.config)) {
    throw new HttpError(
      503,
      'llm_key_required',
      'Necessário configurar ao menos um provedor de IA com API key em Configurações → Provedores de IA para calcular o match.'
    );
  }

  let text;
  try {
    ({ text } = await generateText(ctx.config, {
      system: SYSTEM_PROMPT,
      prompt: `CURRÍCULO:\n${String(resume.text).slice(0, 6000)}\n\nVAGA:\n${job?.title ?? ''} — ${job?.company ?? ''}\n${String(job?.description ?? '').slice(0, 4000)}`,
    }));
  } catch (err) {
    throw new HttpError(502, 'llm_unavailable', `Não foi possível consultar a IA para calcular o match: ${err?.message ?? String(err)}`);
  }

  const parsed = parseMatchJson(text);
  if (!parsed || typeof parsed.score !== 'number') {
    throw new HttpError(502, 'llm_invalid_response', 'A IA não devolveu um JSON de match válido (score numérico, missingSkills e matchSummary).');
  }

  return {
    matchScore: clampScore(parsed.score),
    missingSkills: toStringArray(parsed.missingSkills),
    matchedSkills: toStringArray(parsed.matchedSkills),
    matchSummary: typeof parsed.matchSummary === 'string' ? parsed.matchSummary : '',
    source: 'llm',
  };
}

/** Extrai o JSON da resposta da IA (tolera bloco ```json). */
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

/** Array de strings validado (ignora entradas não-string). */
function toStringArray(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
}

/**
 * Resposta para pergunta aberta do formulário ("Por que quer trabalhar aqui?").
 * Sem chave configurada devolve string vazia — o campo fica para intervenção
 * manual (nada é inventado).
 */
export async function answerOpenQuestion(config, { question, job, resume }) {
  if (!hasUsableProvider(config)) return '';
  try {
    const { text } = await generateText(config, {
      system:
        'Você escreve respostas curtas (máx. 400 caracteres), profissionais e específicas para ' +
        'formulários de candidatura, em português, com base no currículo e a vaga.',
      prompt: `PERGUNTA: ${String(question ?? '').slice(0, 500)}\n\nVAGA: ${job?.title ?? ''} — ${job?.company ?? ''}\n${String(job?.description ?? '').slice(0, 1500)}\n\nCURRÍCULO:\n${String(resume?.text ?? '').slice(0, 3000)}`,
    });
    return String(text ?? '').trim().slice(0, 1200);
  } catch {
    return ''; // IA indisponível: o campo fica sem resposta (intervenção manual)
  }
}