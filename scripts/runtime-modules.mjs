/**
 * JobFinder — integridade do node_modules do runtime (módulo PURO, sem
 * side effects: pode ser importado por testes e pelo launcher).
 *
 * Forense 0.1.47: uma cópia parcial do node_modules passava pelo teste
 * antigo ("express existe") e o servidor morria no boot com
 * `Cannot find module 'ms'` — o express carrega debug→ms em tempo de
 * import e o elo `ms` tinha ficado fora da cópia. A validação passou a
 * ser PROFUNDA: qualquer um destes ausente = cópia considerada incompleta
 * (e o instalador cai para o npm, que traz a árvore completa).
 */
import fs from 'node:fs';
import path from 'node:path';

/** Módulos que o servidor precisa para SUBIR. */
export const REQUIRED_RUNTIME_MODULES = [
  'express', // servidor HTTP
  'debug', // logger do express
  'ms', // dependência do debug (o elo que sumia)
  'body-parser', // middleware do express 5
  'mammoth', // DOCX do currículo
  'pdfjs-dist', // PDF do currículo
  'playwright', // motor das candidaturas
];

/**
 * Módulos ausentes no node_modules do runtime (vazio = cópia íntegra).
 * @param {string} runtimeRoot raiz do runtime (contém node_modules/)
 * @returns {string[]} nomes ausentes, na ordem declarada
 */
export function missingRuntimeModules(runtimeRoot) {
  const modules = path.join(runtimeRoot, 'node_modules');
  return REQUIRED_RUNTIME_MODULES.filter((name) => !fs.existsSync(path.join(modules, name, 'package.json')));
}