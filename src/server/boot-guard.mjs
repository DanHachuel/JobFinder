/**
 * JobFinder — boot guard (resiliência de processo, 0.1.41).
 *
 * Importado PRIMEIRO (antes de qualquer outro módulo) pelo servidor
 * (index.mjs) e pelo worker (worker.mjs). Por que antes: uma falha de
 * MODULE_NOT_FOUND/sintaxe/import quebraria o processo durante o CARREGAMENTO
 * dos módulos — ou seja, antes de qualquer handler instalado dentro de start().
 * O sintoma dessa era exatamente o "[jobfinder] servidor encerrou (code 1)"
 * sem uma única linha de diagnóstico.
 *
 * O que este módulo garante:
 *   1. `uncaughtException`  -> stack COMPLETA no terminal + <dataDir>/<log>
 *   2. `unhandledRejection`-> registrada com stack; o processo NÃO morre
 *      (uma promise solta não pode derrubar o app — Node >= 15 morre por
 *      padrão, e foi assim que o servidor "morria sozinho" após o banner)
 *   3. `EPIPE` em stdout/stderr ignorado (terminal hostil: MobaXterm, pipe
 *      redirecionado, janela fechada no X)
 *   4. `server-error.log` escrito de forma SINCRONA antes de sair — o log
 *      assíncrono se perdia quando o processo morria em seguida (forense
 *      0.1.40: crash intermitente sem artefato em disco)
 *
 * Nenhuma dependência externa: só node:fs/path/os. Nada aqui importa o app.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

/**
 * Nome do arquivo de erro, detectado pelo entrypoint do processo:
 *   worker.mjs -> worker-error.log | qualquer outro -> server-error.log
 * (ler argv é à prova de env: funciona igual pelo launcher, pelo npx ou
 * rodando o arquivo diretamente).
 */
function detectLogName() {
  const entry = process.argv[1] ? path.basename(process.argv[1]) : '';
  return entry === 'worker.mjs' ? 'worker-error.log' : 'server-error.log';
}

const LOG_NAME = process.env.JOBFINDER_BOOT_GUARD_LOG ?? detectLogName();

/** Diretório de dados resolvido sem depender de paths.mjs (que pode falhar). */
function dataDir() {
  if (process.env.JOBFINDER_DATA_DIR) return path.resolve(process.env.JOBFINDER_DATA_DIR);
  if (process.env.JOBFINDER_HOME) return path.resolve(process.env.JOBFINDER_HOME);
  return path.join(os.homedir(), '.jobfinder');
}

/**
 * Escreve a falha em disco de forma SINCRONA (melhor esforço: um disco
 * travado não pode impedir a stack de aparecer no terminal).
 */
function writeCrash(scope, reason) {
  const message = reason instanceof Error ? reason.message : String(reason);
  const stack = reason instanceof Error ? reason.stack : undefined;
  const line = `${new Date().toISOString()} ${scope}: ${message}${stack ? `\n${stack}` : ''}\n`;
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.appendFileSync(path.join(dataDir(), LOG_NAME), line, 'utf8');
  } catch {
    /* disco indisponível: o terminal ainda tem a stack */
  }
  return message;
}

let guardInstalled = false;

export function installBootGuard() {
  if (guardInstalled) return;
  guardInstalled = true;

  process.on('uncaughtException', (err) => {
    const message = writeCrash('uncaught exception — encerrando', err);
    console.error('[jobfinder] uncaught exception — stack completa:');
    console.error(err?.stack ?? err?.message ?? String(err));
    // Saindo com código 1 de forma explícita: o launcher/supervisor reinicia
    // e a stack fica em server-error.log para diagnóstico.
    process.exit(1);
  });

  process.on('unhandledRejection', (reason) => {
    const message = writeCrash('unhandled promise rejection ignorada', reason);
    console.error(`[jobfinder] unhandled promise rejection ignorada: ${message}`);
    if (reason instanceof Error && reason.stack) console.error(reason.stack);
    // NÃO sai: o servidor continua no ar (regra de ouro do runtime-guard).
  });

  for (const stream of [process.stdout, process.stderr]) {
    stream?.on?.('error', (err) => {
      if (err?.code === 'EPIPE') return; // terminal/pipe fechado: seguir trabalhando
      writeCrash(`stdio error (${err?.code ?? 'desconhecido'})`, err);
    });
  }

  process.on('exit', (code) => {
    if (code === 0) return;
    try {
      fs.appendFileSync(
        path.join(dataDir(), LOG_NAME),
        `${new Date().toISOString()} processo encerrou com code=${code}\n`,
        'utf8'
      );
    } catch {
      /* melhor esforço */
    }
  });
}

// Auto-instala na importação: este módulo existe para isso.
installBootGuard();