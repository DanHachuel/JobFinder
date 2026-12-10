#!/usr/bin/env node
/**
 * JobFinder CLI launcher (npx entrypoint) — runtime permanente + foreground.
 *
 * ARQUITETURA (0.1.21, espelha o @danhachuel/pandanews):
 *
 *   1. RUNTIME PERMANENTE. O código do servidor é copiado para
 *      ~/.jobfinder/runtime (src/server + src/ui/dist + package.json). O
 *      Express NUNCA sobe de dentro do cache do npx: no Windows o npx
 *      renomeia/limpa esse cache ao final e o Windows devolve EBUSY quando
 *      um processo vivo segura arquivos lá dentro — o que derrubava o app.
 *
 *   2. FOREGROUND. O launcher prende o terminal (âncora de 24h, sem unref)
 *      e o servidor sobe como filho SEM detach. Ctrl+C encerra tudo
 *      (servidor + worker). Fechar a janela no "X" deixa o servidor em
 *      background (console próprio) — o `jobfinder kill` limpa.
 *
 *   3. LOCK DE PID. ~/.jobfinder/jobfinder.pid registra o PID do servidor
 *      (e do launcher). `kill` encerra por PID (taskkill /PID /T no Windows)
 *      e, como rede de segurança, por quem estiver dono da porta.
 *
 * Comandos:
 *   jobfinder install          cria o esqueleto ~/.jobfinder/ (idempotente)
 *   jobfinder                  inicia em foreground (padrão) — trava o terminal
 *   jobfinder start            alias do padrão
 *   jobfinder kill | stop      encerra a instância (inclusive o zumbi do X)
 *   jobfinder --version | --help
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

import { ensureDataDir, isDataDirHealthy } from '../src/server/storage/bootstrap.mjs';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(__dirname, '..');
const pkg = require('../package.json');

/** Windows: grupo de processos isolado (sinal não mata o pai). */
const CREATE_NEW_PROCESS_GROUP = 0x00000200;

const VISUAL_VERSION = pkg.version;
const NPM_VERSION = String(pkg.version)
  .split('.')
  .map((part) => String(Number(part)))
  .join('.');

/* ------------------------------------------------------------------ *
 * Caminhos: lar estável, runtime permanente, lock de PID              *
 * ------------------------------------------------------------------ */

/** Raiz de instalação estável: JOBFINDER_HOME > JOBFINDER_DATA_DIR > ~/.jobfinder. */
export function resolveHome() {
  if (process.env.JOBFINDER_HOME) return path.resolve(process.env.JOBFINDER_HOME);
  if (process.env.JOBFINDER_DATA_DIR) return path.resolve(process.env.JOBFINDER_DATA_DIR);
  return path.join(os.homedir(), '.jobfinder');
}

export function runtimeDir(home) {
  return path.join(home, 'runtime');
}

export function serverEntry(home) {
  return path.join(runtimeDir(home), 'src', 'server', 'index.mjs');
}

export function pidFilePath(home) {
  return path.join(home, 'jobfinder.pid');
}

/* ------------------------------------------------------------------ *
 * Resiliência do launcher                                            *
 * ------------------------------------------------------------------ */
process.on('unhandledRejection', (reason) => {
  const message = reason instanceof Error ? reason.message : String(reason);
  console.error(`[jobfinder] unhandled promise rejection ignored: ${message}`);
});
process.on('uncaughtException', (err) => {
  console.error('[jobfinder] uncaught exception:', err);
  process.exit(1);
});
for (const stream of [process.stdout, process.stderr]) {
  stream?.on?.('error', (err) => {
    if (err?.code === 'EPIPE') return; // terminal/pipe fechado: seguir working
    console.error(`[jobfinder] stdio error: ${err?.code ?? ''} ${err?.message ?? err}`);
  });
}

/* ------------------------------------------------------------------ *
 * USO                                                                *
 * ------------------------------------------------------------------ */
const USAGE = `
JobFinder — LinkedIn automation platform

Uso:
  jobfinder install           Cria o esqueleto JSON em ~/.jobfinder/ (idempotente)
  jobfinder                   Inicia em FOREGROUND (padrão) — o terminal fica preso
  jobfinder start             Alias do padrão
  jobfinder kill | stop       Encerra a instância (servidor + worker) e libera a porta

Como encerrar:
  Ctrl+C no terminal          encerra tudo e devolve o prompt
  jobfinder kill              para o zumbi (janela fechada no X)

Opcoes:
  --port <n>         Porta (padrão 4040)
  --host <addr>      Endereço (padrão 127.0.0.1)
  --data-dir <path>  Diretório de dados (padrão ~/.jobfinder)
  --debug            Mostra no terminal o diagnóstico da preparação (para suporte)
  --foreground       Aceito por compatibilidade (foreground é o padrão)
  --help             Mostra esta ajuda
  --version          Mostra a versão

Instalação (versão canônica do npm):
  Windows / CMD / MobaXterm:
    npx.cmd --yes --prefer-online @danhachuel/jobfinder@${NPM_VERSION} install
    npx.cmd --yes --prefer-online @danhachuel/jobfinder@${NPM_VERSION}

  Linux / Mac:
    npx --yes --prefer-online @danhachuel/jobfinder@${NPM_VERSION} install
    npx --yes --prefer-online @danhachuel/jobfinder@${NPM_VERSION}

Recomendado no Windows (evita o EBUSY do npx, que limpa o próprio cache):
  npm install -g @danhachuel/jobfinder@${NPM_VERSION}
`;

/**
 * Validação profunda do node_modules do runtime (0.1.48): a lista e o
 * verificador vivem em módulo PURO (`runtime-modules.mjs`) para os testes
 * importarem sem executar o launcher.
 */
import { REQUIRED_RUNTIME_MODULES, missingRuntimeModules } from './runtime-modules.mjs';
export { REQUIRED_RUNTIME_MODULES, missingRuntimeModules };

/** Copia uma pasta sem node_modules (runtime enxuto). */
function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const src = path.join(from, entry.name);
    const dest = path.join(to, entry.name);
    if (entry.isDirectory()) {
      copyTree(src, dest);
    } else {
      fs.copyFileSync(src, dest);
    }
  }
}

/**
 * RUNTIME PERMANENTE: copia src/server + src/ui/dist para ~/.jobfinder/runtime
 * e instala lá as dependências de produção. Só repovula quando falta o
 * entrypoint, quando a versão mudou, quando o package.json do runtime não
 * declara `allowScripts` (correção EALLOWSCRIPTS, 0.1.24) ou quando o
 * node_modules está incompleto (instalação anterior morreu no meio).
 *
 * As dependências são instaladas DENTRO do runtime (nunca um symlink/junction
 * para o cache do npx): é isso que garante que o servidor não segure arquivos
 * dentro do cache — a causa-raiz do EBUSY no Windows.
 *
 * @param {string} home raiz estável
 * @returns {string} caminho do servidor a executar
 */
export function setupRuntime(home) {
  const dest = runtimeDir(home);
  const entry = serverEntry(home);
  const haveVersion = fs.existsSync(path.join(dest, '.version'))
    ? fs.readFileSync(path.join(dest, '.version'), 'utf8').trim()
    : '';
  // AUTO-REPARO (0.1.24): um runtime escrito por versão anterior pode ter
  // um package.json sem `allowScripts` — no npm 11/12 isso é o mecanismo
  // canônico para liberar scripts de instalação, e a flag `--allow-scripts`
  // passou a ser REJEITADA em installs com escopo de projeto (EALLOWSCRIPTS).
  // node_modules sem express = instalação anterior falhou no meio.
  let pkgMissingAllowScripts = false;
  try {
    const currentPkg = JSON.parse(fs.readFileSync(path.join(dest, 'package.json'), 'utf8'));
    pkgMissingAllowScripts = !('allowScripts' in currentPkg);
  } catch {
    pkgMissingAllowScripts = true; // sem package.json legível: repara
  }
  // Validação PROFUNDA (0.1.48): não basta "express existe" — a cópia
  // precisa conter a cadeia inteira (debug/ms/body-parser...).
  const modulesIncomplete = missingRuntimeModules(dest).length > 0;
  const missing = !fs.existsSync(entry);

  if (missing || haveVersion !== VISUAL_VERSION || pkgMissingAllowScripts || modulesIncomplete) {
    // ZERO-TOUCH (regra de produto): o terminal do usuário NÃO mostra o
    // processo de preparação — runtime, cache do npx, node_modules, cópia
    // ou reparo são detalhes de infraestrutura. Uma linha amigável; o
    // diagnóstico completo vai para <home>/runtime-install.log.
    console.log('Preparando o JobFinder...');
    appendInstallLog(dest, `preparando: missing=${missing} têm=${haveVersion || '—'} versão=${VISUAL_VERSION} allowScripts=${pkgMissingAllowScripts ? 'ausente' : 'ok'} modules=${modulesIncomplete ? 'incompleto' : 'ok'}`);
    const tmp = `${dest}.tmp-${process.pid}`;
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
    // Apenas o necessário ao servidor Express: código + UI buildada.
    copyTree(path.join(PKG_ROOT, 'src', 'server'), path.join(tmp, 'src', 'server'));
    const uiDist = path.join(PKG_ROOT, 'src', 'ui', 'dist');
    if (fs.existsSync(uiDist)) {
      copyTree(uiDist, path.join(tmp, 'src', 'ui', 'dist'));
    }
    // package.json enxuto: só o que o servidor precisa. Sem pm2 (ferramenta do
    // launcher, não do runtime) e sem devDependencies. O Playwright é
    // dependência OBRIGATÓRIA desde a 0.1.29 (motor das candidaturas) — entra
    // em `dependencies` e o Chromium é baixado silenciosamente por
    // `ensureChromium` logo após a instalação.
    // `allowScripts` (npm 11/12): NENHUMA das dependências de produção tem
    // preinstall/install/postinstall — verificado com `npm view <pkg> scripts`
    // (express/mammoth só têm lint/test; pdfjs-dist e playwright não têm
    // scripts). Objeto VAZIO é, portanto, a autorização correta e mínima: a
    // instalação não precisa executar nada de terceiros. A flag
    // `--allow-scripts` NÃO é usada: em installs com escopo de projeto ela é
    // rejeitada com EALLOWSCRIPTS — a permissão vive no package.json.
    const runtimePkg = {
      name: pkg.name,
      version: VISUAL_VERSION,
      private: true,
      type: 'module',
      allowScripts: {},
      dependencies: { ...(pkg.dependencies ?? {}) },
    };
    fs.writeFileSync(path.join(tmp, 'package.json'), `${JSON.stringify(runtimePkg, null, 2)}\n`, 'utf8');
    fs.writeFileSync(path.join(tmp, '.version'), `${VISUAL_VERSION}\n`, 'utf8');
    // Swap atômico: no Windows, rename sobre destino existente falha (EPERM).
    fs.rmSync(dest, { recursive: true, force: true });
    fs.renameSync(tmp, dest);
    appendInstallLog(dest, `código copiado para ${dest}`);

    installRuntimeDependencies(dest);
    // Validação da cópia (ação 3): o motor de portais PRECISA chegar ao
    // runtime, senão o servidor do runtime morre com MODULE_NOT_FOUND.
    const requiredModules = [
      'src/server/services/jobs/portals/PortalsRegistry.js',
      'src/server/services/jobs/portals/portalApply.mjs',
      'src/server/services/jobs/portals/LinkedInAdapter.js',
      'src/server/services/jobs/resumeParser.mjs',
    ];
    const missingModules = requiredModules.filter((rel) => !fs.existsSync(path.join(dest, rel)));
    if (missingModules.length) {
      appendInstallLog(dest, `AVISO: módulos ausentes no runtime: ${missingModules.join(', ')}`);
    }
    ensureChromium(dest);
    appendInstallLog(dest, 'runtime pronto');
  }

  return entry;
}

/**
 * Modo debug (flag --debug): com ele, o diagnóstico técnico completo também
 * vai para o TERMINAL. Sem ele, só o arquivo (regra 10 do AGENTS.md — o
 * usuário final nunca vê jargão de infraestrutura).
 */
let DEBUG_MODE = false;

/** Caminho do log de diagnóstico da instalação (<home>/runtime-install.log). */
function installLogPath(runtimeRoot) {
  return path.join(path.dirname(runtimeRoot), 'runtime-install.log');
}

/**
 * Log das tentativas de instalação (diagnóstico do operador, nunca
 * instrução de ação): sempre no arquivo <home>/runtime-install.log; no
 * terminal apenas com --debug.
 */
function appendInstallLog(runtimeRoot, line) {
  const stamped = `${new Date().toISOString()} ${line}`;
  if (DEBUG_MODE) console.log(`  [debug] ${stamped}`);
  try {
    fs.appendFileSync(installLogPath(runtimeRoot), `${stamped}\n`, 'utf8');
  } catch {
    /* log é melhor esforço */
  }
}

/** Sleep síncrono curto ( única opção sem dependência no Node). */
function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    /* Atomics indisponível: segue sem espera */
  }
}

/**
 * npmrc VAZIO em tmp: isola a instalação do runtime do `.npmrc` do
 * operador. Caso real (forense 0.1.26): o home do MobaXterm tinha
 * `allow-scripts=@anthropic-ai/claude-code`; o npm carrega esse arquivo,
 * decide que "allow-scripts foi pedido" e RECUSA o install project-scoped
 * com EALLOWSCRIPTS — mesmo sem nós passarmos flag alguma.
 */
function emptyNpmrc() {
  const file = path.join(os.tmpdir(), 'jobfinder-empty-npmrc');
  try {
    if (!fs.existsSync(file)) fs.writeFileSync(file, '# isolado pelo JobFinder: ignora o .npmrc do operador\n', 'utf8');
    return file;
  } catch {
    return null; // tmp indisponível: segue sem isolamento (tentativa não falha por isso)
  }
}

/**
 * Um `npm install --prefix <runtime>`.
 * SEM `--allow-scripts`: em instalações com escopo de projeto o npm 11/12
 * rejeita a flag (EALLOWSCRIPTS) — a permissão de scripts vive no campo
 * `allowScripts` do package.json do runtime.
 * @param {string} runtimeRoot
 * @param {string[]} extraArgs argumentos extras da tentativa (ex.: --ignore-scripts)
 * @returns {boolean} true quando o npm saiu limpo
 */
function runRuntimeInstall(runtimeRoot, extraArgs = []) {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  // Preloads do operador (NODE_OPTIONS) não vazam para o npm: um
  // --require de teste/sessão quebraria a instalação do runtime.
  const { NODE_OPTIONS: _appPreloads, ...cleanEnv } = process.env;
  // `--userconfig` isola do .npmrc do operador (a config dele pode
  // carregar `allow-scripts` de outra ferramenta e o npm 11/12 então
  // RECUSA o install — EALLOWSCRIPTS, forense 0.1.26).
  const npmrc = emptyNpmrc();
  const registry = process.env.JOBFINDER_NPM_REGISTRY;
  const args = ['install', '--prefix', runtimeRoot, '--omit=dev', '--no-audit', '--no-fund'];
  if (npmrc) args.push('--userconfig', npmrc);
  if (registry) args.push('--registry', registry);
  const result = spawnSync(npm, [...args, ...extraArgs], {
    // `shell: true` é obrigatório no Windows: .cmd/.bat não executam sem ele
    // desde o Node 18.20 (spawn falha com EINVAL).
    windowsHide: true,
    shell: process.platform === 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    env: cleanEnv,
  });
  const out = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
  if (result.error || result.status !== 0) {
    appendInstallLog(runtimeRoot, `tentativa falhou (args=${extraArgs.join(' ') || 'padrão'}): ${result.error?.message ?? out}`.slice(0, 2000));
    return false;
  }
  if (out) appendInstallLog(runtimeRoot, `tentativa ok (args=${extraArgs.join(' ') || 'padrão'}): ${out}`.slice(0, 1000));
  return true;
}

/**
 * Fallback local: copia o node_modules já baixado junto com o pacote —
 * à prova de rede, antivírus e permissão do npm (tudo já está em disco).
 *
 * DUAS origens (forense 0.1.26): dentro do pacote (`<pkg>/node_modules`,
 * dev/repo) e no diretório PAI (`<instalador>/node_modules`, cenário
 * `npx`: o npm instala as deps ao lado do pacote, não dentro dele). A
 * busca apenas dentro do pacote era o bug que fazia a cópia "não estar
 * disponível" em todo install via npx.
 *
 * EBUSY/EPERM (Windows: antivírus/painel segurando o arquivo) recebem
 * espera + nova tentativa — o SO costuma liberar o handle em segundos.
 *
 * @param {string} runtimeRoot
 * @returns {boolean} true quando o módulo essencial (express) está no lugar
 */
function copyNodeModulesFromPackage(runtimeRoot) {
  const sources = [
    path.join(PKG_ROOT, 'node_modules'),
    // cenário npx: <hash>/node_modules/@danhachuel/jobfinder — o diretório
    // do instalador (com as deps) é o node_modules DOIS níveis acima.
    path.join(PKG_ROOT, '..', '..'),
  ];
  const src = sources.find((dir) => fs.existsSync(path.join(dir, 'express', 'package.json')));
  if (!src) {
    appendInstallLog(runtimeRoot, `cópia indisponível: node_modules não encontrado em ${sources.join(' nem em ')}`);
    return false;
  }
  const dest = path.join(runtimeRoot, 'node_modules');
  const RETRIES = 3;
  for (let attempt = 1; attempt <= RETRIES; attempt += 1) {
    try {
      fs.rmSync(dest, { recursive: true, force: true });
      fs.cpSync(src, dest, { recursive: true, force: true });
      // Validação PROFUNDA (0.1.48): a cópia só conta se a cadeia inteira
      // chegou. Uma cópia que deixa `ms` de fora devolve false — e o
      // instalador cai para o npm, reinstalando as transitivas.
      const gaps = missingRuntimeModules(runtimeRoot);
      const ok = gaps.length === 0;
      appendInstallLog(
        runtimeRoot,
        ok
          ? `cópia do node_modules (${src}): ok (${REQUIRED_RUNTIME_MODULES.length} módulos validados)`
          : `cópia do node_modules (${src}): incompleta — faltando ${gaps.join(', ')}`
      );
      return ok;
    } catch (err) {
      const lock = /EBUSY|EPERM|EACCES/i.test(err?.message ?? '');
      appendInstallLog(runtimeRoot, `cópia falhou (tentativa ${attempt}/${RETRIES}, lock=${lock}): ${err?.message ?? err}`);
      if (attempt < RETRIES) sleepSync(1000); // 1s para o SO liberar o handle
    }
  }
  return false;
}

/**
 * Instala as dependências de produção dentro do runtime — ZERO-TOUCH.
 * Ordem (instantânea primeiro): o `npx`/instalador JÁ baixou o node_modules
 * do pacote, então a cópia local é imediata e à prova de rede/antivírus.
 * O npm só corre se a cópia não estiver disponível.
 *   1. cópia do node_modules do pacote (instantâneo, offline)
 *   2. npm install --prefix <runtime>
 *   3. npm install --prefix <runtime> --ignore-scripts
 * Logs de diagnóstico vão para <home>/runtime-install.log; o terminal só
 * vê a mensagem única de setupRuntime.
 */
function installRuntimeDependencies(runtimeRoot) {
  // Cópia profunda íntegra? Então não há nada a fazer (caminho instantâneo).
  if (missingRuntimeModules(runtimeRoot).length === 0) return true;

  if (copyNodeModulesFromPackage(runtimeRoot)) return true;
  if (runRuntimeInstall(runtimeRoot)) return true;
  if (runRuntimeInstall(runtimeRoot, ['--ignore-scripts'])) return true;

  // Falha aqui é fatal (sem dependências o servidor não sobe). A mensagem
  // é de produto (regra 10) e aponta o arquivo de diagnóstico — quem
  // quiser investigar (ou o suporte) tem o caminho exato.
  throw new Error(
    `Não foi possível preparar o ambiente do JobFinder agora. Feche e abra novamente para uma nova tentativa. ` +
      `Detalhes em: ${installLogPath(runtimeRoot)}`
  );
}

/** Marcador de "Chromium já baixado" (guarda a versão do playwright). */
const CHROMIUM_MARKER = '.chromium';

/** Versão declarada do playwright (ex.: '1.65.0' de '^1.65.0'). */
function playwrightDeclaredVersion() {
  const raw = pkg.dependencies?.playwright ?? pkg.optionalDependencies?.playwright ?? '';
  const match = String(raw).match(/(\d+\.\d+\.\d+)/);
  return match ? match[1] : '';
}

/**
 * CHROMIUM SILENCIOSO (0.1.29): o motor de automação das candidaturas usa o
 * Playwright, e o Playwright só funciona com o binário do navegador. Desde
 * esta versão o download acontece nos bastadores, durante a preparação do
 * runtime — `stdio: 'ignore'`, nada de log técnico no terminal do usuário
 * (regras 9/10 do AGENTS.md). O diagnóstico vai para <home>/runtime-install.log.
 *
 * O download é IDEMPOTENTE e razoavelmente rápido quando o navegador já está
 * no cache global do usuário (~/.cache/ms-playwright ou
 * %LOCALAPPDATA%/ms-playwright): um marcador com a versão evita repetir a
 * verificação a cada start.
 *
 * Falha aqui NÃO derruba o app: sem o binário a candidatura falha de forma
 * explícita (nada é simulado) e a próxima preparação tenta de novo.
 * `JOBFINDER_NO_CHROMIUM=1` pula o passo (desenvolvimento/testes).
 *
 * @param {string} runtimeRoot diretório do runtime permanente
 * @returns {boolean} true quando o Chromium está disponível
 */
export function ensureChromium(runtimeRoot) {
  if (process.env.JOBFINDER_NO_CHROMIUM === '1') {
    appendInstallLog(runtimeRoot, 'chromium: pulado (JOBFINDER_NO_CHROMIUM=1)');
    return false;
  }
  const marker = path.join(runtimeRoot, CHROMIUM_MARKER);
  const version = playwrightDeclaredVersion();
  try {
    if (version && fs.existsSync(marker) && fs.readFileSync(marker, 'utf8').trim() === version) {
      return true; // já baixado para esta versão do playwright
    }
  } catch {
    /* marcador ilegível: rebaixa */
  }

  // CLI local primeiro (o playwright já está no node_modules do runtime) —
  // evita qualquer download extra via npx.
  const cli = [
    path.join(runtimeRoot, 'node_modules', 'playwright', 'cli.js'),
    path.join(PKG_ROOT, 'node_modules', 'playwright', 'cli.js'),
  ].find((file) => fs.existsSync(file));

  // Preloads do operador (NODE_OPTIONS) não vazam para o instalador.
  const { NODE_OPTIONS: _appPreloads, ...cleanEnv } = process.env;
  const result = cli
    ? spawnSync(process.execPath, [cli, 'install', 'chromium'], {
        windowsHide: true,
        stdio: 'ignore',
        encoding: 'utf8',
        timeout: 15 * 60 * 1000,
        env: cleanEnv,
      })
    : spawnSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['--yes', `playwright@${version || 'latest'}`, 'install', 'chromium'], {
        windowsHide: true,
        shell: process.platform === 'win32', // .cmd não executa sem shell no Windows
        stdio: 'ignore',
        encoding: 'utf8',
        timeout: 15 * 60 * 1000,
        env: cleanEnv,
      });

  if (result.error || result.status !== 0) {
    const detail = result.error?.message ?? `código ${result.status ?? 'desconhecido'}`;
    appendInstallLog(runtimeRoot, `chromium: download falhou (${detail}) — candidaturas falham de forma explícita até a próxima preparação`);
    return false;
  }
  try {
    fs.writeFileSync(marker, `${version}\n`, 'utf8');
  } catch {
    /* marcador é melhor esforço */
  }
  appendInstallLog(runtimeRoot, `chromium: pronto (playwright ${version || '—'})`);
  return true;
}

/** Entrypoint a executar: runtime permanente (padrão) ou o próprio pacote (dev). */
export function resolveServerEntry(home) {
  if (process.env.JOBFINDER_NO_RUNTIME === '1' && fs.existsSync(path.join(PKG_ROOT, 'src', 'server', 'index.mjs'))) {
    return path.join(PKG_ROOT, 'src', 'server', 'index.mjs');
  }
  try {
    return setupRuntime(home);
  } catch (err) {
    // FALLBACK EXTREMO (0.1.26): melhor o app rodar do pacote baixado
    // pelo npx (com as deps resolvidas do diretório do instalador, que o
    // Node encontra subindo a árvore) do que o usuário ficar sem o app.
    const pkgEntry = path.join(PKG_ROOT, 'src', 'server', 'index.mjs');
    const hasDeps = Boolean(pkgEntry && (fs.existsSync(path.join(PKG_ROOT, 'node_modules', 'express', 'package.json')) ||
      fs.existsSync(path.join(PKG_ROOT, '..', '..', 'express', 'package.json'))));
    if (pkgEntry && fs.existsSync(pkgEntry) && hasDeps) {
      appendInstallLog(runtimeDir(home), `setupRuntime falhou (${err?.message ?? err}); subindo do pacote: ${pkgEntry}`);
      console.log('Preparando o JobFinder...');
      return pkgEntry;
    }
    throw err;
  }
}

/** PID vivo? (EPERM = vivo, mas de outro usuário). */
function isAlive(pid) {
  if (!pid || !Number.isInteger(Number(pid)) || Number(pid) <= 0) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/** Mata a árvore de processos por PID — sempre em silêncio (sem janela). */
export function killTree(pid) {
  if (!isAlive(pid)) return;
  try {
    if (process.platform === 'win32') {
      // SEM `detached` em spawnSync: no Windows ele isola o filho em outra
      // sessão e o stdout deixa de voltar pelo pipe (forense da 0.1.22 — a
      // varredura do kill lia string vazia e não matava nada).
      spawnSync('taskkill', ['/pid', String(pid), '/f', '/t'], {
        windowsHide: true, // CREATE_NO_WINDOW — sem tela preta
        stdio: 'ignore', // taskkill não escreve no terminal
      });
    } else {
      try {
        process.kill(-Number(pid), 'SIGKILL'); // grupo: mata os filhos também
      } catch {
        process.kill(Number(pid), 'SIGTERM');
      }
    }
  } catch {
    /* processo já não existia */
  }
}

/** Descobre o PID dono de uma porta em LISTEN (Windows: netstat; Unix: null). */
function pidOfPort(port) {
  if (process.platform !== 'win32') return null;
  try {
    const result = spawnSync('netstat', ['-ano'], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (result.status !== 0 || !result.stdout) return null;
    const target = `:${port}`;
    for (const line of result.stdout.toString().split(/\r?\n/)) {
      if (!line.includes(target) || !/LISTENING/i.test(line)) continue;
      const columns = line.trim().split(/\s+/);
      const pid = Number(columns[columns.length - 1]);
      if (Number.isInteger(pid) && pid > 0) return pid;
    }
  } catch {
    /* netstat indisponível — seguimos sem a rede de segurança */
  }
  return null;
}

/**
 * PIDs de processos node rodando o JobFinder (worker/servidor/launcher),
 * varridos pela LINHA DE COMANDO — o único lugar onde o caminho do runtime
 * (ou do antigo cache do npx) ainda aparece depois que o lock some.
 *
 * É a rede que o lock de PID não cobre: processos órfãos de execuções
 * anteriores (o caso forense da 0.1.22: worker do cache do npx, 9 h a
 * 113% de CPU) ficam fora do lock e fora da porta — mas seguem queimando
 * CPU. Este kill os encontra e os mata com a árvore inteira.
 *
 * Deliberadamente NÃO usado no killPreviousInstances (start): a linha de
 * comando não carrega o data dir, então a varredura não distingue homes
 * diferentes — no start o lock + a porta + o EOF no pipe do worker já
 * resolvem a instância anterior. O kill explícito é agressivo por design.
 */
function jobfinderProcessPids() {
  const found = new Set();
  // Entrypoint nosso — absoluto OU relativo. O spawn do servidor usa
  // caminho absoluto (runtime); rodadas manuais/testes usam
  // `node src/server/worker.mjs` (relativo, sem "jobfinder" na linha —
  // esses também são alvo). O limite `[\\/ ]` admite a barra forward do
  // spawn e o espaço que separa o binário do argumento. Falso positivo
  // não casa: wrappers npm/npx (`npm-cli.js`) e as suítes
  // (`.../manual-tests/fase2-worker.mjs`) não têm nosso entrypoint.
  const isOurs = (cmdline) =>
    /(?:^|[\\/ ])src[\\/ ]server[\\/ ](?:worker|index)\.mjs(?:$|[\\/ ])/i.test(cmdline) ||
    /(?:^|[\\/ ])scripts[\\/ ]cli\.mjs(?:$|[\\/ ])/i.test(cmdline) ||
    (/jobfinder/i.test(cmdline) &&
      /(?:^|[\\/ ])(?:worker\.mjs|index\.mjs|cli\.mjs)(?:$|[\\/ ])/i.test(cmdline));
  if (process.platform === 'win32') {
    try {
      // SEM `detached` em spawnSync: no Windows ele isola o filho em outra
      // sessão e o stdout deixa de voltar pelo pipe (forense da 0.1.22 —
      // com detached a varredura lia string vazia e o kill não matava nada).
      const result = spawnSync(
        'powershell',
        [
          '-NoProfile',
          '-NonInteractive',
          '-NoLogo',
          '-Command',
          'Get-CimInstance Win32_Process -Filter "Name=\'node.exe\'" | ForEach-Object { "$($_.ProcessId)|$($_.CommandLine)" }',
        ],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' }
      );
      for (const line of (result.stdout ?? '').toString().split(/\r?\n/)) {
        const [pidRaw, ...cmdlineParts] = line.trim().split('|');
        const pid = Number(pidRaw);
        if (Number.isInteger(pid) && pid > 0 && isOurs(cmdlineParts.join('|'))) found.add(pid);
      }
    } catch {
      /* powershell indisponível: o lock + a porta seguem como rede */
    }
  } else {
    try {
      for (const dirent of fs.readdirSync('/proc', { withFileTypes: true })) {
        if (!/^\d+$/.test(dirent.name)) continue;
        try {
          const cmdline = fs.readFileSync(path.join('/proc', dirent.name, 'cmdline'), 'utf8').replace(/\0/g, ' ');
          if (isOurs(cmdline)) found.add(Number(dirent.name));
        } catch {
          /* processo morreu entre a listagem e a leitura */
        }
      }
    } catch {
      /* /proc indisponível: o lock + a porta seguem como rede */
    }
  }
  found.delete(process.pid); // o kill precisa sobreviver para reportar
  return [...found];
}

/**
 * Mata todo processo node do JobFinder encontrado pela linha de comando
 * (órfãos de execuções anteriores, worker do cache do npx).
 * @returns {number} quantos processos foram mortos
 */
function killStrayJobfinderProcesses() {
  let killed = 0;
  for (const pid of jobfinderProcessPids()) {
    if (isAlive(pid)) {
      killTree(pid);
      killed += 1;
    }
  }
  return killed;
}

/** Lê o lock de PID (corrompido nunca impede o arranque). */
export function readPidLock(home) {
  try {
    const data = JSON.parse(fs.readFileSync(pidFilePath(home), 'utf8'));
    if (!data || typeof data !== 'object') return null;
    return {
      pid: Number.isInteger(data.pid) ? data.pid : null,
      port: Number.isInteger(data.port) ? data.port : null,
      launcherPid: Number.isInteger(data.launcherPid) ? data.launcherPid : null,
      version: typeof data.version === 'string' ? data.version : null,
    };
  } catch {
    return null;
  }
}

function writePidLock(home, pid, port, extra = {}) {
  try {
    fs.writeFileSync(
      pidFilePath(home),
      `${JSON.stringify({ pid, port, ...extra, version: VISUAL_VERSION, criado: new Date().toISOString() }, null, 2)}\n`,
      'utf8'
    );
  } catch {
    /* lock é melhor esforço — nunca derruba o arranque */
  }
}

export function clearPidLock(home) {
  try {
    fs.unlinkSync(pidFilePath(home));
  } catch {
    /* já removido */
  }
}

/**
 * Mata instâncias anteriores antes de subir uma nova: PIDs do lock + quem
 * estiver dono da porta (o lock pode ficar obsoleto se o processo foi morto
 * externamente). Sem isso cada start empilhava outro servidor zombie e a
 * UI nova era servida por um backend de versão velha.
 */
export async function killPreviousInstances(home, port) {
  let killed = 0;
  const lock = readPidLock(home);
  if (lock?.pid && lock.pid !== process.pid && isAlive(lock.pid)) {
    killTree(lock.pid);
    killed += 1;
  }
  const owner = pidOfPort(port);
  if (owner && owner !== process.pid) {
    killTree(owner);
    killed += 1;
  }
  if (killed > 0) {
    console.log(`Encerrando instância anterior (${killed} processo(s))...`);
    // 1s para o SO liberar arquivos e portas — sem isso o bind pode falhar.
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  // ESPERA DETERMINÍSTICA (0.1.41): o dono da porta pode levar alguns
  // segundos para soltar o socket (Windows), e subir o servidor antes disso
  // resulta em EADDRINUSE -> "servidor encerrou (code 1)" na cara do usuário.
  // Em vez de um sleep fixo, polling até a porta ficar realmente livre.
  const freeNow = await waitPortFree(port, 8000);
  if (!freeNow) {
    const still = pidOfPort(port) ?? 'desconhecido';
    console.error(
      `[jobfinder] a porta ${port} continua ocupada (pid ${still}). ` +
        'Feche o JobFinder anterior (ou use "jobfinder kill") e tente novamente.'
    );
    process.exitCode = 1;
  }

  clearPidLock(home);
  return killed;
}

/** Polling até a porta ficar sem listener (retorna true quando livre). */
async function waitPortFree(port, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const owner = pidOfPort(port);
    if (!owner || owner === process.pid) return true;
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
}

/* ------------------------------------------------------------------ *
 * Health poll                                                        *
 * ------------------------------------------------------------------ */
async function waitHealth(port, attempts = 40, intervalMs = 500) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return true;
    } catch {
      /* ainda subindo */
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return false;
}

/* ------------------------------------------------------------------ *
 * Comandos                                                           *
 * ------------------------------------------------------------------ */
function commandInstall({ dataDir }) {
  const home = resolveHome();
  fs.mkdirSync(home, { recursive: true });
  ensureDataDir(home);
  console.log(` Diretório de dados: ${home}`);
  if (!isDataDirHealthy(home)) {
    console.error('[jobfinder] diretório de dados incompleto. Verifique permissões e tente novamente.');
    process.exitCode = 1;
    return;
  }
  // ZERO-TOUCH: o `install` já prepara o runtime permanente (código,
  // dependências e o navegador do motor de automação) — em silêncio, para
  // que o primeiro start não pague a preparação inteira.
  try {
    setupRuntime(home);
  } catch (err) {
    console.error(`[jobfinder] ${err?.message ?? err}`);
    process.exitCode = 1;
    return;
  }
  console.log('\nPróximos passos:');
  console.log(`  1. Iniciar:  npx --yes @danhachuel/jobfinder@${NPM_VERSION}`);
  console.log(`  2. Abrir:    http://127.0.0.1:4040`);
  console.log(`  3. Parar:    npx --yes @danhachuel/jobfinder@${NPM_VERSION} stop`);
}

/**
 * FOREGROUND (padrão PandaNews): o launcher prende o terminal e o servidor
 * sobe como filho NO MESMO fluxo de vida do launcher.
 *
 *   - spawn SEM detach: o terminal fica travado até o usuário encerrar.
 *   - CREATE_NEW_CONSOLE (Windows): o servidor tem console próprio
 *     (invisível, via windowsHide) — fechar a janela do terminal no "X"
 *     NÃO o mata: ele fica em background (zumbi por design) até o
 *     `jobfinder kill`.
 *   - Ctrl+C (SIGINT/SIGTERM/SIGBREAK): mata a árvore inteira (servidor +
 *     worker), limpa o lock e sai com código 0.
 *   - Âncora de 24h: nenhum event loop vazio derruba o launcher.
 */
async function commandStart(args) {
  const home = resolveHome();
  fs.mkdirSync(home, { recursive: true });
  ensureDataDir(home);

  const port = args.port || Number(process.env.JOBFINDER_PORT) || 4040;
  const host = args.host || process.env.JOBFINDER_HOST || '127.0.0.1';

  // Runtime permanente: sem ele o servidor não soe (e não vale a pena
  // spawnar um processo que morreria em seguida).
  let entry;
  try {
    entry = resolveServerEntry(home);
  } catch (err) {
    // Expor a STACK completa: "servidor encerrou com code 1" sozinho não diz
    // o que quebrou (forense 0.1.31). O motivo fica visível no terminal.
    console.error('[jobfinder] falha ao preparar o ambiente — stack completa:');
    console.error(err?.stack ?? err?.message ?? String(err));
    process.exit(1);
    return;
  }

  await killPreviousInstances(home, port);

  console.log(` JobFinder v${VISUAL_VERSION} — LinkedIn automation platform`);
  console.log(` URL      : http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
  console.log(' Ctrl+C encerra (janela fechada no X deixa o servidor em background — use "kill").');
  console.log('');

  // `detached: true` é o ÚNICO mecanismo que, no Windows, mantém o servidor
  // vivo quando este terminal morre (fechar a janela no X → zumbi, que o
  // `jobfinder kill` limpa). Medido: sem detached, o filho morre junto com
  // o launcher. O que foi rejeitado no modo daemon era o `child.unref()` +
  // a devolução do prompt — aqui o launcher fica PRESO (âncora abaixo,
  // nunca chama unref, só sai por Ctrl+C ou morte do servidor).
  const child = spawn(process.execPath, [entry], {
    windowsHide: true,
    detached: true,
    creationFlags: process.platform === 'win32' ? CREATE_NEW_PROCESS_GROUP : 0,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      JOBFINDER_HOME: home,
      JOBFINDER_DATA_DIR: home,
      JOBFINDER_PORT: String(port),
      JOBFINDER_HOST: host,
      JOBFINDER_MODE: 'foreground',
      JOBFINDER_VERSION: VISUAL_VERSION,
      ...(process.env.JOBFINDER_NO_WORKER ? { JOBFINDER_NO_WORKER: process.env.JOBFINDER_NO_WORKER } : {}),
    },
  });

  // Saída do servidor encaminhada por pipe (nunca 'inherit' — EPIPE do
  // terminal não pode matar ninguém). As últimas linhas do stderr ficam
  // guardadas: o diagnóstico de "morreu no boot" (módulo ausente) decide
  // a mensagem e o auto-reparo abaixo.
  let serverStderrTail = '';
  child.stdout?.on('data', (chunk) => process.stdout.write(`[jobfinder] ${chunk}`));
  child.stderr?.on('data', (chunk) => {
    serverStderrTail = `${serverStderrTail}${chunk}`.slice(-4000);
    process.stderr.write(`[jobfinder] ${chunk}`);
  });
  child.stdout?.on?.('error', (err) => {
    if (err?.code !== 'EPIPE') console.error('[jobfinder] stdout:', err?.message ?? err);
  });
  child.stderr?.on?.('error', (err) => {
    if (err?.code !== 'EPIPE') console.error('[jobfinder] stderr:', err?.message ?? err);
  });

  if (!child.pid) {
    console.error('[jobfinder] falha ao iniciar o servidor.');
    clearPidLock(home);
    process.exit(1);
    return;
  }
  // Lock: PID do SERVIDOR (quem segura a porta e sobrevive ao X) + PID do
  // launcher. O `kill` usa o do servidor primeiro.
  writePidLock(home, child.pid, port, { launcherPid: process.pid });

  // Âncora inquebrável: 24 horas, SEM unref. Mesmo que todos os handles
  // desapareçam, o launcher não devolve o prompt sozinho.
  setInterval(() => {}, 24 * 60 * 60 * 1000);

  // Ctrl+C / SIGTERM / Ctrl+Break: encerra TUDO (servidor + worker) e sai.
  let stopping = false;
  const shutdown = (signal) => () => {
    if (stopping) process.exit(1); // segundo sinal força
    stopping = true;
    console.log(`\n[jobfinder] Encerrando... (${signal})`);
    // taskkill /F /T no Windows mata a árvore (servidor + worker); em Unix,
    // killTree mata o grupo do processo.
    killTree(child.pid);
    // Órfãos de execuções anteriores (cache do npx) não estão na nossa
    // árvore: a varredura por linha de comando os pega também.
    killStrayJobfinderProcesses();
    const launcherPid = readPidLock(home)?.launcherPid;
    if (launcherPid && launcherPid !== process.pid && isAlive(launcherPid)) killTree(launcherPid);
    try {
      clearPidLock(home);
    } catch {
      /* lock é melhor esforço */
    }
    process.exit(0); // saída explícita: nenhuma Promise pendurada segura
  };
  process.on('SIGINT', shutdown('SIGINT'));
  process.on('SIGTERM', shutdown('SIGTERM'));
  process.on('SIGBREAK', shutdown('SIGBREAK'));

  // Se o servidor morrer sozinho, o launcher reporta e sai (app morto).
  child.on('exit', (code, signal) => {
    const reason = signal ? `signal ${signal}` : `code ${code}`;
    console.error(`\n[jobfinder] servidor encerrou (${reason}).`);
    // Morte por módulo ausente = ambiente local corrompido (cópia parcial
    // do node_modules). Fala-se em produto (regra 10) e INVALIDA o runtime:
    // sem o marcador de versão, a próxima execução revalida os módulos e
    // repara sozinha — zero ação manual do usuário.
    if (/Cannot find module|MODULE_NOT_FOUND/i.test(serverStderrTail)) {
      const gap = /Cannot find module '([^']+)'/i.exec(serverStderrTail)?.[1];
      appendInstallLog(runtimeDir(home), `boot falhou por módulo ausente (${gap ?? 'desconhecido'}) — runtime invalidado para reparo automático`);
      console.error(
        'O ambiente local está corrompido. O sistema tentará reinstalar automaticamente na próxima execução.'
      );
      try {
        fs.rmSync(path.join(runtimeDir(home), '.version'), { force: true });
      } catch {
        /* marcador ausente: nada a invalidar */
      }
    }
    clearPidLock(home);
    process.exit(code ?? (signal ? 1 : 0));
  });

  // Nunca retorna: a âncora e os handles mantêm o processo vivo.
  await new Promise(() => {});
}
/** Encerra o daemon: lock de PID + dono da porta (rede de segurança). */
/** Encerra a instância: lock de PID + dono da porta (rede de segurança). */
async function commandStop() {
  const home = resolveHome();
  const lock = readPidLock(home);
  // Porta: env > lock > padrão (o lock sabe em qual porta a instância subiu).
  const port = Number(process.env.JOBFINDER_PORT) || lock?.port || 4040;

  const healthOk = async () => {
    try {
      return (await fetch(`http://127.0.0.1:${port}/api/health`)).ok;
    } catch {
      return false;
    }
  };

  // Havia algo rodando ANTES do kill? (porta respondendo ou PID vivo no lock)
  const wasUp = (await healthOk()) || Boolean((lock?.pid && isAlive(lock.pid)) || (lock?.launcherPid && isAlive(lock.launcherPid)));
  let killed = 0;

  // Ordem: PID do servidor (lock) → PID do launcher (lock) → dono da porta.
  // Cobre o zumbi do "X": o launcher morreu, mas o servidor segue no lock.
  const candidates = [lock?.pid, lock?.launcherPid, pidOfPort(port)]
    .filter((pid) => pid && pid !== process.pid)
    .filter((pid, i, all) => all.indexOf(pid) === i);
  for (const pid of candidates) {
    if (isAlive(pid)) {
      killTree(pid);
      killed += 1;
    }
  }
  // Rede final (0.1.22): varredura por linha de comando — mata QUALQUER
  // node do JobFinder, inclusive órfãos de execuções anteriores (o worker
  // do cache do npx, 9 h a 113% de CPU, que o lock nunca enxergou).
  killed += killStrayJobfinderProcesses();

  // Confirma que a porta deixou de responder antes de declarar vitória.
  const down = await new Promise(async (resolve) => {
    for (let i = 0; i < 20; i += 1) {
      if (!(await healthOk())) return resolve(true);
      await new Promise((r) => setTimeout(r, 300));
    }
    resolve(false);
  });

  clearPidLock(home);
  if (killed > 0 || (wasUp && down)) {
    console.log(`JobFinder encerrado (${killed || 1} processo(s)).`);
    return;
  }
  console.log('O JobFinder já está parado.');
}

/* ------------------------------------------------------------------ *
 * Argumentos                                                         *
 * ------------------------------------------------------------------ */
function parseArgs(argv) {
  const args = {
    command: null,
    foreground: false,
    port: null,
    host: null,
    dataDir: null,
    debug: false,
    help: false,
    version: false,
  };
  const rest = [...argv];
  const first = rest[0];
  if (first && !first.startsWith('-')) {
    args.command = first;
    rest.shift();
  }
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    switch (token) {
      case '--port': args.port = Number(rest[i + 1]); i += 1; break;
      case '--host': args.host = rest[i + 1]; i += 1; break;
      case '--data-dir': args.dataDir = rest[i + 1]; i += 1; break;
      case '--debug': args.debug = true; break;
      case '--foreground': case '-f': args.foreground = true; break;
      case '--daemon':
        // Modo daemon removido na 0.1.21 (foreground é o padrão). Aceito
        // por compatibilidade: quem passava --daemon continua funcionando.
        break;
      case '--help': case '-h': args.help = true; break;
      case '--version': case '-v': args.version = true; break;
      case 'stop': case 'kill': args.command = 'stop'; break;
      default:
        if (token.startsWith('-')) console.warn(`[jobfinder] ignorando flag desconhecida: ${token}`);
        break;
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  // --debug: o diagnóstico técnico da preparação também vai para o terminal
  // (sem a flag, o terminal continua limpo — regra 10 do AGENTS.md).
  DEBUG_MODE = args.debug === true;

  if (args.help) {
    console.log(USAGE.trim());
    return;
  }
  if (args.version) {
    console.log(`JobFinder v${VISUAL_VERSION} (npm: ${NPM_VERSION})`);
    console.log(`os: ${os.type()} ${os.arch()} • node: ${process.version}`);
    console.log(`home: ${resolveHome()}`);
    return;
  }
  if (args.command === 'install') {
    commandInstall(args);
    return;
  }
  // Encerrar: `kill` (ou `stop`) — mata a árvore (servidor + worker) e
  // libera a porta. Funciona mesmo com o terminal já fechado (zumbi).
  if (args.command === 'stop' || args.command === 'kill') {
    await commandStop();
    return;
  }
  // Padrão: FOREGROUND (prende o terminal). `--foreground` é aceito por
  // compatibilidade — o modo daemon foi removido.
  if (args.command === 'start' || args.command === null || args.foreground) {
    await commandStart(args);
    return;
  }
  console.error(`[jobfinder] comando desconhecido: ${args.command}`);
  console.log(USAGE.trim());
  process.exit(1);
}

await main();