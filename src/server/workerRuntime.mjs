/**
 * JobFinder — worker process runtime (spawn / ownership).
 *
 * Shared by the launcher (scripts/cli.mjs) and the API (so the UI can start
 * the worker on demand). Both sides must agree on ONE running worker: the
 * heartbeat file (worker-heartbeat.jsonl) is the ownership token — a new
 * process that finds a fresh heartbeat from a different pid exits immediately
 * instead of creating a duplicate.
 *
 * NEVER SPAWN FROM THE NPX CACHE (forensic fix, 0.1.22): a worker born inside
 * `~/.npm-cache/_npx/<hash>/node_modules/@danhachuel/jobfinder` survives the
 * npm process that downloaded it — Windows then renames/deletes the folder
 * under its feet (EBUSY) or the worker keeps running from a half-deleted
 * copy (the 9 h orphan at 113% CPU). The worker entry is therefore ALWAYS
 * resolved to the permanent runtime (~/.jobfinder/runtime) when it exists;
 * the npx cache path is refused, not used as a fallback.
 *
 * Spawn flags follow runtime-guard: `windowsHide: true` and
 * CREATE_NEW_PROCESS_GROUP (0x00000200) on Windows.
 *
 * stdio is ALL 'ignore' except stdin: the worker never writes to the
 * launcher's pipes. A hostile terminal (MobaXterm, npx wrappers, output
 * redirection) that chokes on — or closes — those pipes can no longer
 * disturb either process. The worker records everything in files inside
 * the data dir (worker.log, worker-error.log, worker-heartbeat.jsonl,
 * logs/*.jsonl); its stdin stays a pipe only to carry the
 * "supervisor died" EOF signal.
 */
import fs from 'node:fs';
import os from 'node:os';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Absolute path of the worker entrypoint as shipped inside THIS package. */
export const WORKER_ENTRY = path.join(__dirname, 'worker.mjs');

export const CREATE_NEW_PROCESS_GROUP = 0x00000200;

/**
 * Stable home directory: JOBFINDER_DATA_DIR > JOBFINDER_HOME > ~/.jobfinder
 * (same priority as paths.mjs resolveDataDir — the launcher always sets the
 * first one for its children).
 */
export function workerHome() {
  if (process.env.JOBFINDER_DATA_DIR) return path.resolve(process.env.JOBFINDER_DATA_DIR);
  if (process.env.JOBFINDER_HOME) return path.resolve(process.env.JOBFINDER_HOME);
  return path.join(os.homedir(), '.jobfinder');
}

/**
 * Is this directory the npx's temporary cache (`.../_npx/<hash>/...`)?
 * npm/npx unpack the package there and may wipe it while a child runs —
 * no long-lived process may ever execute from it.
 */
export function isNpxCacheDir(dir) {
  return /[\\/]_npx[\\/]/.test(dir);
}

/**
 * Absolute path of the worker entrypoint to spawn.
 *
 * Priority:
 *   1. <home>/runtime/src/server/worker.mjs — the permanent runtime copy
 *      (what the launcher booted the server from): the worker then ALWAYS
 *      lives outside the npx cache.
 *   2. this package's worker.mjs — dev/manual runs from the repo. Refused
 *      when running from the npx cache (no runtime available): spawning a
 *      script that npm may delete under our feet is the orphan bug, not a
 *      fallback. The caller decides how loud to be (the server logs it).
 *
 * @param {{ home?: string, moduleDir?: string }} [options] injectable for tests
 * @returns {string} absolute path of the worker script
 * @throws when the only candidate lives inside the npx cache
 */
export function resolveWorkerEntry({ home = workerHome(), moduleDir = __dirname } = {}) {
  const runtimeEntry = path.join(home, 'runtime', 'src', 'server', 'worker.mjs');
  if (fs.existsSync(runtimeEntry)) return runtimeEntry;
  if (isNpxCacheDir(moduleDir)) {
    throw new Error(
      `worker não pode rodar do cache do npx (${moduleDir}) e o runtime permanente não existe (${runtimeEntry}). ` +
        'Reexecute o launcher (jobfinder) para preparar o runtime antes de subir o worker.'
    );
  }
  return WORKER_ENTRY;
}

/**
 * Spawn the worker as a child of the caller.
 * @param {{ env?: object, cwd?: string }} [options]
 * @returns {import('node:child_process').ChildProcess}
 */
export function spawnWorker(options = {}) {
  // Runtime obrigatório; cwd é a raiz desse mesmo código (nunca o cwd do
  // terminal, que sob npx é o diretório do usuário).
  const entry = resolveWorkerEntry();
  const entryRoot = path.resolve(entry, '..', '..', '..');
  return spawn(process.execPath, [entry], {
    cwd: options.cwd ?? entryRoot,
    env: {
      ...process.env,
      // Tells the worker that fd 0 is a REAL pipe to this supervisor (never
      // the NUL device of a manual run): EOF on stdin then means "the
      // supervisor died". A manual run must not arm the detector.
      JOBFINDER_SUPERVISED_STDIN: '1',
      // PID of THIS supervisor: the worker cross-checks it against ppid and
      // kills itself when the supervisor is gone (Windows orphan fix —
      // ppid alone cannot be trusted once the OS recycles the pid).
      JOBFINDER_SUPERVISOR_PID: String(process.pid),
      ...(options.env ?? {}),
    },
    // stdin stays a pipe (the EOF orphan signal); stdout/stderr are ignored
    // so a broken terminal can never choke the worker — it logs to files.
    stdio: ['pipe', 'ignore', 'ignore'],
    windowsHide: true,
    creationFlags: process.platform === 'win32' ? CREATE_NEW_PROCESS_GROUP : 0,
  });
}