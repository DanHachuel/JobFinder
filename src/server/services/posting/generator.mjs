/**
 * JobFinder — post generator (LLM).
 *
 * Pipeline adapted from the open-source references (Jeezlouis/
 * LinkedIn-Content-System, chussboi96/linkedin-autopost): a theme plus
 * optional instructions become a prompt; the configured LLM returns the
 * draft, which the UI always shows for approval before publishing.
 *
 * Desde a 0.1.44 a geração usa a CASCATA de provedores (llmProviders
 * ordenados por prioridade, com failover sequencial) — ver
 * services/llm/cascade.mjs.
 */
import { generateText, hasUsableProvider } from '../llm/cascade.mjs';
import { HttpError } from '../../middleware/errors.mjs';

export const LINKEDIN_POST_LIMIT = 3000;

const SYSTEM_PROMPT =
  'Voce e um redator profissional especialista em conteudo para LinkedIn. ' +
  'Escreva em portugues do Brasil, texto puro (sem markdown, sem hashtags em excesso, maximo 3 hashtags), ' +
  'tom humano e direto, primeira pessoa, com paragrafos curtos. Nunca use emojis em excesso (maximo 2).';

/** Build the user prompt for a topic. */
export function buildPrompt({ topic, instructions }) {
  const parts = [
    `Tema: ${topic.name}`,
    topic.prompt ? `Diretriz do tema: ${topic.prompt}` : null,
    instructions ? `Instrucoes adicionais do usuario: ${instructions}` : null,
    `Escreva UM post de LinkedIn sobre o tema, entre 900 e 1500 caracteres, terminando com uma pergunta que convide comentarios.`,
  ].filter(Boolean);
  return parts.join('\n');
}

/** Clean the model output (trim, collapse spacing, enforce the limit). */
export function sanitizePostText(raw, limit = LINKEDIN_POST_LIMIT) {
  let text = String(raw ?? '').trim();
  text = text.replace(/```(?:\w+)?/g, '').replace(/\*\*/g, '').replace(/^\s*#{1,6}\s*/gm, '');
  text = text.replace(/\n{3,}/g, '\n\n').trim();
  if (text.length > limit) {
    text = `${text.slice(0, limit - 1).trimEnd()}…`;
  }
  return text;
}

/**
 * Generate a post draft for a topic.
 * @returns {Promise<{ text, provider, model, durationMs }>}
 */
export async function generatePost({ config, topic, instructions }) {
  if (!hasUsableProvider(config)) {
    // HttpError (expose: true): a mensagem chega ao usuário em vez do
    // "Internal server error" genérico do handler central.
    throw new HttpError(
      503,
      'service_unavailable',
      'Nenhum provedor de IA configurado. Cadastre ao menos um provedor com API key em Configurações → Provedores de IA para gerar posts.'
    );
  }
  const prompt = buildPrompt({ topic, instructions });
  const result = await generateText(config, { system: SYSTEM_PROMPT, prompt });
  return {
    text: sanitizePostText(result.text),
    rawLength: result.text.length,
    provider: result.provider,
    model: result.model,
    durationMs: result.durationMs,
    attempts: result.attempts,
  };
}
