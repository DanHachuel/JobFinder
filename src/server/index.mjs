/**
 * JobFinder — server entrypoint.
 *
 * Starts the local API + UI server. Normally launched by scripts/cli.mjs
 * (`jobfinder`), but can also be run directly: `node src/server/index.mjs`.
 *
 * Env:
 *   JOBFINDER_DATA_DIR   data directory (default ~/.jobfinder)
 *   JOBFINDER_PORT       port (default 4040, or config.json "port")
 *   JOBFINDER_HOST       bind address (default 127.0.0.1, or config.json "host")
 
 */
// PRIMEIRO import do processo: registra os handlers de crash ANTES de
// qualquer outro módulo carregar (uma falha de import mataria o servidor
// durante o carregamento, sem diagnóstico nenhum — o "code 1" silencioso).
import './boot-guard.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import { createApp } from './app.mjs';
import { createContext } from './context.mjs';
import { resolveDataDir, UI_DIST } from './paths.mjs';
import { spawnWorker } from './workerRuntime.mjs';

/** ESM-safe package.json reader: resolved from THIS file, never from cwd. */
const require = createRequire(import.meta.url);

/**
 * Logger used by the global process handlers below. Assigned by start():
 * the handlers are registered before the context exists, but they only
 * ever fire once the server is running.
 */
let activeLogger = null;
let resilienceInstalled = false;

/**
 * Process resilience — installed before anything else can fail.
 *
 * The server keeps the Node event loop open through its listening socket
 * for as long as it runs. What can still kill the process *silently*
 * (terminal returns to the prompt, no visible reason):
 *
 *  1. unhandledRejection — since Node 15 an unhandled promise rejection
 *     terminates the process immediately (exit 1). Any floating promise
 *     (services, workers, storage) rejecting on the user's machine would
 *     therefore take the whole app down right after the startup banner.
 *  2. EPIPE on stdio — when the shell/pipe behind the inherited
 *     stdout/stderr disappears (Windows terminals, MobaXterm, output
 *     redirection), the next console.log throws an unhandled 'error'
 *     event on process.stdout and the process dies without a message.
 *  3. uncaughtException — must never be swallowed silently; log it and
 *     exit loudly instead of vanishing without a trace.
 */
function installProcessResilience() {
  if (resilienceInstalled) return;
  resilienceInstalled = true;

  // Keep the process alive after a stray async failure instead of dying
  // silently right after startup.
  process.on('unhandledRejection', (reason) => {
    const message = reason instanceof Error ? `${reason.message}` : String(reason);
    activeLogger?.error('startup', 'unhandled promise rejection ignored', {
      message,
      stack: reason instanceof Error ? reason.stack : undefined,
    });
    console.error(`[jobfinder] unhandled promise rejection ignored: ${message}`);
  });

  process.on('uncaughtException', (err) => {
    // Expor SEMPRE a stack completa: "servidor encerrou com code 1" sozinho
    // não diagnostica nada (forense 0.1.31). O stack vai para o log do
    // jobfinder.log E para o terminal.
    activeLogger?.error('startup', 'uncaught exception — shutting down', {
      message: err?.message,
      stack: err?.stack,
    });
    console.error('[jobfinder] uncaught exception — stack completa:');
    console.error(err?.stack ?? err?.message ?? String(err));
    process.exit(1);
  });

  // A closed/broken stdout (EPIPE) must not kill the server: the server
  // keeps running headless and stays reachable at http://127.0.0.1:PORT.
  for (const stream of [process.stdout, process.stderr]) {
    stream?.on?.('error', (err) => {
      if (err?.code === 'EPIPE') return;
      activeLogger?.error('startup', 'stdio error', { code: err?.code, message: err?.message });
    });
  }
}

/**
 * Version source, in order:
 *   1. JOBFINDER_VERSION (set by the launcher, which reads package.json from
 *      its own location — always correct)
 *   2. package.json resolved relative to THIS module
 *
 * `process.cwd()` is NEVER used: under `npx` the cwd is the user's directory
 * (MobaXterm home, a random PowerShell path), so a cwd-relative read fails and
 * the server silently reports 0.0.00.
 */
function readPkgVersion() {
  const fromEnv = process.env.JOBFINDER_VERSION;
  try {
    const pkg = fromEnv ? { version: fromEnv } : require('../../package.json');
    const resolved = pkg.version;
    if (!resolved || resolved === '0.0.00') throw new Error('versao vazia');
    return { visual: resolved, npm: resolved.split('.').map((p) => String(Number(p))).join('.') };
  } catch {
    const fallback = '0.0.00';
    console.error(`[jobfinder] nao foi possivel ler a versao do package.json (env=${fromEnv ? 'set' : 'unset'}) — usando ${fallback}`);
    return { visual: fallback, npm: '0.0.0' };
  }
}

/**
 * Module-level handle: start() returns it, but the entrypoint discards it.
 * Keeping the reference here guarantees the http.Server object itself can
 * never be collected while the app is serving.
 */
let moduleScopeServer = null;

export async function start() {
  installProcessResilience();

  const dataDir = resolveDataDir();

  // Inicialização de estado NUNCA deve matar o servidor: um JSON corrompido
  // ou travado pelo Windows (EPERM/EBUSY) é tratado pelo próprio store
  // (backup + arquivo limpo). Se ainda assim algo falhar, a stack completa
  // vai para server-error.log e o terminal — e o servidor insiste em subir
  // com um contexto mínimo para a UI responder (o diagnóstico fica visível).
  let context;
  try {
    context = createContext(dataDir);
  } catch (err) {
    activeLogger?.error('startup', 'falha ao inicializar o estado', {
      message: err?.message,
      stack: err?.stack,
    });
    console.error('[jobfinder] falha ao inicializar o estado — stack completa:');
    console.error(err?.stack ?? err?.message ?? String(err));
    try {
      fs.appendFileSync(
        path.join(dataDir, 'server-error.log'),
        `${new Date().toISOString()} createContext falhou: ${err?.message}\n${err?.stack}\n`,
        'utf8'
      );
    } catch {
      /* disco indisponível: o terminal já tem a stack */
    }
    // Sem estado não há API: falha alto e explícita (não "some").
    process.exit(1);
  }
  const { store, logger, config, auth } = context;
  activeLogger = logger;

  let app;
  try {
    app = await createApp(context);
  } catch (err) {
    logger.error('startup', 'falha ao montar a aplicacao', { message: err?.message, stack: err?.stack });
    console.error('[jobfinder] falha ao montar a aplicacao — stack completa:');
    console.error(err?.stack ?? err?.message ?? String(err));
    process.exit(1);
  }

  const port = Number(process.env.JOBFINDER_PORT) || Number(config.port) || 4040;
  const host = process.env.JOBFINDER_HOST || config.host || '127.0.0.1';

  const { visual, npm } = readPkgVersion();

  const server = app.listen(port, host, () => {
    const shown = host === '0.0.0.0' ? 'localhost' : host;
    logger.info('startup', 'server listening', { host, port, dataDir, version: visual });
    console.log(`JobFinder v${visual} listening on http://${shown}:${port}`);
    if (!fs.existsSync(path.join(UI_DIST, 'index.html'))) {
      console.log('(UI build not found — run "npm run build" or use "npm run dev")');
    }
    console.log(`Data directory: ${dataDir}`);
    // Credentials are NEVER printed to the terminal (security): the local
    // account is managed in the UI (Configurações → Segurança). A dangling
    // `Login:` line here leaked the default e-mail/password to every console.
  });

  // Pin the server handle: the listening socket keeps the event loop (and
  // therefore the process) open for as long as the app runs. Holding the
  // reference at module and global scope also guarantees it can never be
  // collected while the app is serving.
  moduleScopeServer = server;
  globalThis.__jobfinder = { app, server, context };

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${port} is already in use. Start JobFinder with another port:`);
      console.error(`  node scripts/cli.mjs start --port ${port + 1}`);
    } else {
      console.error('Server error:', err.message);
    }
    process.exit(1);
  });

  // Time-based automation (scheduled posts, DM cascades, inbox monitoring)
  // runs in the standalone background worker process (src/server/worker.mjs).
  // Desde a 0.1.17 o servidor É o daemon: o launcher já morreu, então quem
  // spawna e supervisiona o worker é este processo.
  let shuttingDown = false;
  let worker = null;
  let workerRestarts = 0;

  const startWorker = () => {
    // JOBFINDER_TAKEOVER: o servidor acabou de subir — heartbeat velha de pid
    // reciclado não pode bloquear este spawn.
    // A resolução do entry recusa o cache do npx (0.1.22): a falha NÃO pode
    // derrubar o servidor — registra e o restart tenta de novo em 3 s.
    let spawned;
    try {
      spawned = spawnWorker({ env: { JOBFINDER_DATA_DIR: dataDir, JOBFINDER_TAKEOVER: '1' } });
    } catch (err) {
      logger.error('worker', 'falha ao resolver o worker do runtime', { message: err?.message ?? String(err) });
      return;
    }
    worker = spawned;
    worker.on('exit', (code, signal) => {
      const reason = signal ? `signal ${signal}` : `code ${code}`;
      logger.warn('worker', `worker encerrou (${reason})`, { restarts: workerRestarts });
      // Worker morto NUNCA derruba o servidor: só reinicia (com teto).
      if (!shuttingDown && workerRestarts < 5) {
        workerRestarts += 1;
        setTimeout(startWorker, 3000).unref();
      }
    });
    logger.info('worker', 'worker iniciado pelo servidor', { pid: worker.pid });
  };

  const stopWorker = () => {
    if (worker && worker.exitCode === null && worker.signalCode === null) {
      worker.kill('SIGTERM');
      setTimeout(() => {
        if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL');
      }, 2000).unref();
    }
  };

  if (process.env.JOBFINDER_NO_WORKER === '1') {
    logger.info('worker', 'worker desativado por JOBFINDER_NO_WORKER=1');
  } else {
    startWorker();
  }

  /**
   * ULTIMATE keep-alive guard (0.1.15).
   *
   * The listening socket is the primary guarantee. This is the backstop for
   * the case where something empties the event loop without closing the
   * server: Node fires `beforeExit` right before exiting naturally, and
   * scheduling new work there CANCELS the exit. If that ever happens we now
   * (a) leave a loud forensic trail with the active handles and (b) re-arm a
   * referenced timer so the process cannot vanish silently.
   */
  const armKeepAlive = () => setInterval(() => {}, 60_000);
  let keepAlive = armKeepAlive();
  process.on('beforeExit', (code) => {
    const handles = process.getActiveResourcesInfo?.() ?? [];
    const socketAlive = handles.some((handle) => /server|tcp|socket|pipe/i.test(handle));
    if (shuttingDown) return;
    console.error(
      `[jobfinder] event loop esvaziando (beforeExit code=${code}) — ` +
        `socket do servidor ativo: ${socketAlive}; handles: ${handles.join(', ') || 'NENHUM'}`
    );
    if (!socketAlive && server.listening) {
      console.error('[jobfinder] re-armando o keep-alive para evitar encerramento prematuro.');
      clearInterval(keepAlive);
      keepAlive = armKeepAlive();
    }
  });
  process.on('exit', (code) => {
    console.error(`[jobfinder] processo do servidor encerrando (code=${code}).`);
  });

  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('shutdown', `received ${signal}`);
    // O worker morre com o servidor — nunca fica órfão.
    try {
      stopWorker();
    } catch {
      /* parar o worker é melhor esforço */
    }
    server.close(() => process.exit(0));
    // Never hang on a stuck keep-alive connection: force the exit.
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  // Windows-only signal (Ctrl+Break), e.g. MobaXterm terminals. Registering
  // it elsewhere is a harmless no-op.
  process.on('SIGBREAK', () => shutdown('SIGBREAK'));

  return { app, server, context };
}

const isMain = process.argv[1] ? path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) : false;
if (isMain) {
  await start();
}
