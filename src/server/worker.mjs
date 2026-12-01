/**
 * JobFinder — background worker (separate process).
 *
 * Spawned by the launcher (scripts/cli.mjs) or on demand by the API
 * (POST /api/worker/start) — always from the PERMANENT RUNTIME, never from
 * the npx cache (see workerRuntime.mjs; the 9 h orphan at 113% CPU was born
 * there and survived the npm process that downloaded it).
 *
 * It keeps processing the automation queues even when the browser tab is
 * closed or the UI is not open at all:
 *
 *   scheduled posts (posts.json)  -> publishPost()
 *   DM cascades (dm-cascades.json) -> cascadeTick()
 *
 * Coordination with the API happens through two JSON files in the data
 * directory (see storage/workerState.mjs), always written through the
 * JsonStore (atomic tmp + rename — atomic-write-guard):
 *
 *   worker-state.json    heartbeat, status, active task, next tick, actions
 *   worker-control.json  desired state ('running' | 'paused') from the UI
 *   worker-heartbeat.jsonl  LIVENESS: one appended line per beat (no
 *                        tmp/rename — the 5 s heartbeat must not churn the
 *                        disk; the 113% CPU case had a full atomic rewrite
 *                        every 5 s on top of a fixed 30 s poll loop)
 *
 * Backoff (0.1.22): the tick interval is dynamic. With an EMPTY queue the
 * worker stretches its interval (30 s -> 60 s -> 2 min -> ... -> 15 min cap)
 * and settles at ~0% CPU; any real work — or the user resuming from the
 * UI — snaps the interval back to the base (see workerBackoff.mjs).
 *
 * Environment:
 *   JOBFINDER_DATA_DIR          data directory (default ~/.jobfinder)
 *   JOBFINDER_WORKER_INTERVAL   base tick interval in ms (default 30000)
 *   JOBFINDER_WORKER_MAX_INTERVAL  backoff cap in ms (default 900000)
 *   JOBFINDER_SUPERVISOR_PID    pid of the spawning supervisor (orphan check)
 *
 * Rules honoured here (see .agents/skills/): only atomic JSON writes through
 * the store, dry-run re-checked on every pass against the live config, spawn
 * flags and stdio handled by the launcher, NO synchronous disk write on any
 * loop path (async fs everywhere), and no unhandled error can kill
 * this process silently (runtime-guard).
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import { createContext } from './context.mjs';
import { resolveDataDir } from './paths.mjs';
import { IDLE_PAUSE_AFTER, isIdlePaused, nextDelayMs } from './workerBackoff.mjs';
import { runWorkerPass } from './services/workers.mjs';
import { syncLiveConfig } from './storage/configSync.mjs';
import {
  appendLog,
  currentWorkerOwner,
  defaultWorkerState,
  readWorkerControl,
  readWorkerState,
} from './storage/workerState.mjs';

const STATE_FILE = 'worker-state.json';

const BASE_INTERVAL_MS = Math.max(2_000, Number(process.env.JOBFINDER_WORKER_INTERVAL) || 30_000);
const MAX_INTERVAL_MS = Math.max(
  BASE_INTERVAL_MS,
  Number(process.env.JOBFINDER_WORKER_MAX_INTERVAL) || 15 * 60_000
);
const HEARTBEAT_MS = Math.min(5_000, BASE_INTERVAL_MS);

/* ------------------------------------------------------------------ *
 * Process resilience (runtime-guard): never die silently              *
 * ------------------------------------------------------------------ */
let logger = null;
let errorLogPath = null;
let dataDir = null;

/**
 * Write that cannot kill the process: a broken stdout/stderr (EPIPE on
 * Windows terminals, MobaXterm, redirection) must never take the worker
 * down — the automation queues would stop for a console line.
 */
function safeWrite(stream, text) {
  try {
    stream?.write?.(text);
  } catch {
    /* the pipe is gone: the file log keeps the evidence */
  }
}

/**
 * Append one line to <dataDir>/worker-error.log (best-effort, ASYNC).
 * This file is the ONLY artifact that survives a dead pipe: when the
 * process dies on a hostile terminal, the console output is gone but the
 * crash reason stays on disk for diagnosis.
 */
function appendErrorLog(line) {
  if (!errorLogPath) return;
  void fs.promises
    .appendFile(errorLogPath, `${new Date().toISOString()} ${line}\n`, 'utf8')
    .catch(() => {
      /* the data dir may be read-only: the console mirror still has the line */
    });
}

/**
 * Append one line to <dataDir>/worker.log — the worker's lifecycle log
 * (boot, passes, stops). ASYNC: this runs inside the tick/heartbeat paths
 * and a synchronous append is exactly the disk churn that starved Windows.
 */
let logFilePath = null;
function appendLogFile(line) {
  if (!logFilePath) return;
  void fs.promises
    .appendFile(logFilePath, `${new Date().toISOString()} ${line}\n`, 'utf8')
    .catch(() => {
      /* read-only data dir: worker-error.log may still have the failures */
    });
}

/** Fire-and-forget async logger entry (never blocks the loop). */
function logEvent(level, message, data) {
  const fn = logger?.[`${level}Async`];
  if (typeof fn === 'function') {
    void Promise.resolve()
      .then(() => fn.call(logger, 'worker', message, data))
      .catch(() => {
        /* logging must never break the worker */
      });
  }
}

/** Report an unexpected failure: file log + logger + safe console mirror. */
function reportUnexpected(scope, reason) {
  const message = reason instanceof Error ? reason.message : String(reason);
  const stack = reason instanceof Error ? reason.stack : undefined;
  appendErrorLog(`${scope}: ${message}${stack ? `\n${stack}` : ''}`);
  logEvent('error', scope, { message, stack });
  safeWrite(process.stderr, `[jobfinder:worker] ${scope}: ${message}\n`);
}

process.on('unhandledRejection', (reason) => {
  // Keep running: the worker owns the automation queues and must survive a
  // stray async failure instead of exiting silently.
  reportUnexpected('unhandled promise rejection ignored', reason);
});

process.on('uncaughtException', (err) => {
  // An uncaught exception leaves the state undefined: record it, then exit(1)
  // — the launcher supervises the worker and starts a fresh one.
  reportUnexpected('uncaught exception - exiting', err);
  process.exit(1);
});

for (const stream of [process.stdout, process.stderr]) {
  stream?.on?.('error', (err) => {
    if (err?.code === 'EPIPE') return; // terminal/pipe closed: keep working
    appendErrorLog(`stdio error: ${err?.code ?? ''} ${err?.message ?? err}`);
    safeWrite(process.stderr, `[jobfinder:worker] stdio error: ${err?.code ?? ''} ${err?.message ?? err}\n`);
  });
}

/* ------------------------------------------------------------------ *
 * Worker                                                             *
 * ------------------------------------------------------------------ */
let store = null;
let context = null;
let stopping = false;
let timer = null;
let heartbeatTimer = null;
let pass = 0;
/** Consecutive ticks with nothing to do (drives the backoff). */
let idleStreak = 0;
/** Last known desired state: a paused->running flip resets the backoff. */
let lastDesired = null;
/** Status published in the heartbeat line. */
let currentStatus = 'running';
let heartbeatFilePath = null;

function nowIso() {
  return new Date().toISOString();
}

/** Current tick delay for the given streak (single source of truth). */
function delayFor(streak) {
  return nextDelayMs({ idleStreak: streak, base: BASE_INTERVAL_MS, max: MAX_INTERVAL_MS });
}

/**
 * Patch worker-state.json. Serialized + atomic (store.update).
 * Used for every normal-path write.
 */
async function patchState(patch) {
  try {
    return await store.update(
      STATE_FILE,
      (current) => ({ ...defaultWorkerState(), ...(current ?? {}), ...patch }),
      {}
    );
  } catch (err) {
    // A locked state file (Windows EPERM/EACCES) must never kill the worker:
    // record it and let the next tick/heartbeat try again.
    reportUnexpected('worker-state write failed', err);
    return null;
  }
}

/** Append an action line and persist it. */
async function writeLog(level, message, data) {
  const entry = { level, message, ...(data && Object.keys(data).length ? { ...data } : {}) };
  await patchState({ logs: appendLog(readWorkerState(store).logs, entry) });
}

/**
 * LIVENESS heartbeat (0.1.22): one appended line in worker-heartbeat.jsonl.
 * Append-only via fs.promises — no JSON.stringify of the whole state, no
 * tmp file, no rename. The old sync rewrite of worker-state.json every 5 s
 * is what pinned a core at 100%+ with an empty queue.
 */
async function beatHeartbeat(nextTickAt = null) {
  if (!heartbeatFilePath) return;
  const line = `${JSON.stringify({
    pid: process.pid,
    at: nowIso(),
    status: currentStatus,
    nextTickAt,
  })}\n`;
  try {
    await fs.promises.appendFile(heartbeatFilePath, line, 'utf8');
  } catch {
    /* heartbeat is best-effort: the state file still carries heartbeatAt */
  }
}

/**
 * Is another live worker already holding the heartbeat?
 *
 * A fresh beat from a DEAD pid is not ownership: on Windows a hard
 * kill (TerminateProcess, exit 0xFFFFFFFF) skips the worker's exit handler,
 * so the heartbeat stays fresh for a few seconds after the process is gone.
 * Without the pid check, a crash-restart would be rejected as a duplicate.
 *
 * JOBFINDER_TAKEOVER=1 is set by a SUPERVISOR that is spawning us after
 * having observed the previous lifecycle end (the server's restart path,
 * or its own boot): the supervisor owns the lifecycle — when it dies, its
 * workers die with it (stdin EOF) — so a stale heartbeat must never block
 * its spawn. This is what makes an automatic restart deterministic even
 * when Windows recycled the dead worker's pid.
 */
function anotherWorkerOwnsState() {
  if (process.env.JOBFINDER_TAKEOVER === '1') return false;
  const owner = currentWorkerOwner(store);
  if (!owner?.pid || owner.pid === process.pid || !owner.at) return false;
  const age = Date.now() - new Date(owner.at).getTime();
  if (!(age >= 0 && age < 12_000)) return false;
  try {
    process.kill(owner.pid, 0);
    return true; // heartbeat fresh AND the pid is alive: someone owns it
  } catch (err) {
    return err?.code !== 'ESRCH'; // dead pid -> not an owner
  }
}

/**
 * True when the supervisor (server/launcher that spawned this worker) is GONE.
 *
 * Three independent signals, ANY alive vetoes the suicide:
 *   1. stdin EOF — armed only when JOBFINDER_SUPERVISED_STDIN=1 (the pipe
 *      dies with the supervisor, hard kill included): the primary detector.
 *   2. process.ppid — ESRCH means the parent pid no longer exists.
 *   3. JOBFINDER_SUPERVISOR_PID — the pid the supervisor itself declared;
 *      catches the case where ppid got recycled/repainted by the OS.
 *
 * Only ESRCH (the pid does not exist) counts as "gone". ANY other error —
 * EPERM, EINVAL, anything the host decides to return — means "unknown",
 * and an unknown parent must be treated as ALIVE: an earlier "any error =
 * gone" rule made the worker suicide for no reason.
 */
function supervisorIsGone() {
  const supervisor = Number(process.env.JOBFINDER_SUPERVISOR_PID);
  const candidates = [];
  if (Number.isInteger(supervisor) && supervisor > 0) candidates.push(supervisor);
  if (process.ppid && process.ppid > 1) candidates.push(process.ppid);
  if (!candidates.length) return false;
  for (const pid of candidates) {
    try {
      process.kill(pid, 0);
      return false; // at least one parent pid answers: alive
    } catch (err) {
      if (err?.code !== 'ESRCH') return false; // EPERM & co.: alive (other session)
    }
  }
  return true; // every candidate is ESRCH: the supervisor is gone
}

/**
 * Lightweight read of the control file (liveness of a manual resume).
 * Parsed raw on purpose: the JsonStore cache belongs to the tick path, and
 * this only needs the `desired` flag 5 s at a time.
 */
async function readDesiredControl() {
  try {
    const raw = await fs.promises.readFile(path.join(dataDir ?? '', 'worker-control.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed?.desired === 'paused' ? 'paused' : 'running';
  } catch {
    return null; // missing/corrupt: the tick re-reads through the store
  }
}

/** Human description of what this pass is about (UI "activeTask"). */
function describeQueue(now) {
  const parts = [];
  const duePosts = store
    .list('posts.json')
    .filter((post) => post.status === 'scheduled' && new Date(post.scheduledAt ?? 0).getTime() <= now.getTime());
  const activeCascades = store.list('dm-cascades.json').filter((c) => c.status === 'active');
  if (duePosts.length) parts.push(`publicando ${duePosts.length} post(s) agendado(s)`);
  if (activeCascades.length) parts.push(`processando ${activeCascades.length} cascata(s) de DM`);
  return parts.length ? parts.join(' · ') : null;
}

/** stats increment without losing the sibling counters. */
async function bumpStat(key) {
  const current = (await readWorkerStateAsync()).stats ?? {};
  await patchState({ stats: { ...current, [key]: Number(current[key] ?? 0) + 1 } });
}

/** Fresh (cross-process safe) state read. */
async function readWorkerStateAsync() {
  return readWorkerState(store);
}

/** One automation pass over the queues. */
async function tick() {
  const control = readWorkerControl(store);
  const startedAt = new Date();
  const desired = control.desired === 'paused' ? 'paused' : 'running';
  // Retomou pela UI/API: volta ao ritmo normal imediatamente.
  const resumed = lastDesired === 'paused' && desired === 'running';
  if (resumed) idleStreak = 0;
  if (desired) lastDesired = desired;

  if (desired === 'paused') {
    currentStatus = 'paused';
    const delay = delayFor(idleStreak);
    await patchState({
      status: 'paused',
      activeTask: null,
      heartbeatAt: nowIso(),
      nextTickAt: new Date(Date.now() + delay).toISOString(),
      intervalMs: delay,
      idle: false,
    });
    await beatHeartbeat(new Date(Date.now() + delay).toISOString());
    return;
  }

  pass += 1;
  currentStatus = 'running';
  const activeTask = describeQueue(startedAt);
  const delay = delayFor(idleStreak);
  await patchState({
    status: 'running',
    heartbeatAt: nowIso(),
    activeTask,
    lastTickAt: nowIso(),
    nextTickAt: new Date(startedAt.getTime() + delay).toISOString(),
    intervalMs: delay,
    idle: isIdlePaused(idleStreak),
  });
  await beatHeartbeat(new Date(startedAt.getTime() + delay).toISOString());

  // Always re-read the live config: the user may toggle dry-run in the UI
  // while the worker runs (configSync keeps ctx.config current).
  syncLiveConfig(store, context.config);
  const dryRun = context.config.dryRun !== false;

  try {
    const { posts, cascades, replies } = await runWorkerPass(context, { pass, now: startedAt });

    // ---- scheduled posts ---------------------------------------------
    for (const result of posts ?? []) {
      if (result.error) {
        await bumpStat('failed');
        await writeLog('error', `falha ao publicar post: ${result.error}`, { postId: result.id ?? null });
        continue;
      }
      const record = store.find('posts.json', result.id);
      const simulated = Boolean(record?.simulated) || dryRun;
      await bumpStat('postsPublished');
      await writeLog(
        simulated ? 'info' : 'success',
        `${simulated ? '[dry-run] ' : ''}post publicado (${result.status})`,
        { postId: result.id ?? null, simulated }
      );
    }

    // ---- DM cascades -------------------------------------------------
    for (const result of cascades?.results ?? []) {
      if (result.status === 'sent') {
        const cascade = store.find('dm-cascades.json', result.id);
        await bumpStat('dmsSent');
        await writeLog(
          result.simulated ? 'info' : 'success',
          `${result.simulated ? '[dry-run] ' : ''}DM enviada para ${cascade?.contactName ?? result.id}`,
          { cascadeId: result.id ?? null, simulated: Boolean(result.simulated) }
        );
      } else if (result.status === 'skipped') {
        await bumpStat('skipped');
        await writeLog('warn', `DM nao enviada (${result.reason})`, { cascadeId: result.id ?? null });
      } else if (result.status === 'failed') {
        await bumpStat('failed');
        await writeLog('error', `falha ao enviar DM: ${result.error ?? 'erro desconhecido'}`, { cascadeId: result.id ?? null });
      }
    }

    // ---- inbox monitoring --------------------------------------------
    for (const paused of replies?.paused ?? []) {
      await bumpStat('cascadesPaused');
      await writeLog('info', `cascata pausada (contato respondeu): ${paused.contactName}`, { cascadeId: paused.id });
    }
    if (replies?.error) {
      await writeLog('warn', `checagem de respostas falhou: ${replies.error}`);
    }

    // Backoff: anything published/sent/skipped/paused is REAL work — reset.
    // Empty pass -> one more idle tick toward the long interval.
    const hadWork =
      (posts ?? []).length > 0 ||
      (cascades?.sent ?? 0) > 0 ||
      (cascades?.skipped ?? 0) > 0 ||
      (replies?.paused ?? []).length > 0;
    idleStreak = hadWork ? 0 : idleStreak + 1;

    await bumpStat('ticks');
    const nextDelay = delayFor(idleStreak);
    await patchState({
      status: 'running',
      activeTask: null,
      lastError: null,
      nextTickAt: new Date(Date.now() + nextDelay).toISOString(),
      intervalMs: nextDelay,
      idle: isIdlePaused(idleStreak),
    });
    await beatHeartbeat(new Date(Date.now() + nextDelay).toISOString());
    logEvent('info', `pass #${pass} done (dryRun=${dryRun})`, {
      pass,
      dryRun,
      posts: (posts ?? []).length,
      sent: cascades?.sent ?? 0,
      skipped: cascades?.skipped ?? 0,
      idleStreak,
      nextDelayMs: nextDelay,
    });
  } catch (err) {
    const message = err?.message ?? 'unknown error';
    // A failing pass is not progress either: stretch the interval so a
    // broken dependency cannot turn into a hot retry loop.
    idleStreak += 1;
    const nextDelay = delayFor(idleStreak);
    await bumpStat('failed');
    await patchState({ status: 'running', activeTask: null, lastError: message, nextTickAt: new Date(Date.now() + nextDelay).toISOString(), intervalMs: nextDelay, idle: isIdlePaused(idleStreak) });
    await writeLog('error', `pass #${pass} falhou: ${message}`, { pass });
    logEvent('error', 'pass failed', { pass, message, nextDelayMs: nextDelay });
  }
}

function clearTimers() {
  if (timer) clearTimeout(timer);
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  timer = null;
  heartbeatTimer = null;
}

/** Graceful stop: persists 'stopped' (async) and only then exits. */
async function stop(reason) {
  if (stopping) return;
  stopping = true;
  clearTimers();
  try {
    await patchState({
      status: 'stopped',
      pid: null,
      activeTask: null,
      stoppedAt: nowIso(),
      heartbeatAt: null,
      nextTickAt: null,
      idle: false,
    });
  } catch {
    /* state is best-effort during shutdown */
  }
  appendLogFile(`stopped (${reason})`);
  safeWrite(process.stderr, `[jobfinder:worker] stopped (${reason}).\n`);
  // Never hang on a stuck write: force the exit if the await above stalls.
  setTimeout(() => process.exit(0), 3000).unref();
  process.exit(0);
}

/**
 * The tick/heartbeat timers are the KEEP-ALIVE of this process (unlike the
 * internal cron inside the server, they must NOT be unref'd: an unref'd
 * timer lets Node exit immediately with code 0).
 */
function schedule(delayMs = delayFor(idleStreak)) {
  if (stopping) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(async () => {
    // A synchronous failure in this callback must never escape as an
    // uncaughtException: report it and reschedule instead of dying.
    try {
      if (supervisorIsGone()) {
        await stop('parent supervisor exited');
        return;
      }
      await tick().catch((err) => reportUnexpected('tick failed', err));
    } catch (err) {
      reportUnexpected('loop failed', err);
    }
    if (!stopping) schedule();
  }, delayMs);
}

/**
 * Heartbeat (5 s): liveness line + orphan guard + unpause watcher.
 * ASYNC by design — the disk work is a single append, never the atomic
 * rewrite of the whole state file.
 */
function startHeartbeat() {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(() => {
    void (async () => {
      try {
        if (supervisorIsGone()) {
          await stop('parent supervisor exited');
          return;
        }
        const desired = await readDesiredControl();
        if (desired) {
          if (desired === 'running' && lastDesired === 'paused') {
            // O usuário acabou de retomar: tick imediato + ritmo normal,
            // senão o worker dormiria o backoff inteiro (até 15 min).
            idleStreak = 0;
            lastDesired = desired;
            schedule(Math.min(BASE_INTERVAL_MS, 1_000));
          } else if (desired !== lastDesired) {
            lastDesired = desired;
          }
        }
        await beatHeartbeat();
      } catch (err) {
        reportUnexpected('heartbeat failed', err);
      }
    })();
  }, HEARTBEAT_MS);
}

async function main() {
  dataDir = resolveDataDir();
  // Log paths first: even the boot checks below must leave a file trace.
  errorLogPath = path.join(dataDir, 'worker-error.log');
  // Lifecycle log (boot/passes/stops): stdio is 'ignore', the file IS the log.
  logFilePath = path.join(dataDir, 'worker.log');
  // Liveness (append-only): one line per heartbeat.
  heartbeatFilePath = path.join(dataDir, 'worker-heartbeat.jsonl');
  if (!fs.existsSync(dataDir)) {
    appendErrorLog(`data directory not found: ${dataDir}`);
    safeWrite(process.stderr, `[jobfinder:worker] data directory not found: ${dataDir}\n`);
    process.exit(1);
  }

  // Orphan detection by PIPE (primary). The supervisor keeps our stdin pipe
  // open for as long as it lives; when it dies (any reason, hard kill
  // included) the pipe closes and stdin reaches EOF — immediately and
  // without depending on pids, which Windows recycles. `supervisorIsGone()`
  // (ppid + declared supervisor pid) stays as the heartbeat backstop.
  //
  // Armed ONLY when the supervisor said so (JOBFINDER_SUPERVISED_STDIN):
  // a manual run's fd 0 may be the NUL device, which EOFs instantly.
  if (process.env.JOBFINDER_SUPERVISED_STDIN === '1') {
    try {
      process.stdin?.resume?.();
      process.stdin?.on?.('end', () => {
        void stop('parent supervisor closed the pipe (EOF)');
      });
      process.stdin?.on?.('error', (err) => {
        if (err?.code !== 'EPIPE') appendErrorLog(`stdin error: ${err?.code ?? ''} ${err?.message ?? err}`);
      });
    } catch {
      /* no pipe to watch: the heartbeat backstop still applies */
    }
  }

  context = createContext(dataDir);
  store = context.store;
  logger = context.logger;

  if (anotherWorkerOwnsState()) {
    appendLogFile('another worker is already running - exiting.');
    safeWrite(process.stderr, '[jobfinder:worker] another worker is already running - exiting.\n');
    process.exit(0);
  }

  await patchState({
    pid: process.pid,
    status: 'running',
    startedAt: nowIso(),
    stoppedAt: null,
    heartbeatAt: nowIso(),
    lastTickAt: null,
    nextTickAt: new Date(Date.now() + BASE_INTERVAL_MS).toISOString(),
    intervalMs: BASE_INTERVAL_MS,
    idle: false,
    activeTask: null,
    lastError: null,
    stats: { ticks: 0, postsPublished: 0, dmsSent: 0, cascadesPaused: 0, skipped: 0, failed: 0 },
    logs: [],
  });
  await beatHeartbeat(new Date(Date.now() + BASE_INTERVAL_MS).toISOString());
  logEvent('info', 'worker started', { pid: process.pid, intervalMs: BASE_INTERVAL_MS, dataDir, backoffCapMs: MAX_INTERVAL_MS });
  appendLogFile(`running (pid ${process.pid}, every ${Math.round(BASE_INTERVAL_MS / 1000)}s, backoff up to ${Math.round(MAX_INTERVAL_MS / 60000)}min) - data: ${dataDir}`);
  safeWrite(process.stdout, `[jobfinder:worker] running (pid ${process.pid}, every ${Math.round(BASE_INTERVAL_MS / 1000)}s)\n`);

  // Idempotent signals: only the first one triggers the graceful stop.
  const onSignal = (signal) => () => {
    void stop(signal).catch((err) => {
      reportUnexpected('graceful stop failed', err);
      process.exit(1);
    });
  };
  process.on('SIGINT', onSignal('SIGINT'));
  process.on('SIGTERM', onSignal('SIGTERM'));
  process.on('SIGBREAK', onSignal('SIGBREAK'));

  schedule(BASE_INTERVAL_MS);
  startHeartbeat();
  // First pass shortly after boot so a fresh start does not wait a full
  // interval to process the queue.
  setTimeout(() => {
    tick().catch(() => {});
  }, 1_500);
}

await main();