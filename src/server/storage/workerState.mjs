/**
 * JobFinder — worker state/control files (cross-process coordination).
 *
 * The background worker (src/server/worker.mjs) is a SEPARATE process from
 * the API. They exchange information through JSON files in the data
 * directory, always written through the JsonStore (atomic tmp + rename):
 *
 *   worker-state.json    written by the WORKER: heartbeat, status, active
 *                        task, next tick, recent actions, counters.
 *   worker-control.json  written by the API: the desired state
 *                        ('running' | 'paused') requested from the UI.
 *
 * Each process keeps its own JsonStore cache, so both sides invalidate the
 * cache before reading the shared file (the "external editor" case — here
 * the external editor is simply the other process). Writes never race: the
 * worker only writes state, the API only writes control.
 *
 * LIVENESS (0.1.22): the 5 s heartbeat used to rewrite the whole
 * worker-state.json (atomic tmp + rename) — synchronous disk churn on the
 * worker's hot path, one of the causes of the 113% CPU orphan. Liveness now
 * lives in worker-heartbeat.jsonl: ONE appended line per beat (append-only,
 * no tmp/rename, fs.promises) — auxiliary log data, not JSON state, so the
 * JsonStore rule (atomic-write-guard) still holds for every state file.
 * worker-state.json keeps its own `heartbeatAt` as a fallback, and reads
 * stay backward compatible with workers from previous versions.
 */

import fs from 'node:fs';
import path from 'node:path';

const STATE_FILE = 'worker-state.json';
const CONTROL_FILE = 'worker-control.json';
const HEARTBEAT_FILE = 'worker-heartbeat.jsonl';

/** Age after which a heartbeat is considered stale (worker presumed dead). */
export const HEARTBEAT_STALE_MS = 20_000;

/** How many action lines the worker keeps in the state file. */
export const LOG_LIMIT = 50;

export function defaultWorkerState() {
  return {
    schemaVersion: 1,
    pid: null,
    status: 'stopped', // running | paused | stopped
    startedAt: null,
    stoppedAt: null,
    heartbeatAt: null,
    lastTickAt: null,
    nextTickAt: null,
    intervalMs: null,
    idle: false, // true = backoff ativo (3+ ticks sem trabalho)
    activeTask: null,
    lastError: null,
    stats: { ticks: 0, postsPublished: 0, dmsSent: 0, cascadesPaused: 0, skipped: 0, failed: 0 },
    logs: [],
  };
}

export function defaultWorkerControl() {
  return {
    schemaVersion: 1,
    desired: 'running', // running | paused
    requestedAt: null,
    requestedBy: null,
  };
}

/** Fresh read of a shared file (cache invalidated: the other process owns it). */
function readShared(store, name, fallback) {
  store.invalidate(name);
  return store.read(name, fallback);
}

export function readWorkerState(store) {
  return { ...defaultWorkerState(), ...(readShared(store, STATE_FILE, null) ?? {}) };
}

export function readWorkerControl(store) {
  return { ...defaultWorkerControl(), ...(readShared(store, CONTROL_FILE, null) ?? {}) };
}

/** Append an action line (kept in memory order, newest last). */
export function appendLog(logs, entry) {
  const line = { ts: new Date().toISOString(), ...entry };
  return [...(Array.isArray(logs) ? logs : []), line].slice(-LOG_LIMIT);
}

/**
 * Last heartbeat line of worker-heartbeat.jsonl.
 * Append-only: reading is just the tail, and a partially written last line
 * (crash mid-append) is skipped in favour of the previous one.
 * @param {string} dataDir
 * @returns {{ pid: number, at: string, status?: string, nextTickAt?: string | null } | null}
 */
export function readWorkerHeartbeat(dataDir) {
  if (!dataDir) return null;
  let raw;
  try {
    raw = fs.readFileSync(path.join(dataDir, HEARTBEAT_FILE), 'utf8');
  } catch {
    return null; // first run (or cleaned home): no beat yet
  }
  const lines = raw.split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      const beat = JSON.parse(line);
      if (beat?.pid && beat.at) {
        return { pid: beat.pid, at: beat.at, status: beat.status ?? null, nextTickAt: beat.nextTickAt ?? null };
      }
    } catch {
      /* torn/partial line: try the previous one */
    }
  }
  return null;
}

/**
 * Who owns the worker slot right now: pid + heartbeat timestamp.
 * Reads the heartbeat log first, falling back to the state file's
 * heartbeatAt (worker of a previous version, or a home migrated forward).
 */
export function currentWorkerOwner(store) {
  const beat = readWorkerHeartbeat(store?.dataDir);
  if (beat) return beat;
  const state = readWorkerState(store);
  if (state.pid && state.heartbeatAt) {
    return { pid: state.pid, at: state.heartbeatAt, status: state.status ?? null, nextTickAt: state.nextTickAt ?? null };
  }
  return null;
}

/**
 * True when the worker heartbeat is recent enough to consider it alive.
 * @param {import('./jsonStore.mjs').JsonStore} store
 */
export function isWorkerAlive(store, now = Date.now()) {
  const owner = currentWorkerOwner(store);
  if (!owner?.at) return false;
  const age = now - new Date(owner.at).getTime();
  return Number.isFinite(age) && age >= 0 && age < HEARTBEAT_STALE_MS;
}

/**
 * Status consumed by the UI.
 *
 * `desired` (control file, written by the UI) is the source of truth for
 * running/paused: the state file is only refreshed by the worker on its next
 * tick, so trusting `state.status` would show a stale "paused" right after
 * the user pressed start. The worker being alive (heartbeat) is what
 * distinguishes "running/paused" from "stopped". `idle` exposes the 0.1.22
 * backoff: alive, but waiting on the long interval (queue empty).
 */
export function workerStatusView(store, now = Date.now()) {
  const state = readWorkerState(store);
  const control = readWorkerControl(store);
  const alive = isWorkerAlive(store, now);
  const desired = control.desired === 'paused' ? 'paused' : 'running';
  const status = !alive ? 'stopped' : desired;
  return {
    isRunning: status === 'running',
    status,
    desired,
    pid: alive ? currentWorkerOwner(store)?.pid ?? null : null,
    activeTask: status === 'running' ? state.activeTask ?? null : null,
    lastTickAt: state.lastTickAt ?? null,
    nextTickAt: state.nextTickAt ?? null,
    intervalMs: state.intervalMs ?? null,
    idle: alive && state.idle === true,
    lastError: state.lastError ?? null,
    stats: state.stats ?? defaultWorkerState().stats,
    logs: (state.logs ?? []).slice(-10).reverse(),
  };
}