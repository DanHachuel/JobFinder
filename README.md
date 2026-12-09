# JobFinder

**LinkedIn automation platform.** Posts, connections/DMs and job applications — intelligent workflows in one place.

[![npm](https://img.shields.io/badge/npm-@danhachuel%2Fjobfinder-indigo)](https://www.npmjs.com/package/@danhachuel/jobfinder)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D20.19-brightgreen)](https://nodejs.org)

> ⚠️ **Use at your own risk.** Automating LinkedIn may violate LinkedIn's Terms of Service and can restrict your account. JobFinder is not affiliated with LinkedIn. The official LinkedIn API is the recommended path; the cookie fallback exists because the official API does not cover outreach and job applications. See [legal/terms.html](legal/terms.html).

## What it does

| Module | Capabilities |
|---|---|
| **Postagens** | Automatic posts from predefined themes (LLM), scheduled posts (date/time), manual text posts, history with filters, preview mandatory before publishing |
| **Conexões & DMs** | Keyword people search, batch invitations with `{{nome}}`/`{{empresa}}`/`{{cargo}}` variables, DM cascades (up to 5 messages/day, configurable interval, day delays, auto-pause on reply, manual approval), weekly/daily quotas |
| **Vagas** | Resume upload (PDF/DOCX/TXT) parsed locally, semantic match score 0–100 with skill gaps, job search, save/discard, Easy Apply automation (real execution). **Portal Connector Engine**: busca e candidatura assistida em portais externos — via **HTTP/API (providers, sem Playwright)** nos ATSs Greenhouse, Lever, Ashby e Workable (busca por empresa/board) e nos portais globais Glassdoor, Monster, Wellfound, Hired, Dice, Himalayas e RemoteOK (API pública ou parse HTML; `requires_js` quando o site exige JavaScript); Indeed e Gupy seguem no motor com Playwright, match calculado pela API de IA (OpenAI) configurada em Configurações — score, lacunas e resumo por vaga; sem a chave, o match falha com erro claro em vez de fabricar score — e respostas de formulário pelo mesmo LLM, fila de candidaturas processada pelo worker com limite diário configurável. A tela de Vagas separa **LinkedIn** (Fluxo A: **busca pública de vagas sem conta conectada** — guest com dropdown de países, login exigido apenas para candidaturas com Easy Apply) de **Portais externos** (Fluxo B) |

Everything is driven from a React dashboard at `http://localhost:4040` — metric cards, Chart.js charts, progress and quota bars, toasts.

A **background worker** (separate Node process, sempre spawnado do runtime permanente `~/.jobfinder/runtime` — nunca do cache do npx) keeps the queues moving even with the browser closed: scheduled posts are published, DM cascades advance on their own, and the job application queue (portais + LinkedIn) is processed — always respecting the daily limits. Since 0.1.33 every action is REAL: without a connected LinkedIn channel the automation stops with an explicit error instead of pretending it worked. With an empty queue the worker applies exponential backoff (30 s → 60 s → 2 min → … → 15 min cap) and idles at ~0% CPU; any real work — or resuming it from the UI — snaps the interval back to 30 s.

## Requirements

- **Node.js ≥ 20.19** (developed/tested on Node 22)
- The automation browser is prepared automatically on the first run — there is no manual step. The terminal only shows "Preparando o JobFinder..." while it happens in the background
- Optional: an **LLM API key** (OpenAI, DeepSeek or Anthropic) configured in the UI (Settings) — used for post/DM drafts, job match and open form answers. All AI calls go straight from your machine to the provider you configure

## Install (delivered per version)

Windows / CMD / MobaXterm:

```bash
npx.cmd --yes --prefer-online @danhachuel/jobfinder@0.1.45 install
npx.cmd --yes --prefer-online @danhachuel/jobfinder@0.1.45
```

Normal terminal (Linux/Mac):

```bash
npx --yes --prefer-online @danhachuel/jobfinder@0.1.45 install
npx --yes --prefer-online @danhachuel/jobfinder@0.1.45
```

`install` creates `~/.jobfinder/` (config, auth, channels, topics, posts, connections, dm-cascades, jobs, applications, resume, logs). It is safe to re-run: existing data is never overwritten.

## First login

The app is protected by a local session. **Credentials are never displayed** — not on the login screen, not in the terminal, and not in this document.

The single first-run account is created in `~/.jobfinder/auth.json` on the first boot. Define your own initial credentials through the environment **before** the first start:

```bash
# Windows (PowerShell)
$env:JOBFINDER_INITIAL_EMAIL = "voce@exemplo.com"
$env:JOBFINDER_INITIAL_PASSWORD = "sua-senha-forte"
npx --yes --prefer-online @danhachuel/jobfinder@0.1.45

# Linux / macOS
JOBFINDER_INITIAL_EMAIL="voce@exemplo.com" \
JOBFINDER_INITIAL_PASSWORD="sua-senha-forte" \
npx --yes --prefer-online @danhachuel/jobfinder@0.1.45
```

Alternative: create the account directly in `~/.jobfinder/auth.json` (see the `user` object) before starting the app.

- Without a session every screen redirects to `/login` (and the API answers `401`).
- The password is stored hashed (scrypt) in `~/.jobfinder/auth.json` — never in plain text. Change it in **Configurações → Segurança** right after the first login.
- **Sair** (sidebar footer) ends the session.

## Usage

1. Start the app → open `http://localhost:4040` → log in with the credentials you configured
2. **Integrações** → connect LinkedIn:
   - **Recommended:** create your LinkedIn app ([Criar API Oficial do LinkedIn](legal/)) → paste Client ID/Secret → run the OAuth flow
   - **Fallback:** export cookies with ["Get cookies.txt LOCALLY"](https://chromewebstore.google.com/) and upload `cookies.txt`
3. **Configurações** → choose your LLM provider and tune the rate limits (100 invites/week, 5 DMs/day, 20 applications/day by default)
4. **Dry-run is ON by default** — explore the whole app safely; disable it in **Configurações → Execução** when you are ready (the header then shows the red `Real Mode` badge)
5. The **worker** starts with the app and keeps processing the queues in the background — the header badge shows active/paused/stopped, and the Painel (or Configurações → Execução) lets you pause, resume or force a pass. Closing the browser never pauses the automations
6. Publish posts, connect with people, run DM cascades, match and apply to jobs

### Useful flags

```bash
node scripts/cli.mjs                        # FOREGROUND (padrão): trava o terminal, logs na tela
node scripts/cli.mjs start                  # alias do padrão
node scripts/cli.mjs --port 3031            # porta customizada
node scripts/cli.mjs --data-dir .           # diretório de dados customizado
node scripts/cli.mjs --port 4050          # porta customizada
node scripts/cli.mjs kill                   # encerra TUDO (servidor + worker) e libera a porta
node scripts/cli.mjs --version              # versão
```

### Como encerrar

| Situação | Comando |
|---|---|
| Parada normal | **Ctrl+C** no terminal — mata o servidor e o worker e devolve o prompt |
| Janela fechada no "X" (app em background) | `node scripts/cli.mjs kill` (ou `npx ... kill`) — mata a árvore de processos e libera a porta |

> Fechar a janela no "X" **deixa o app rodando** em background por design — o
> servidor fica vivo até o `kill` (ou o próximo `start`, que substitui a
> instância anterior). O PID do servidor fica em `~/.jobfinder/jobfinder.pid`.
node scripts/cli.mjs --version              # versão
```

## Rodando como Serviço (Windows/Linux)

Desde a **0.1.21** o JobFinder usa **runtime permanente + foreground** (a mesma arquitetura do `@danhachuel/pandanews` 0.6.x):

1. **Runtime permanente** — o código do servidor é copiado para `~/.jobfinder/runtime` e as dependências de produção são instaladas lá dentro. O Express **nunca** sobe de dentro do cache do `npx`, que é o que causava o `EBUSY` no Windows (o npx renomeia/limpa o cache enquanto um processo vivo segura arquivos ali).
2. **Foreground inquebrável** — o launcher prende o terminal com uma âncora de 24 h (`setInterval` sem `unref`) e o servidor sobe como filho. O terminal **não volta ao prompt** até você encerrar. Os logs aparecem na tela.
3. **Ctrl+C encerra tudo** — `SIGINT`/`SIGTERM`/`SIGBREAK` matam a árvore de processos (servidor + worker, via `taskkill /F /T` no Windows), limpam o lock e saem com código 0.
4. **Janela fechada no "X" = zumbi por design** — o servidor fica em background (console próprio) e continua respondendo até o `jobfinder kill`. É o comportamento do PandaNews: fechar o terminal não derruba o app.
5. **Lock de instância** — `~/.jobfinder/jobfinder.pid` registra o PID do servidor e do launcher. `kill` encerra por ambos e pelo dono da porta (rede de segurança). Antes de subir, o launcher também mata a instância anterior, então nunca há dois servidores brigando pela mesma porta.

O foreground é o **comportamento padrão**: `npx @danhachuel/jobfinder` (ou `jobfinder start`) sobe e fica preso ao terminal.

### 1. Foreground (padrão)

```bash
npx.cmd --yes --prefer-online @danhachuel/jobfinder@0.1.45           # Windows/CMD/MobaXterm
npx --yes --prefer-online @danhachuel/jobfinder@0.1.45 --port 4050   # porta customizada
node scripts/cli.mjs start --port 4242                               # direto do repo
```

Saída típica:

```
Preparando o runtime permanente (~/.jobfinder/runtime) — o servidor não roda mais do cache do npx...
Runtime pronto em C:\Users\voce\.jobfinder\runtime
 JobFinder v0.1.21 (npm: 0.1.21) — LinkedIn automation platform
 URL      : http://127.0.0.1:4040
 Ctrl+C encerra (janela fechada no X deixa o servidor em background — use "kill").

[jobfinder] JobFinder v0.1.21 (npm 0.1.21) listening on http://127.0.0.1:4040
[jobfinder] starting on http://127.0.0.1:4040
```

### 2. Encerrar

```bash
# Parada normal (no terminal onde o app roda): Ctrl+C

# Se fechou a janela no X (app em background) — em qualquer terminal:
node scripts/cli.mjs kill
npx --yes --prefer-online @danhachuel/jobfinder@0.1.45 kill
```

O `kill` lê o `jobfinder.pid`, mata a árvore (`taskkill /F /T`), confere o dono da porta **e** varre a linha de comando de todo `node.exe` com caminho contendo `jobfinder` — eliminando inclusive órfãos de execuções anteriores (o worker que nasceu no cache do npx não aparece no lock nem na porta). Se nada estiver rodando, responde `O JobFinder já está parado.`

> **Dica (Windows/npx):** use sempre `--prefer-online`. Sem ele o npx pode
> reaproveitar um bucket de cache antigo (com uma versão defasada do CLI) em
> vez de baixar a versão pedida. Instalação global
> (`npm install -g @danhachuel/jobfinder@0.1.45`) não tem esse problema.

### 3. Script nativo do Windows — `scripts\start-windows.ps1`

Duplo clique ou PowerShell: detecta porta em uso, dispara o CLI (que prepara o runtime e sobe o servidor em foreground), confere o `/api/health` e informa PID, runtime e log.

```powershell
.\scripts\start-windows.ps1                       # versão latest do npm
.\scripts\start-windows.ps1 -Version 0.1.17        # versão fixa
.\scripts\start-windows.ps1 -Local                 # working copy (desenvolvimento)
.\scripts\start-windows.ps1 -Stop                  # encerra
.\scripts\start-windows.cmd                        # wrapper para duplo clique
```

### 4. PM2 — serviço de verdade (Windows e Linux)

Reinicia em caso de crash, gerencia logs e sobrevive ao fechamento da sessão. O `ecosystem.config.cjs` aponta para o servidor do runtime (não para o launcher, que destacaria e retornaria).

```bash
npm i -g pm2                 # ou: npx pm2
npm run pm2:start            # sobe
npm run daemon:logs          # acompanha os logs
npm run pm2:stop             # para
```

`pm2` é dependência **opcional**: sem ela o app continua funcionando normalmente pelos caminhos 1–3 — a regra do projeto é executar nativamente, sem infraestrutura obrigatória.

| Forma | Sobrevive ao terminal? | Logs | Uso |
|---|---|---|---|
| **Foreground (padrão)** | sim (zumbi até o `kill`) | no terminal | servidor local, o caso comum |
| `start-windows.ps1` | sim | `~/.jobfinder/jobfinder.log` | Windows, duplo clique |
| PM2 | sim (reinicia) | `pm2 logs` | serviço de longo prazo |
## Screenshots

> Painel, Postagens, Conexões, Cascatas de DM, Vagas, Candidaturas, Integrações e Configurações — see the walkthrough in the app header (**Ver tutorial**) or open the app — every action needs a connected LinkedIn account (Integrações). Screenshots are published with each release in the GitHub Releases.

## Where the data lives

```
~/.jobfinder/
├── config.json          # LLM provider, LinkedIn auth, rate limits
├── auth.json            # local user + scrypt password hash + session secret
├── channels.json        # LinkedIn accounts (OAuth tokens or cookies — local only)
├── topics.json          # themes for automatic posts
├── posts.json           # drafts, scheduled, published, failed
├── connections.json     # invitations sent
├── dm-cascades.json     # DM sequences in progress
├── jobs.json            # saved/discarded jobs + match scores
├── applications.json    # applications + reports
├── resume.json          # parsed resume
├── worker-state.json    # background worker: intervalo/próximo tick, fila ativa, últimas ações
├── worker-heartbeat.jsonl  # liveness do worker (uma linha append-only por batida de 5 s)
├── worker-control.json  # estado desejado do worker (running | paused)
├── jobfinder.log        # log do servidor quando destacado (start-windows.ps1 / PM2)
├── jobfinder.pid        # lock da instância: PID, porta, versão
├── runtime/             # RUNTIME PERMANENTE: código do servidor + node_modules
└── logs/YYYY-MM-DD.jsonl
```

No cloud sync, no telemetry, no accounts.

## Development

```bash
npm install                       # root (server) deps
npm run dev                       # API (4040) + UI dev server (5173) in parallel
npm run build                     # builds the UI into src/ui/dist
npm start                         # production-style start (serves the built UI)
```

Manual smoke tests (start a temporary server + Playwright for the UI):

```bash
node scripts/manual-tests/fase1-auth.mjs                # API: login, sessão, troca de senha, config sem chave extinta
node scripts/manual-tests/fase1-services.mjs            # API: ações sem canal = 503 channel_required (nunca simula)
node scripts/manual-tests/fase1-ui-e2e.mjs             # UI (Playwright): login, badges, configurações, logout
node scripts/manual-tests/fase2-worker.mjs             # worker: spawn, filas, limite de DMs, órfãos, estresse
node --test tests/test_worker_controls.js              # backoff do worker, entry do runtime, heartbeat
node scripts/manual-tests/fase3-seed-env.mjs           # segurança: seed por env, nenhuma credencial exposta
node scripts/manual-tests/fase4-npx-start.mjs          # npx/cwd estranho: versão correta, processo vivo, HTTP 200
node scripts/manual-tests/fase5-foreground-kill.mjs    # foreground, kill, zumbi do X
node scripts/manual-tests/fase6-runtime.mjs            # runtime permanente: lock, worker, kill
node scripts/manual-tests/fase7-portals.mjs            # Portal Connector Engine: catálogo, busca, candidatura real, fila
node scripts/manual-tests/startup-keepalive.mjs        # runtime: boot, unhandledRejection, EPIPE, sinais
node --test tests/*.js                                # contratos/concorrência/UI (stubs por enquanto)
```

### Regression-prevention skills (read before changing code)

[AGENTS.md](AGENTS.md) is the entry point: every agent (and every task) must read the seven
skills in `.agents/skills/` before touching the repo — systemic view of dependencies, one
session per repository, surgical scope (no unrequested refactors), atomic JSON writes through
the store, Windows runtime resilience, contract tests that exercise real behavior, and
predictable React state.

Layout: `scripts/cli.mjs` (launcher — embute o Express via import: o `app.listen()` roda no próprio processo) · `src/server/` (Express API, JSON store, LinkedIn + LLM services, worker autônomo) · `src/ui/` (React + Vite + Tailwind v4) · `.agents/skills/` (regression rules) · `tests/` (contract/concurrency/UI stubs).

## Publishing

Versions use the visual `MAJOR.MINOR.PATCH` scheme with a two-digit PATCH (`0.0.01` → after `0.0.99` comes `0.1.00`; after `0.9.99` comes `1.0.00`). npm publishes the normalized SemVer form (`0.0.01` → `0.0.1`) — always use the canonical registry version in install commands.

Releases happen **exclusively via GitHub Actions** (`.github/workflows/publish-npm.yml`): bump version → commit/push → dispatch with dist-tag `next` → push tag `vX.Y.ZZ` → the workflow verifies the tarball and promotes it to `latest`. Every change is recorded in [CHANGELOG.md](CHANGELOG.md).

## Legal

- [Legal index](legal/index.html) · [Privacy Policy](legal/privacy.html) · [Terms of Use](legal/terms.html)

Key points: your data stays in your own JSON store, no data is sent to any JobFinder server, cookies are never shared, you are responsible for respecting LinkedIn's rate limits and for every action taken on your account.

## License

[MIT](LICENSE) © 2026 Dan Pariente Hachuel
