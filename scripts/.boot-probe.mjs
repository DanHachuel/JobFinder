/** Probe de boot: sobe o servidor e captura a causa de um code 1. */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const home = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bootprobe-')), 'data');
fs.mkdirSync(home, { recursive: true });
const port = process.env.PROBE_PORT ?? '4390';

const child = spawn(process.execPath, ['src/server/index.mjs'], {
  cwd: process.cwd(),
  env: { ...process.env, JOBFINDER_HOME: home, JOBFINDER_PORT: port, JOBFINDER_NO_WORKER: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let out = '';
child.stdout.on('data', (d) => { out += d; });
child.stderr.on('data', (d) => { out += d; });
child.on('exit', (code, signal) => {
  console.log(`EXIT code=${code} signal=${signal}`);
  console.log('--- saida ---');
  console.log(out.trim() || '(vazia)');
  const errLog = path.join(home, 'server-error.log');
  console.log('--- server-error.log ---');
  try {
    console.log(fs.readFileSync(errLog, 'utf8').slice(-2000) || '(vazio)');
  } catch (e) {
    console.log('(nao existe:', e.code + ')');
  }
  console.log('--- home:', home);
  process.exit(0);
});
setTimeout(() => {
  console.log('AINDA VIVO apos 25s (boot ok)');
  child.kill();
  setTimeout(() => { console.log('--- saida ---'); console.log(out.trim() || '(vazia)'); process.exit(0); }, 1500);
}, 25000);