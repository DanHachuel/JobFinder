# TODO — v0.1.22: CPU leak, processo órfão e backoff do worker

## Diagnóstico (forense)
Worker órfão 9h a 113% CPU, rodando do cache do npx; loop 30s sem idle exit;
I/O síncrono a cada tick/heartbeat; `kill` não matava a árvore inteira.

## Plano

### 1. Worker nunca roda do cache do npx
- [x] `src/server/workerRuntime.mjs`: `resolveWorkerEntry({home, moduleDir})` — prioridade
      `<home>/runtime/src/server/worker.mjs`; se `moduleDir` estiver em cache `_npx`,
      NUNCA usar entry local (erro explícito se runtime ausente); fallback repo (dev).
- [x] `spawnWorker`: cwd do spawn = raiz do entry resolvido; passa `JOBFINDER_SUPERVISOR_PID`.
- [x] `src/server/index.mjs`: `startWorker` com try/catch — falha de resolução não derruba o boot.

### 2. Backoff exponencial + I/O assíncrono
- [x] `src/server/workerBackoff.mjs` (novo): `nextDelayMs({idleStreak, base, max})` puro —
      streaks 1-2 = base; a partir do 3º tick ocioso dobra (60s → 2min → 4min → 15min teto).
- [x] `src/server/worker.mjs`: idleStreak (trabalho encontrado → 0; unpause da UI → 0 + tick
      imediato); `intervalMs`/`idle` publicados no estado.
- [x] Heartbeat: arquivo `worker-heartbeat.jsonl` (append-only) via `fs.promises.appendFile`
      — sem tmp/rename a cada 5s. `worker-state.json` segue pelo JsonStore, só no tick.
- [x] Remover `patchStateSync`, `fs.appendFileSync`, `fs.writeFileSync` do worker (async).
- [x] `src/server/storage/logger.mjs`: `writeAsync` (fs.promises.appendFile); worker usa async.
- [x] `src/server/storage/workerState.mjs`: `readWorkerHeartbeat`; `isWorkerAlive`/`workerStatusView`
      com fallback compat para estado antigo.
- [x] `src/server/storage/bootstrap.mjs`: `worker-heartbeat.jsonl` em DATA_FILES.

### 3. Auto-encerramento (parent check)
- [x] worker: `supervisorIsGone()` — stdin EOF (já existia) + `JOBFINDER_SUPERVISOR_PID`
      vivo e igual a `process.ppid`; qualquer erro != ESRCH conta como vivo (sem suicídio
      indevido). Pai morto → exit(0) imediato.

### 4. Kill absoluto
- [x] `scripts/cli.mjs`: varredura de `node.exe` cuja linha de comendo bata o entrypoint
      (absoluto com `jobfinder` no caminho, ou relativo `src/server/*.mjs` / `scripts/cli.mjs`)
      e `taskkill /F /T /PID` em cada um (Windows: `Get-CimInstance`; Unix: `/proc/*/cmdline`);
      aplicada no `kill` e no shutdown (Ctrl+C). Exclui o próprio PID. **NÃO** aplicada no
      `killPreviousInstances` (start): a varredura não distingue homes — lock + porta + EOF
      do pipe já cobrem a instância anterior sem matar workers de outros cenários.
- [x] Forense da implementação: `detached: true` em `spawnSync` zera o stdout no Windows
      (a varredura lia string vazia e o kill não matava nada) — removido dos spawnSync do launcher.

### 5. Testes
- [x] `tests/test_worker_controls.js` (node:test, comportamento real): backoff 30s→…→15min teto,
      reset; `resolveWorkerEntry` nunca aponta para cache `_npx`; parse do heartbeat.
- [x] Smoke manual do worker (backoff 4s→8s→16s com fila vazia; reset ao publicar; SIGTERM ok).
- [x] Diagnóstico do kill ponta a ponta: workers absoluto + relativos → nenhum sobrevive.
- [x] Suíte completa (todas verdes): fase1-auth 32/32, fase1-services 16/16, fase1-ui-e2e 40/40,
      startup-keepalive 38/38, fase2-worker 40/40, fase5 20/20, fase6 22/22,
      `node --test tests/*.js` (16 pass, 0 fail, 4 skips stub).

### 6. Release
- [x] Bump 0.1.22: package.json, src/ui/package.json, 2 package-lock.json.
- [x] CHANGELOG 0.1.22 (texto do pedido) + README (seção encerrar/worker/dados).
- [x] commit d2873f3 → push origin main (rebase feito) → workflow_dispatch
      dist_tag=next (run 46774066346, success) → tag v0.1.22 pushada
      (run 46774893951, success). npm: latest=0.1.22, next=0.1.22.

## Fechamento 0.1.23 (docs + regra de entrega)

- [x] Regra 8 (FORMATO OBRIGATÓRIO DE ENTREGA) adicionada ao AGENTS.md.
- [x] CHANGELOG [0.1.23]: registro do incidente de entrega + fix do flake de boot.
- [x] Bump 0.1.23 (package.json, src/ui/package.json, 2 package-lock.json).
- [x] Fix contract-test-guard 7: `waitHealth` determinístico substitui o sleep fixo
      de 1.5 s em fase1-auth-dryrun.mjs e fase1-dryrun-services.mjs (causa do
      "fetch failed" em cold start — não era falha do produto).
- [x] Suíte no estado final: auth 32/32 + services 16/16 (isoladas, pós-fix),
      e2e 40/40, keepalive 38/38, fase2 40/40, fase5 20/20, fase6 22/22,
      node --test 16 pass/0 fail — 216 checks.
- [x] commit 20ab58a → push; workflow_dispatch dist_tag=next (run
      46944897934, success); tag v0.1.23 (run 46948657183, success).
      npm: latest=0.1.23, next=0.1.23.

## Revisão (preencher ao fim)
- Causas-raiz confirmadas em código: (1) spawn do worker sem resolver runtime → cache npx;
(2) heartbeat com reescrita atômica síncrona + loop fixo → CPU; (3) supervisor sem checagem
efetiva de ppid/pid declarado → órfão; (4) varredura do kill inutilizada pelo `detached` em
`spawnSync` (Windows) — o bug que fez o kill "passar" sem matar.
- Riscos conhecidos aceitos: varredura do kill não distingue data dir (contrato explícito do
comando kill); state `intervalMs` agora dinâmico; worker de instalação antiga (só
worker-state.json) segue compatível via fallback de heartbeat.