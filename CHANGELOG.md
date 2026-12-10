# Changelog

All notable changes to JobFinder are documented in this file.

**Version labels** use a two-digit PATCH (`0.0.01` → after `0.0.99` comes `0.1.00`; after `0.9.99` comes `1.0.00`). npm publishes the normalized SemVer form (`0.0.01` → `0.0.1`), which is what install commands must use.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.1.48] - 2026-12-10

**Fix(Critical): Validação de integridade do node_modules no runtime e fallback automático para npm install.**

### Fixed

- **`Cannot find module 'ms'` no boot (Windows)**: a cópia do `node_modules` para `~/.jobfinder/runtime` era validada apenas pela existência do `express` — uma cópia parcial (a dependência transitiva `ms` do `debug` ficava de fora) passava pelo teste e o servidor morria no boot com `MODULE_NOT_FOUND`. Agora a validação é **profunda** (`scripts/runtime-modules.mjs`): `express`, `debug`, `ms`, `body-parser`, `mammoth`, `pdfjs-dist` e `playwright` precisam estar presentes. Cópia incompleta conta como falha e o instalador **cai automaticamente para `npm install`** (com e sem `--ignore-scripts`) — que traz a árvore de dependências completa.
- **Mensagem amigável no boot corrompido**: se o servidor morrer por módulo ausente, o terminal mostra *"O ambiente local está corrompido. O sistema tentará reinstalar automaticamente na próxima execução."* (nada de `code 1` cru) e o runtime é **invalidado** (marcador de versão removido) para a próxima execução reinstalar silenciosamente.
- **Dependências do runtime explícitas**: `body-parser`, `debug` e `ms` promovidos a `dependencies` diretas no `package.json` (o `package.json` do runtime copia essa lista) — o `npm install` do runtime não pode mais nascer incompleto.

## [0.1.47] - 2026-12-09

**Feat(Portals): Implementação de todos os ATSs restantes e expansão massiva de portais via API HTTP.**

### Added

- **7 ATSs novos** (`providers/ats/`, todos sem Playwright): **SmartRecruiters** (API pública de postings — confirmada HTTP 200), **Recruitee**, **Breezy HR**, **Teamtailor**, **Personio** (parse HTML SSR), **iCIMS** (POST HTTP) e **Workday** (API CXS pública). Busca por empresa/board; candidatura devolve `needs_intervention` com o link — nenhum ATS expõe endpoint público de submissição e nada é fingido.
- **8 portais públicos novos** via API/HTTP real: **Remotive**, **Jobicy**, **Arbeitnow**, **We Work Remotely** (RSS), **Working Nomads**, **4 Day Week**, **The Muse** e **BuiltIn** (extração do `__NEXT_DATA__`) — todos confirmados por probing real (HTTP 200 com JSON/RSS/HTML SSR).
- **5 portais com chave de API** (chave em `config.portalApiKeys`; sem chave o portal fica bloqueado na UI): **Adzuna**, **Reed** (Basic), **USAJobs**, **FindWork**, **Jooble** (POST). Sem chave, o provider devolve `requiresKey` — nunca erro.
- **Portais com restrição declarada** (busca indisponível, sem Playwright): ZipRecruiter, Google Jobs, SimplyHired, CareerBuilder (`requiresJs`) e Upwork (`requiresOAuth`).
- **UI**: a lista de portais mostra o motivo do bloqueio ("requer navegador (JS)", "requer autenticação OAuth", "requer chave de API em Configurações") e só deixa selecionar o que é realmente buscável; portais com chave ganharam `keyConfigured` no `GET /api/jobs/portals`.

### Changed

- **Registry**: 83 portais (37 implementados, todos com campo `provider` quando o caminho é HTTP); `listPortals()` expõe `requiresJs`/`requiresOAuth`/`requiresKey`. CareerJet fica `stub requiresKey` — o endpoint de afiliados não respondeu no formato documentado neste ambiente (nada inventado).
- **Busca nos portais públicos**: passa as palavras-chave da busca para o provider (não exige mais empresa — só os ATSs usam esse formato).
- **Guard de hosts** (`_http.mjs`): allowlist por sufixo de domínio — boards em `{slug}.host` (breezy.hr, recruitee.com, teamtailor.com) são aceitos sem abrir SSRF; hosts privados continuam bloqueados.

## [0.1.46] - 2026-12-09

**Fix(UI): Remove redundância do LinkedIn na aba de Portais Externos.**

### Fixed

- **LinkedIn não aparece mais na lista de portais externos** (aba "Portais externos" de /vagas): o LinkedIn tem aba dedicada (Fluxo A — Easy Apply via LinkedInAdapter, Playwright) e usa tecnologia diferente dos portais externos (Fluxo B — HTTP/API). A lista de checkboxes filtra o LinkedIn em todos os pontos (render por país, seleção inicial e troca de país), então ele também não é mais pré-selecionado nem enviado por engano na busca de portais. A busca do LinkedIn continua funcionando normalmente na aba "LinkedIn".

### Changed

- **`PortalsRegistry`**: o catálogo marca o LinkedIn com `isInternalFlow: true` e `listPortals()` passa a expor a flag — a UI distingue fluxo interno de portal externo pelo contrato da API, não apenas pelo id.

### Added (testes)

- `tests/test_portals.js`: contrato do registry — `isInternalFlow` é verdadeiro só no LinkedIn e chega à UI via `listPortals()`.
- `scripts/manual-tests/fase1-ui-e2e.mjs`: clique real na aba "Portais externos" — LinkedIn ausente da lista, portais externos presentes (ex.: Indeed) e filtro por país correto (Israel lista Drushim/Hired e não lista Gupy nem LinkedIn).

## [0.1.45] - 2026-12-09

**Feat(LLM): Implementa Expansão de Provedores (Google/NVIDIA), Teste de API e Cascata de Redundância (Failover) com Priorização.**

### Added

- **Dois provedores novos**: **NVIDIA NIM** (`https://integrate.api.nvidia.com/v1`, compatível com OpenAI) e **Google Gemini** (API REST própria, `generateContent`). Catálogo único em `src/server/services/llm/providers.mjs` — adicionar um provedor passa a ser uma linha.
- **Cascata de redundância** (`src/server/services/llm/cascade.mjs`): `generateText()` percorre `llmProviders` **ordenado por `priority`** e usa a primeira que responde. Falha (chave inválida, cota, timeout de 30 s, HTTP 4xx/5xx) é registrada (`[LLM Cascade] Provedor X falhou: … Tentando o próximo...`) e o próximo provedor é chamado. **As chamadas são estritamente sequenciais** — nunca duas LLMs ao mesmo tempo. Se todos falharem: `AllLLMProvidersFailed` (HTTP 502, exposto ao usuário com o histórico das tentativas).
- **Rotas**: `GET /api/llm/providers` (catálogo para a UI), `GET /api/llm/models?provider&apiKey` (IDs de modelos; **a chave nunca é persistida**) e `POST /api/llm/test { provider, apiKey, model }` (chamada real mínima; devolve `{ ok, error?, durationMs? }`).
- **UI de Configurações**: o dropdown único de provedor foi substituído por uma **lista dinâmica ordenável** (`components/LlmProviders.jsx`) — adicionar/remover provedores, mover prioridade (↑ ↓), dropdown de modelo carregado dinamicamente, "Testar API" por linha com toast individual e chave sempre mascarada (`***`).

### Changed

- **Match de vagas e geração de posts** passaram a usar a cascata: `matchJobWithLLM`/`answerOpenQuestion` (Vagas) e `generatePost` (Postagens) chamam `generateText()` — o failover vale para todo o produto, não só para um endpoint.
- **`config.json`** aceita `llmProviders: [{ provider, apiKey, model, priority }]`. O formato antigo (`llm` único) é **migrado automaticamente** para `llmProviders[0]` na leitura (`migrateLegacyLlmProviders`), e o consumidor legado continua funcionando — ninguém perde configuração.
- `PUT /api/config` valida a lista, normaliza prioridades (1, 2, 3…) e **preserva a chave salva** quando a UI devolve `***`/vazio (nunca sobrescreve a chave real com a máscara).

### Added (testes)

- `tests/test_llm_cascade.js` (8 verificações com servidores HTTP locais no lugar dos provedores) e `scripts/manual-tests/fase11-llm-cascade.mjs` (24 verificações ponta a ponta: catálogo, listagem sem persistir chave, teste individual, salvamento com chave mascarada, **failover real no match** com prioridade 1 fora do ar, chamadas sequenciais, geração de post pela cascata e erro explícito quando todos falham).

## [0.1.44] - 2026-12-09

**Perf(Jobs): Refatoração da busca do LinkedIn para API Guest via HTTP (sem Playwright), com paginação e rate limiting.**

### Changed

- **Busca guest via HTTP puro** (`guestSearch.mjs`): a busca pública de vagas do LinkedIn passou a usar a **API Guest** (`jobs-guest/jobs/api/seeMoreJobPostings/search`) com `GET` + headers de navegador — **Playwright removido da busca** (continua exclusivo do Easy Apply). Parser próprio (zero dependência nova) extrai de cada card `<li>`: `id` (`data-entity-urn`), `title`, `company`, `location` e `url` — valendo também o link absoluto e o `datetime`.
- **Paginação controlada**: até **4 páginas (100 vagas)**, 25 por requisição via parâmetro `start`; **delay de 1,5 s** entre requisições; **429 interrompe** a paginação e devolve o que já foi obtido (não insiste); 403/anti-bot devolve erro claro `guest_blocked`.
- **Match mais rápido**: o score das vagas (LinkedIn e portais) é calculado em **lotes de 5 em paralelo** — a busca completa cabe em segundos.

## [0.1.43] - 2026-12-09

**Feat(Portals): Implementação de providers para ATSs (Greenhouse, Lever, Ashby) e portais via HTTP (sem Playwright).**

### Added

- **Camada de providers** (`src/server/services/jobs/providers/`, adaptação do padrão `career-ops`): carregamento dinâmico (`_registry.mjs`), helper HTTP com allowlist de host/timeout/teto de bytes (`_http.mjs`) e parsing defensivo (envelope inesperado = erro claro, nunca "zero vagas"). **Regra de ouro: NENHUM Playwright para portais/ATSs — só HTTP/API** (Playwright continua exclusivo do LinkedIn).
- **Providers com API pública real**: **Greenhouse** (`boards-api.greenhouse.io/v1/boards/{token}/jobs`), **Lever** (`api.lever.co/v0/postings/{company}`), **Ashby** (`api.ashbyhq.com/posting-api/job-board/{slug}`), **Workable** (`apply.workable.com/api/v1/widget/accounts/{slug}`) e **RemoteOK** (`remoteok.com/api`). Buscam por empresa: o usuário informa o nome/URL do board na busca.
- **Provider genérico HTTP** (`generic-http`): GET + parse de JSON-LD (`schema.org/JobPosting`) e heurística de links para portais sem API (Glassdoor, Monster, Wellfound, Hired, Dice, Catho, Stepstone, Himalayas). Quando o site carrega vagas só com JavaScript/anti-bot, a busca devolve `requiresJs` — a UI avisa a limitação em vez de fingir resultado.
- **Novos testes** `tests/test_providers.js` (13 verificações): servidor fixture local prova o contrato HTTP real de cada API (normalização, erro em envelope inesperado, requires_js, bloqueio de host privado/SSRF, `needs_intervention`).

### Changed

- **`PortalsRegistry`**: 15 portais agora `implemented` (os 5 providers acima + os 8 genéricos + Indeed/Gupy), todos com o campo `provider` declarado. SmartRecruiters e Workday seguem `stub` (sem API pública confirmada).
- **Busca e candidatura nos portais com provider**: a busca vai pelo HTTP do provider; a candidatura devolve `needs_intervention` com o link de apply — os ATSs não expõem endpoint público de submissição e nada é fingido.

## [0.1.42] - 2026-12-09

**Fix(Critical): Previne crash no servidor (code 1) e melhora a resiliência da autenticação no frontend.**

### Fixed

- **Crash silencioso do servidor (`[jobfinder] servidor encerrou (code 1)`)**: novo `src/server/boot-guard.mjs`, importado como **primeiro módulo** do servidor (`index.mjs`) e do worker (`worker.mjs`). Antes os handlers de crash eram instalados dentro de `start()` — ou seja, **depois** de todos os imports: uma falha de módulo (arquivo ausente no runtime, `MODULE_NOT_FOUND`, sintaxe) matava o processo sem uma única linha de diagnóstico. Agora qualquer `uncaughtException` grava a **stack completa** em `<home>/server-error.log` (escrita **síncrona**, que não se perde quando o processo morre em seguida) e no terminal; o worker usa `worker-error.log`.
- **`unhandledRejection` não derruba mais o servidor**: desde o Node 15 uma promise solta encerra o processo com exit 1 — era a morte silenciosa "logo após o banner". Agora é registrada com stack e o servidor **continua no ar**.
- **Porta presa por processo zumbi**: `killPreviousInstances` (cli.mjs) passou a fazer **polling até a porta ficar realmente livre** (até 8 s) antes de subir o novo servidor. Antes um `sleep(1s)` fixo corria o risco de iniciar o bind sobre o socket ainda preso → `EADDRINUSE` → `code 1`. Se a porta continuar ocupada, o launcher avisa qual PID a segura, em vez de morrer calado.
- **Inicialização de estado não mata o boot**: `createContext`/`createApp` estão em `try/catch` com stack completa; o `JsonStore` já degrada JSON corrompido para backup + arquivo limpo, então um `applications.json`/`worker-state.json` corrompido ou travado (EPERM/EBUSY do Windows) **não impede o servidor de subir** (validado: HTTP 200 com o arquivo corrompido).
- **"Failed to fetch" na tela de login**: o cliente de API (`lib/api.js`) converte falha de rede em `ApiError` com mensagem de produto — *"Conexão com o servidor perdida. Verifique se o terminal do JobFinder está rodando e tente novamente."* — e a tela de login faz **um retry simples** em falhas de rede antes de mostrar o erro.

### Added

- **`scripts/manual-tests/fase10-crash-resilience.mjs`** (14 verificações): crash injetado com stack no arquivo e no terminal, JSON corrompido/travado (EPERM) sem derrubar o servidor, `unhandledRejection` sem morte, worker com crash registrado em `worker-error.log` com o servidor pai vivo, e o contrato da mensagem amigável na UI.
- **Diagnóstico de causa-raiz (este ciclo)**: o `code 1` reproduzido em laboratório vinha de (a) falha durante o carregamento de módulos — coberta pelo boot-guard — e (b) corrida de porta com instância zumbi — coberta pelo `waitPortFree`. O Playwright já era 100% lazy (import dinâmico; verificado: nenhum import estático em `src/server`), então não havia launch de navegador no boot.

## [0.1.40] - 2026-12-08

**Feat(UI): Substituição do campo de localização por dropdown de países na busca do LinkedIn.**

### Changed

- **Aba LinkedIn (/vagas)**: o campo "Localização" (texto livre) foi substituído pelo dropdown **"País da busca"**, com a lista oficial de 204 países em português (nova constante `src/ui/src/lib/countries.js` — cópia fiel da "Lista de paises.md" enviada pelo usuário). Layout idêntico ao dropdown da aba Portais externos; padrão inicial "Brasil". A busca continua **pública** (sem login).
- **Backend**: a busca do LinkedIn passa a receber `country` (nome do país) e o usa no parâmetro `location` da URL pública (`buildGuestSearchUrl` em `guestSearch.mjs`) e nos filtros do Voyager (busca autenticada). `location` em texto livre segue aceito (retrocompatibilidade).

## [0.1.39] - 2026-12-08

**Fix(Jobs): Permite busca pública de vagas no LinkedIn sem exigir login (mantendo exigência apenas para Easy Apply).**

### Changed

- **Busca de vagas é ação PÚBLICA (guest)**: `searchJobs` (`services/jobs/jobSearch.mjs`) não exige mais conta do LinkedIn conectada. Sem canal, a busca roda anonimamente (Playwright sem cookies) na URL pública `https://www.linkedin.com/jobs/search?keywords=...` (`services/linkedin/guestSearch.mjs`); com canal conectado, continua usando a busca autenticada (mais dados, ex.: Easy Apply). A resposta passa a informar `mode: 'guest'` quando a busca é anônima.
- **Nada é inventado na busca pública**: se o LinkedIn exigir autenticação (authwall), a busca falha com erro claro `503 guest_blocked` ("O LinkedIn pediu autenticação para esta busca pública. Conecte sua conta em Integrações...") — nunca devolve vagas fingidas; se a página pública não tiver resultados, devolve lista vazia.
- **UI /vagas (aba LinkedIn)**: o aviso que exigia login para buscar foi substituído por "Busca pública: nenhuma conta é necessária para buscar vagas. Conecte o LinkedIn em Integrações apenas para se candidatar."; busca sem resultados mostra "Nenhuma vaga encontrada para esta busca."

### Removed

- **`simulated` das vagas do Voyager**: `extractJobs` (`services/linkedin/voyagerClient.mjs`) não carrega mais o campo `simulated` (resquício do modo extinto) em cada vaga.

## [0.1.38] - 2026-12-08

**Feat(Jobs): Match via OpenAI, limpeza de testes obsoletos e finalização da UI de Vagas.**

### Added

- **Match de vagas 100% via API de IA (OpenAI)**: `matchJobWithLLM` (`services/jobs/portals/portalMatch.mjs`) envia à API configurada em Configurações um prompt com o **texto do currículo** e a **descrição da vaga**; a resposta preenche `matchScore` (0-100), `missingSkills` (lacunas), `matchedSkills` e `matchSummary` (parágrafo explicando o score). Vale para os dois fluxos: portais externos (Fluxo B) e LinkedIn (Fluxo A — `jobSearch.scoreJob` agora usa a mesma função).
- **Contratos novos** (`tests/test_portals.js`, `fase7-portals.mjs`): endpoint OpenAI-compatible local prova que o prompt leva currículo + vaga, que a resposta define score/lacunas/resumo e que **sem API key a busca falha explícita** (`llm_key_required` — "Necessário configurar API Key da OpenAI"), sem score fabricado.
- **UI de Vagas**: resultados e "Meus Matches" exibem score, **lacunas** e **resumo** da IA; falha do match aparece no toast da busca (campo `code` por fonte em `sources[]`).

### Removed

- **Fallback local de match (TF-IDF)**: `services/jobs/matcher.mjs` deletado — nenhuma heurística offline, nenhum score simulado. Sem currículo salvo a vaga recebe score 0 com o aviso "Envie seu currículo para ver o match." (sem chamar a API).
- **Campo `simulated` do salvamento de vagas** (`jobs.json`) — resquício do modo extinto.
- **`scripts/manual-tests/fase9-modo-real.mjs`** (testava o modo dry-run extinto) e **`scripts/.extinguish.mjs`** (script one-shot de migração da 0.1.36, sem referências no código).

### Fixed

- **`fase1-screens.mjs`**: o grupo "Vagas" do sidebar é colapsável — o teste agora expande o grupo antes de navegar (as 4 capturas voltaram a ser geradas).

## [0.1.37] - 2026-12-05

**Feat(Portals): Expansão do Registry com ATSs (Greenhouse, Lever, Workday) e portais globais (Glassdoor, Wellfound, Himalayas).**

### Added

- **ATSs no catálogo de portais** (`PortalsRegistry.js`, stubs com TODO): **Greenhouse** (`boards.greenhouse.io`), **Lever** (`jobs.lever.co`), **Ashby** (`jobs.ashbyhq.com`), **Workday** (`myworkdayjobs.com`), **Workable** e **SmartRecruiters** — onde a maioria das empresas de tecnologia e grandes corporações publica suas vagas. Todos globais (`countries: ['*']`), integrados ao catálogo exibido em Vagas e ao filtro por país.
- **Grandes portais globais**: **Hired** (tech), **Himalayas** (remoto) e **RemoteOK** (remoto). Com eles, o filtro "Global" cobre LinkedIn, Indeed, Glassdoor, Monster, Wellfound, Hired, Dice, Himalayas, RemoteOK e os ATSs.
- **Opção "Global" no dropdown de país da tela de Vagas**: lista apenas os portais globais; num país específico (ex.: Alemanha) a lista segue somando os portais locais (Stepstone, XING...) aos globais — sem porta do Canadá numa busca da Alemanha.
- **Contratos de teste**: `test_portals.js` exige os 9 novos portais mapeados (globais/ATSs com `countries: ['*']` e `status: 'stub'`); `fase7-portais.mjs` valida o filtro na UI real (ATSs e portais globais aparecem com "Global"; Stepstone/Catho/Eluta desaparecem).

### Changed

- **Dice** deixa de ser restrito aos EUA (portal global de tecnologia); **Glassdoor** (antes Holanda) e **Monster** (antes Alemanha) passam a cobrir todos os países — região `global`, `countries: ['*']`.

## [0.1.36] - 2026-12-05

**Refactor(Critical): Extinção total do modo dry-run. O sistema executa ações reais ou retorna erro explícito.**

### Removed

- **Modo de simulação extinto em todo o produto**: o cliente `DryRunLinkedInClient` (`services/linkedin/dryRun.mjs`) foi deletado e a fachada (`services/linkedin/index.mjs`) não devolve mais resultados plausíveis — sem conta conectada ela retorna `mode: 'disconnected'` (`client: null`).
- **Chave `dryRun` do `config.json`**: removida dos padrões (`storage/bootstrap.mjs`), da validação de `PUT /api/config` e das respostas de `/api/config`, `/api/linkedin/status`, `/api/health` e `/api/dashboard`. Configs antigos são migrados na leitura (`stripLegacyDryRun` em `storage/configSync.mjs`) — a chave desaparece do arquivo sem quebrar nada.
- **Status `dry_run` de candidatura e campos `simulated`** (posts, convites, DMs, busca): não existem mais. Sempre existiram apenas para marcar resultado de mentira.
- **Parâmetros/bandeiras**: `dryRun` nos corpos de `POST /api/applications`, `/api/jobs/portals/apply`, `/api/jobs/linkedin/apply` e na fila do worker; nenhum serviço decide mais "simular ou não".

### Changed

- **Ações sem conta conectada falham de forma explícita**: `requireLiveLinkedInClient` responde **HTTP 503 `channel_required`** com *"Conecte sua conta no LinkedIn para que a automação possa agir."* — usado por busca de pessoas, convites, DMs, publicações, busca de vagas e candidaturas. Nada é gravado em `connections.json`/`applications.json`/`posts.json` nessas tentativas.
- **Candidatura real com verificação** (`BasePortalScraper.autoApply`, `easyApply`): preenche, clica em enviar, confirma o resultado na página e só então marca `submitted`; sem confirmação o status é `failed`/`needs_intervention` com print de evidência. A quota diária passa a valer sempre.
- **Suítes manuais reescritas** para o contrato real: `fase1-auth.mjs`, `fase1-services.mjs` (503 sem canal + nada persistido), `fase7-portais`, `fase8-limite-diario`, `fase2-worker` e `fase1-ui-e2e` (verifica que a UI não oferece modo de simulação).

## [0.1.35] - 2026-12-05

**Fix(Critical): Remoção do bloqueio de dry-run e implementação de cliques reais no Playwright (Indeed/Gupy/LinkedIn).**

### Fixed

- **Fim do `dryRun: true` fixo na UI**: a candidatura com IA (`/vagas`) enviava o corpo com `dryRun: true` hardcoded — o toggle "Real Mode" em Configurações era ignorado e nada era enviado de verdade. Agora o corpo **não carrega `dryRun`**: o backend decide pelo `config.json` (lido dinamicamente, com `syncLiveConfig` no worker — sem reiniciar o app).
- **Clique real no envio**: com `dryRun === false` o `BasePortalScraper.autoApply` preenche, tira o print de histórico e **clicа obrigatoriamente no botão de envio** (`locateSubmit` multi-idioma), retornando `status: 'submitted'`; com `dryRun === true` mantém a regra de ouro (preenche, printa, **não** clica — `status: 'dry_run'`). Se o botão não existe ou o clique falha, o status é `failed` e a mensagem de erro vai para o relatório/log.

### Added

- **Avisos de modo na UI** (`/vagas` e `/candidaturas`): faixa cinza "🧪 Simulação (dry-run): o formulário é preenchido e printed, mas NADA é enviado" vs faixa vermelha "⚠️ MODO REAL: o formulário será preenchido e ENVIADO automaticamente". O botão muda o rótulo conforme o modo.
- **`fase9-modo-real.mjs`** (9 verificações): contrato ponta a ponta com formulário local — no dry-run o envio **não** acontece (marcador ausente); no modo real o Playwright **clica** e o envio é comprovado pelo marcador gravado + nota "Candidatura enviada." + status `submitted`.

## [0.1.32] — 2026-12-05

**Fix(Critical): Previne crash no startup (code 1) e expõe stack trace de erros na inicialização dos módulos.**

### Fixed

- **Fim do "servidor encerrou com code 1" sem diagnóstico**: o `uncaughtException` do servidor agora imprime a **stack completa** (`err.stack`) no terminal, e o launcher (`resolveServerEntry`) também. Antes, qualquer exceção no boot morria apenas com a mensagem "encerrou (code 1)".
- **Blindagem do motor de portais**: os módulos `PortalsRegistry.js`, `portalApply.mjs` e `LinkedInAdapter.js` são carregados via **import dinâmico tolerante** (`jobsRoutes` async + `createApiRouter`/`createApp` await). Se qualquer um falhar (arquivo ausente no runtime, dependência quebrada, JSON inválido), o servidor web **continua de pé**, a stack vai para `jobfinder.log`, e as rotas de portais respondem `501 portal_unavailable` em vez de derrubar o processo. O mesmo padrão foi aplicado ao `processApplicationQueue` no worker: falha ao carregar `portalApply` não mata o worker — o LinkedIn continua.
- **Validação da cópia do runtime**: `setupRuntime` registra em `runtime-install.log` quando algum arquivo essencial do motor de portais não foi copiado para `~/.jobfinder/runtime` (a causa de `MODULE_NOT_FOUND` no boot do runtime).

## [0.1.31] - 2026-12-05

**Fix(Arch/UX): Playwright movido para dependências obrigatórias com instalação silenciosa e limite diário editável na UI.**

### Changed

- **Playwright é dependência obrigatória** (`"dependencies"` do `package.json` raiz, espelhado no `package-lock.json`): o motor das candidaturas deixa de ser opcional — o runtime permanente passa a instalá-lo sempre, sem passo manual.
- **Chromium baixado nos bastadores, em silêncio**: nova etapa `ensureChromium` no `setupRuntime` e no comando `install` do launcher. O download roda com `stdio: 'ignore'` — o terminal do usuário continua vendo apenas "Preparando o JobFinder..." (regras 9/10 do `AGENTS.md`). Idempotente (marcador por versão do playwright no runtime, cache global do navegador) e **não fatal**: se falhar, o app sobe e as candidaturas seguem em dry-run até a próxima preparação. Diagnóstico em `<home>/runtime-install.log`; `JOBFINDER_NO_CHROMIUM=1` pula o passo (desenvolvimento/testes).
- **UI `/candidaturas` — card "Limite diário" editável**: campo numérico + botão "Salvar Limite" que faz `PUT /api/config` com `limits.applicationsPerDay`. O `config.json` é atualizado via `JsonStore`, o `syncLiveConfig` recarrega a config viva e o worker respeita o novo valor no ciclo seguinte — **sem reiniciar o app**. Toast de sucesso ("Limite diário atualizado para X").

### Removed

- **Comandos técnicos da interface**: o card "Sobre o Easy Apply" não mostra mais `npm i -g playwright && npx playwright install chromium`; o texto passa a ser o de produto ("O motor de automação está ativo e o navegador está configurado para realizar as candidaturas em segundo plano."). A dica de porta em Configurações e as mensagens de erro do servidor (Easy Apply e scrapers de portal) também perderam o jargão de instalação.
- **README**: a linha de requisitos que mandava instalar o Playwright manualmente foi substituída pela informação de que o navegador é preparado automaticamente no primeiro uso.

### Fixed

- **Vagas distintas não colapsam mais em um registro**: `saveJob` (jobs.json) identificava a vaga apenas pelo `jobId`. Uma fonte que não expõe identificador fazia a segunda vaga sobrescrever a primeira — a vaga anterior era perdida ao salvar. Sem `jobId`, a **URL** passa a identificar a vaga (fallback temporário apenas quando não há URL nenhuma).

## [0.1.28] - 2026-12-05

**Fix(UX): Correção do upload de PDF, filtro dinâmico de portais por país e ativação da busca no Indeed/Gupy (+ LLM sempre via API e busca multi-portal em uma única request).**

### Removed

- **Últimas menções ao Ollama no produto**: `README.md` (requisitos), `legal/privacy.html` e `legal/terms.html`. A IA é sempre via API — OpenAI, Anthropic ou DeepSeek, com a chave em `~/.jobfinder/config.json` (tela de Configurações). O histórico de changelogs antigos permanece como registro do que cada versão entregou.

### Changed

- **UI `/vagas` (Fluxo B)**: a busca dos portais selecionados agora vai em **uma única request** (`POST /api/jobs/portals/search` com `portals: [...]`)

### Fixed

- **Upload de currículo (PDF)**: `extractPdfText` chamava `doc.destroy()` incondicionalmente — conforme a build do `pdfjs-dist`, o proxy pode não expor `destroy()` (nem `cleanup()`), e o upload morria com *"Falha ao ler o PDF: doc.destroy is not a function"*. A limpeza agora é tolerante (só chama o método que existir) e o texto extraído é devolvido normalmente. Verificado ponta a ponta com PDF real (texto extraído, skills detectadas) e DOCX real (fixture do mammoth).
- **Lista de portais na UI**: passou a ser **filtrada pelo país selecionado** — mostra apenas os portais daquele país + os globais (LinkedIn, VisaSponsor.jobs, Jobgether, ExpatJobs.io, Wellfound, Monster, Glassdoor). Selecionar "Alemanha" traz Stepstone, XING, Infojobs, Make it in Germany, Get in IT, ChanceKarte, TalentKompass e os globais; portal do Canadá/Brasil não aparece mais. O título da lista acompanha o país ("Portais de Alemanha") e trocar de país re-seleciona apenas os funcionais do novo país.
- **Indeed e Gupy sem "em breve"**: aparecem como **funcionais** e clicáveis na lista; o rótulo "em breve" ficou apenas para os stubs.

### Added

- **Países completos no seletor** (13 opções: Brasil, EUA, Canadá, Alemanha, Espanha, Holanda, Austrália, Israel, Finlândia, Lituânia, Dinamarca, Suíça, Reino Unido) — a lista de portais muda dinamicamente com o país.
- **fase7-portals.mjs** ganhou a seção de UI (22 checks no total): contrato visual do filtro por país via navegador real (BR: Indeed/Gupy funcionais; DE: Stepstone/XING/Infojobs visíveis, Catho/Eluta ocultos).) em vez de uma por portal — o servidor busca em paralelo, ignora os stubs e informa quantos portais sem implementação foram pulados. Resultado: mesma lista deduplicada e ordenada por match, com metade das chamadas.

## [0.1.27] - 2026-12-05

**Feat(Jobs): Criação do Portal Connector Engine, integração inicial com Indeed/Gupy, Match via LLM configurado e UI de Vagas.**

### Added

- **Portal Connector Engine (Fluxo B)** em `src/server/services/jobs/portals/`:
  - **PortalsRegistry.js** — catálogo com **todos os portais do PORTAIS.md** (Indeed, Gupy, Catho, Nerdin, Stepstone, XING, Infojobs, EURES, SEEK, Jobbird, Drushim, Dice, Jobs.ch, Work in Finland, CV Bankas etc., com países cobertos). Apenas **Indeed e Gupy implementados** (prova de conceito); os demais são `stub` mapeados para implementação futura. Índice por id à prova de duplicatas e `buildSearchUrl` que resolve o domínio local do Indeed por país.
  - **BasePortalScraper.js** — classe base no padrão AmmarAR97/linkedin-job-automation: sessão reutilizada por cookies, ritmo humano (`randomSleep`/digitação caractere a caractere), formulários multi-step (input/select/textarea), **dry-run como regra de ouro** (preenche, tira print em `<home>/screenshots/` e NÃO clica em enviar) e evidência em `needs_intervention`.
  - **IndeedPortal.js / GupyPortal.js** — scrapers POC com seletores reais e modo determinístico (`JOBFINDER_PORTALS_MOCK=1`) usado pelos testes de contrato.
  - **portalApply.mjs** — orquestrador: busca pontuada, candidatura com **quota diária configurável (padrão 20/dia)** persistida em `applications.json` (sempre via JsonStore) e `JOBFINDER_NPM_REGISTRY`/respostas a perguntas abertas.
  - **portalMatch.mjs** — match 0-100 + lacunas usando **o LLM configurado pelo usuário na tela de Configurações** (OpenAI, DeepSeek, Anthropic ou qualquer endpoint OpenAI-compatible — nada de provider fixo no código), com **fallback local** (TF-IDF) quando não há credencial ou o LLM falha. A resposta a perguntas abertas do formulário ("Por que quer trabalhar aqui?") também é gerada pelo LLM configurado.
  - **LinkedInAdapter.js** — **Fluxo A separado**: fachada sobre o motor nativo do LinkedIn (busca + Easy Apply por cookies do canal, comportamento humano). Os dois fluxos nunca se misturam.
- **Rotas**: `GET /api/jobs/portals` (catálogo + quota), `POST /api/jobs/portals/search`, `POST /api/jobs/:id/apply-portal`, `POST /api/jobs/linkedin/apply`, `POST /api/jobs/linkedin/search`.
- **Worker**: fila de candidaturas — `processApplicationQueue` processa jobs com status `queued` (máximo por passe), respeita a quota diária e o dry-run global; falha vira nota na aplicação, nunca derruba o worker.
- **UI `/vagas`**: abas **LinkedIn** e **Portais externos** com checkboxes dos portais (só os implementados são clicáveis; os demais aparecem como "em breve"), seletor de país, botão **"Candidatar-se com IA"** quando o match passa de 70, e os resultados mostram portal de origem e quando o match veio da IA.
- **Testes**: `tests/test_portals.js` (12 verificações) e `scripts/manual-tests/fase7-portals.mjs` (18 verificações ponta a ponta: catálogo completo, busca multi-portal, candidatura dry-run com print, fila do worker com quota/limite por passe).

### Removed

- **Provider Ollama**: a IA agora é sempre via API — OpenAI, Anthropic ou DeepSeek, com a chave lida do `config.json` (tela de Configurações). Rotas, defaults do storage, UI e mensagens de erro não mencionam mais o Ollama. Configurações antigas com o provider extinto são **migradas automaticamente** para `openai`/`gpt-4o-mini` na releitura (sem quebra para quem já usava).

## [0.1.26] - 2026-12-03

**Fix(Critical): Correção da falha de instalação do runtime (cópia EBUSY/npm) e adição da flag `--debug` para diagnóstico.**

### Fixed

- **Causa raiz do EALLOWSCRIPTS (forense nos logs do npm)**: o home do MobaXterm do operador tinha um `.npmrc` com `allow-scripts=@anthropic-ai/claude-code` (config de outra ferramenta). O npm carrega esse arquivo, conclui que "allow-scripts foi pedido" e **recusa** qualquer install com escopo de projeto — mesmo o JobFinder não passando flag alguma. Correção: a instalação do runtime agora roda com `--userconfig` apontando para um npmrc **isolado e vazio** (em tmp), imune à config do operador. Override de registry disponível via `JOBFINDER_NPM_REGISTRY`.
- **Cópia do node_modules não achava as deps sob `npx`**: a busca olhava apenas dentro do pacote; no cenário `npx` as dependências ficam no diretório do instalador — **dois níveis acima** do pacote (`<hash>/node_modules/@danhachuel/jobfinder` → `<hash>/node_modules`). A segunda origem foi corrigida (e validada em cenário npx simulado). A cópia agora também tem retry (3 × 1 s) para EBUSY/EPERM/EACCES do Windows (antivírus segurando o arquivo) e usa `force: true`.
- **Falha final mostra o caminho do diagnóstico** (`<home>/runtime-install.log`) junto à mensagem de produto, sem instrução manual e sem jargão.

### Added

- **Flag `--debug`**: com ela, o diagnóstico técnico completo da preparação (tentativas, stdout/stderr do npm, erros da cópia, caminhos) vai também para o terminal. Sem a flag, o terminal continua limpo (regras 9/10 do `AGENTS.md`).
- **Fallback extremo**: se as três tentativas falharem, o launcher sobe o servidor do próprio pacote baixado pelo `npx` (as deps são resolvidas pelo Node subindo a árvore de diretórios) — melhor o app rodar temporariamente do pacote do que o usuário ficar sem o app.

## [0.1.25] — 2026-12-02

**Fix(Arch): Instalação 100% automática do runtime com fallbacks (sem intervenção do usuário).**

### Changed

- **Preparação do ambiente 100% invisível**: o `setupRuntime` não mostra mais nada de infraestrutura no terminal — saíram "Preparando o runtime permanente (~/.jobfinder/runtime)...", "Runtime defasado...", "precisa de reparo", "Código copiado para...", "Runtime pronto em..." e "Instalando dependências do runtime...". O terminal passa a exibir uma única linha amigável (`Preparando o JobFinder...`) e depois o banner com a URL. Todo o diagnóstico (incluindo stdout/stderr de cada tentativa de instalação) vai para `<home>/runtime-install.log`.
- **Cópia instantânea como PRIMEIRA tentativa**: como o `npx`/instalador global já baixa o `node_modules` do pacote, `installRuntimeDependencies()` primeiro copia esse diretório (`fs.cpSync`) para dentro do runtime — imediato, offline, à prova de antivírus e de permissão do npm. O `npm install` (e o `--ignore-scripts`) só corre se a cópia não estiver disponível.

### Fixed

- **Erro técnico virou mensagem de produto**: se as três tentativas falharem, o terminal mostra apenas "Não foi possível preparar o ambiente do JobFinder agora. Feche e abra novamente para uma nova tentativa." — **nada de instrução manual** (`Tente rodar manualmente: npm install --prefix ...` foi removida) e nada de caminho técnico na mensagem; o diagnóstico completo fica em `<home>/runtime-install.log`.

### Added

- **Regras no `AGENTS.md`**: regra 9 reordenada (cópia → `npm install` → `--ignore-scripts`) e nova regra 10, **REGRA DE PRODUTO (ZERO-TOUCH)** — o usuário final nunca vê logs de instalação, comandos manuais ou termos técnicos de infraestrutura no terminal; erro sempre em linguagem de produto.

## [0.1.24] — 2026-12-02

**Fix: Correção do erro EALLOWSCRIPTS no runtime (remoção da flag `--allow-scripts` e uso de `allowScripts` no package.json).**

### Fixed

- **EALLOWSCRIPTS na instalação do runtime**: o npm 11/12 passou a rejeitar a flag `--allow-scripts` em instalações com escopo de projeto (`npm install --prefix ~/.jobfinder/runtime`). A permissão de scripts de instalação agora é declarada **dentro do `package.json` do runtime**, no campo `allowScripts` — verificado com `npm view <pkg> scripts`: nenhuma das dependências de produção (`express`, `mammoth`, `pdfjs-dist`) tem `preinstall`/`install`/`postinstall`, portanto o campo é um objeto **vazio** (`{}`) — a autorização mínima e correta. Nenhuma ocorrência de `--allow-scripts`/`--allow-scripts=...` permanece nos argumentos do `npm install` do launcher.
- **Auto-reparo do runtime**: `setupRuntime()` agora também recompõe o runtime quando o `package.json` existente não declara `allowScripts` (instalações feitas por versões anteriores) ou quando o `node_modules` está incompleto (instalação anterior morreu no meio) — sem esperar o bump de versão. Se o `npm install` falhar, há uma segunda tentativa automática após limpar `node_modules` + `package-lock.json`, e a falha final traz mensagem acionável: `Falha ao preparar o ambiente do JobFinder. Tente rodar manualmente: npm install --prefix <runtime>`.

### Tests

- Prova de comportamento ponta a ponta: (1) home nova — runtime copiado, `npm install` limpo (status 0, sem EALLOWSCRIPTS), `express` disponível, servidor respondendo em HTTP; (2) runtime sabotado (`package.json` sem `allowScripts` + `node_modules` incompleto) — auto-reparo detectado, reinstalado com `allowScripts: {}`, servidor respondendo.

## [0.1.23] — 2026-12-02

### Added

- **Formato obrigatório de entrega (regra 8 do `AGENTS.md`)**: todo relatório de release deve terminar com a seção **"Comandos de instalação"** (`npx.cmd --yes --prefer-online @danhachuel/jobfinder@latest` no Windows/CMD/MobaXterm e `npx --yes --prefer-online @danhachuel/jobfinder@latest` no Linux/Mac, ambos com o subcomando `install`). Registro do incidente de processo: a 0.1.22 foi publicada sem os comandos no relatório e com poluição de escopo (logs de ferramentas de agentes de terceiros) — a regra agora é explícita e proíbe misturar esses logs no relatório do produto, que trata exclusivamente do JobFinder.

### Fixed

- **Flake das suítes `fase1-auth-dryrun` e `fase1-dryrun-services`**: a espera de boot era um `sleep` fixo de 1.5 s; em cold start (antivírus/disco) o servidor não estava de pé e a suíte caía inteira com `TypeError: fetch failed` — sem que o produto estivesse quebrado. Substituída por espera determinística (`waitHealth`: polling do `/health` até 100 × 300 ms), conforme a regra 7 do `contract-test-guard` ("flakiness é bug"). Revalidadas isoladas: 32/32 e 16/16.

## [0.1.22] — 2026-12-01

**Fix(Critical): CPU leak no worker (backoff + I/O assíncrono), execução isolada do runtime e correção da árvore de kill.**

Caso forense: um `worker.mjs` órfão rodou 9 h a 113% de CPU — nascido do cache temporário do npx, com loop fixo de 30 s, reescrita atômica do estado a cada 5 s e nenhum mecanismo que o matasse quando o pai morreu.

### Fixed

- **Fix(Critical): CPU leak no worker** — intervalo dinâmico com backoff exponencial: 30 s → 60 s → 2 min → 4 min → … → teto de 15 min, ativado após 3 ticks seguidos sem trabalho (`posts=0`, `sent=0`); qualquer item processado ou retomada pela UI/API volta ao intervalo base. Com a fila vazia o worker fica em ~0% de CPU em vez de polling quente.
- **Fix(Critical): I/O do worker 100% assíncrono nos loops** — zero `fs.writeFileSync`/`appendFileSync`/`patchStateSync` em caminhos de tick/heartbeat. O batimento de 5 s deixou de reescrever o `worker-state.json` inteiro (tmp + rename síncronos) e passou a anexar **uma linha** em `worker-heartbeat.jsonl` via `fs.promises.appendFile`; o estado JSON completo só é escrito no tick, sempre pelo `JsonStore` (atômico). `Logger` ganhou `writeAsync` (`infoAsync`/`warnAsync`/`errorAsync`) para o worker logar sem travar o event loop.
- **Fix(Critical): execução isolada do runtime** — `resolveWorkerEntry` (workerRuntime.mjs) resolve o worker **obrigatoriamente** para `~/.jobfinder/runtime/src/server/worker.mjs` quando o runtime existe; se o código estiver rodando de dentro do cache do npx (`_npx/`), o entry local é **recusado** com erro explícito em vez de usado como fallback. O `cwd` do spawn passou a ser a raiz do próprio código executado (nunca o cwd do terminal sob npx).
- **Fix(Critical): auto-encerramento do worker** — além do EOF no pipe do supervisor, o worker confere `process.ppid` e o `JOBFINDER_SUPERVISOR_PID` declarado por quem o spawnou a cada heartbeat/tick: só `ESRCH` (pid inexistente) encerra o processo; qualquer outra resposta do SO (`EPERM` & cia.) continua contando como “vivo” (sem suicídio indevido). Pai morto → `process.exit(0)` imediato.
- **Fix(Critical): árvore de kill** — `jobfinder kill` (e o Ctrl+C do launcher) varrem a linha de comando de todo `node.exe` com caminho contendo `jobfinder` (worker/index/cli) e matam a árvore inteira com `taskkill /F /T /PID` (Windows via `Get-CimInstance`; `/proc/*/cmdline` no Unix). Órfãos de execuções anteriores — inclusive o worker nascido no cache do npx, que não aparece no lock nem na porta — são eliminados; o processo do próprio `kill` é preservado. Bug encontrado na investigação: `detached: true` em `spawnSync` no Windows isola o filho em outra sessão e **zera o stdout capturado** — removido dos `spawnSync` do launcher (killTree, netstat, varredura).

### Changed

- **Liveness do worker em `worker-heartbeat.jsonl`** (append-only, criado pelo bootstrap): `GET /api/worker/status` e a detecção de “outro worker vivo” leem o último batimento; instalações antigas (só `worker-state.json`) seguem compatíveis via fallback de `heartbeatAt`.
- `worker-state.json` publica `intervalMs` (intervalo REAL do próximo tick, agora dinâmico) e `idle`; `workerStatusView` expõe `idle` (vivo, mas aguardando no intervalo longo por fila vazia).

### Added

- `src/server/workerBackoff.mjs` — política pura do intervalo (sem I/O), compartilhada pelo worker e pelos testes.
- `tests/test_worker_controls.js` — 11 verificações de comportamento: backoff (base nos 2 primeiros ticks ociosos, dobra a partir do 3º, teto de 15 min, reset com trabalho), `resolveWorkerEntry` (runtime > pacote; cache `_npx` recusado sem runtime e nunca usado com runtime), heartbeat append-only (última linha válida, linha rasgada, arquivo ausente) e liveness do worker migrado da versão anterior.

### Tests

- Suíte completa verde com as mudanças: 16 unit (node:test) + 32 fase1-auth + 16 fase1-services + 40 fase1-ui-e2e + 38 startup-keepalive (EPERM/EPIPE/rejection/restart do worker) + 40 fase2-worker (inclui “nenhum worker.mjs restou” após o kill) + 20 fase5-foreground-kill + 22 fase6-runtime.
- Smoke do worker em home temporário: fila vazia levou o intervalo de 4 s → 8 s → 16 s com `idle=true`; post agendado zerou o streak (4 s) e publicou; SIGTERM encerrou o processo.

## [0.1.21] — 2026-11-30

### Changed

- **Arquitetura de execução idêntica ao PandaNews (foreground + kill)**: o modo **daemon foi removido**. O launcher agora sobe o servidor em **foreground** e **prende o terminal** — âncora de 24 h (`setInterval` sem `unref`) que nenhum event loop vazio derruba. Os logs do servidor são encaminhados ao terminal com prefixo `[jobfinder]`.
- **Ctrl+C encerra tudo**: `SIGINT`/`SIGTERM`/`SIGBREAK` matam a árvore inteira (servidor + worker via `taskkill /F /T` no Windows), limpam o `jobfinder.pid` e saem com código 0 — sem erros de "pipe quebrado" (EPIPE silenciado).
- **Fechar a janela no "X" mantém o app rodando** (zumbi por design): o servidor tem console próprio e sobrevive ao fechamento do terminal, respondendo HTTP 200 até o `jobfinder kill`.

### Added

- **Comando `jobfinder kill`** (alias de `stop`): lê o lock (`pid` do servidor + `launcherPid`), mata a árvore e ainda confere o dono da porta como rede de segurança. Sem instância, responde `O JobFinder já está parado.` (corrigido: antes anunciava "encerrado" porque a checagem de "porta fora" interpretava a porta já parada como sucesso).
- Lock `jobfinder.pid` agora registra também o `launcherPid`; README com a tabela "Como encerrar" (Ctrl+C vs `kill`).

### Fixed

- `startup-keepalive.mjs`: cenários de worker direto isolados (home/preload próprios). Com o zumbi, o worker vivo de um cenário segurava o heartbeat do home compartilhado e o `anotherWorkerOwnsState` rejeitava o worker do cenário seguinte (exit 0). Volta a valer a regra de isolamento do `contract-test-guard`.
- `fase2-worker.mjs`: `waitUp` com 90 s de tolerância (a primeira execução prepara o runtime permanente com npm install) e o item de encerramento reescrito para o comportamento real (X → zumbi → `kill` limpa).

### Tests

- `fase5-daemon.mjs` → **`fase5-foreground-kill.mjs`** (20 checks): foreground prende o terminal, lock com servidor+launcher, kill encerra tudo e limpa, "já está parado" sem instância, **zumbi sobrevive à morte brutal do launcher** e o `kill` o limpa.
- `fase6-runtime-daemon.mjs` → **`fase6-runtime.mjs`** (22 checks): runtime permanente (cópia, `.version`, node_modules dentro, UI buildada), lock, worker pelo servidor, logs no terminal, kill encerra servidor+worker, reexecução substitui a instância.
- Suíte completa: 38 keepalive + 40 fase2 + 32 auth + 16 serviços + 40 E2E + 20 fase5 + 22 fase6 + 12 npx + 12 seed + 5 unit.

## [0.1.20] — 2026-11-28

### Fixed

- **Mojibake (encoding UTF-8) em toda a interface**: os arquivos fonte de 13 páginas/componentes da UI haviam sido regravados com o conteúdo UTF-8 interpretado como CP1252 ("Olá" gravado como "OlÃ¡", emojis quebrados). Reparação byte-a-byte (decoder CP1252 inverso, sem tocar nas edições `dark:`), build reverificada (0 mojibake nos bundles) e endurecimento do servidor.
- **Charset explícito no Express**: `express.static` agora fixa `Content-Type: text/html; charset=utf-8` (HTML), `text/javascript; charset=utf-8` (JS/MJS) e `text/css; charset=utf-8` (CSS) via `setHeaders`; o fallback SPA (`res.sendFile`) também envia o charset. O `index.html` do Vite já declara `<meta charset="UTF-8">` (UTF-8 sem BOM) — confirmado.

### Tests

- Regressão de encoding no `fase1-ui-e2e.mjs`: `GET /` retorna `Content-Type` com `charset=utf-8`, HTML contém `<meta charset="UTF-8">`, HTML do fallback sem mojibake, asset estático responde e o **texto renderizado** (innerText após o login) não contém mojibake — com detector correto (Ã + byte de continuação, sem falso-positivo no Ã maiúsculo legítimo de "AÇÃO"). Suíte completa: 40 E2E + 38 keepalive + 39 fase2-worker + 32 auth + 16 serviços + 22 daemon + 40 runtime + 12 seed + 12 npx + 5 unit.

## [0.1.19] — 2026-11-28

### Added

- **Modo light/dark com alternância no topo** (padrão visual do ProdMaker): hook + provider em `src/ui/src/hooks/useTheme.jsx` (chave `jobfinder_theme` no `localStorage`, fallback para a preferência do SO), atributo `data-theme` aplicado no `<html>` e variant Tailwind v4 (`@variant dark (&:where([data-theme="dark"], [data-theme="dark"] *))`).
- **Botão de alternância no cabeçalho** (canto superior direito, antes do avatar): ícone **lua** no modo claro e **sol** no escuro, `title`/`aria-label` descrevendo o próximo modo ("Alternar para modo claro/escuro").
- **Tema escuro aplicado em toda a UI**: fundo do app (gray-950 no shell e no body), header, cards, inputs, botões secundários, labels, tabelas, listas, previews, modais, toasts, badges de status, gráficos e o rodapé — com contraste verificado. A sidebar (já escura por identidade) permanece inalterada nos dois temas.

### Tests

- `fase1-ui-e2e.mjs` cobre o tema: presença do botão no header, alternância do `data-theme`, persistência no `localStorage`, sobrevivência ao **reload**, `title` dinâmico e contraste real do fundo (oklch/rgb computados) nos dois modos. Suíte: 35 E2E + 38 keepalive + 39 fase2-worker + 32 auth + 16 serviços + 22 daemon + 40 runtime + 12 seed + 12 npx + 5 unit.

## [0.1.18] — 2026-11-25

### Fixed

- **UI não servida no modo daemon (`{"error":{"code":"internal_error","message":"Not Found"}}` na raiz)**: o fallback SPA usava `res.sendFile(caminhoAbsoluto)` — no **Express 5** um caminho absoluto sem a opção `root` falha com 404 "Not Found", que chegava ao handler central e era devolvido como JSON. Os assets (servidos pelo `express.static`) funcionavam, o que mascara o diagnóstico. Agora o fallback usa a forma canônica `res.sendFile('index.html', { root: UI_DIST })` — `/`, `/login`, `/configuracoes` e qualquer rota do React Router voltaram a servir o `index.html` (HTTP 200, `text/html`).
- `src/ui/dist/` já estava no `files` do `package.json` e o `setupRuntime()` já copiava o dist para `~/.jobfinder/runtime/src/ui/dist` — a cópia não era a causa; o bug era exclusivamente do `sendFile` no Express 5.

## [0.1.17] — 2026-11-23

### Added

- **Runtime permanente (`setupRuntime`)**: o código do servidor é copiado para `~/.jobfinder/runtime` (`src/server` + `src/ui/dist` + `package.json` enxuto, com marcador `.version`). A cópia só é refeita quando falta o entrypoint ou quando a versão muda — atualizar de versão nunca reimplanta o resto. **O Express nunca mais sobe de dentro do cache do npx**: essa era a causa raiz do `EBUSY` no Windows (o npx renomeia/limpa o cache enquanto um processo vivo segura arquivos lá dentro).
- **Dependências instaladas dentro do runtime**: `npm install --prefix ~/.jobfinder/runtime --omit=dev` (express, mammoth, pdfjs-dist; playwright segue opcional). O runtime é autossuficiente — nenhum symlink/junction de volta para o cache do npx, que reintroduziria o EBUSY. `NODE_OPTIONS` é removido do ambiente do npm: um preload da aplicação (`--require`, `--inspect`) não pode mais quebrar o instalador. Falha na instalação aborta o start com mensagem clara em vez de spawnar um servidor que morreria em seguida.
- **Daemon por padrão**: `npx @danhachuel/jobfinder` (ou `jobfinder start`) sobe o servidor **destacado** (`detached: true`, `windowsHide: true`, `CREATE_NEW_PROCESS_GROUP`) com `stdio` em `~/.jobfinder/jobfinder.log` e volta ao prompt: `JobFinder iniciado em background (PID: XXXX). Acesse http://127.0.0.1:4040.` O terminal (MobaXterm, wrapper do npx, PowerShell) pode fechar sem levar o servidor junto.
- **Lock de instância `~/.jobfinder/jobfinder.pid`**: registra PID, porta e versão. `jobfinder stop` (ou `--stop`/`--daemon-stop`) encerra por PID — `taskkill /PID /T` no Windows, grupo de processos no Unix — e ainda usa o **dono da porta** (`netstat`) como rede de segurança para lock obsoleto. Antes de subir, o launcher mata a instância anterior (evita servidores zumbis e UI nova servida por backend velho).
- **`--foreground`**: modo de depuração que sobe o servidor do runtime preso ao terminal, com a saída encaminhada por pipe (nunca `inherit`) e Ctrl+C encerrando a árvore de processos.
- **O servidor passou a supervisionar o worker**: desde que o servidor é o daemon, o launcher não existe mais para isso. `src/server/index.mjs` spawna `worker.mjs`, reinicia em quedas (teto de 5) e o encerra no shutdown gracioso — worker morto nunca derruba o servidor.
- **`ecosystem.config.cjs` reescrito para 0.1.17**: o PM2 aponta para o servidor do runtime (resolvido em runtime) em vez do `cli.mjs` — um PM2 que apontasse para o launcher acharia que o app "encerrou" logo após subir, porque o launcher destaca e retorna.
- **`scripts/start-windows.ps1` reescrito**: delega ao CLI (que já faz runtime + daemon) e apenas orquestra — detecta porta em uso, dispara, confere o `/api/health`, informa PID/log/como parar. Sem `&` e sem `Start-Process -Wait`/redirecionamento: o PowerShell ficava pendurado esperando handles do processo nativo.

### Changed

- **`scripts/cli.mjs` deixou de ser o servidor**: agora é launcher puro (runtime + daemon + lock). `install`, `--version`, `--help` e `stop` continuam leves; `start` passou a ser alias do daemon.
- `stop` passa a resolver a porta pelo lock (`env > lock > 4040`), então encerra a instância certa mesmo sem `JOBFINDER_PORT` no ambiente.

### Fixed

- **`npm install` do runtime quebrado por preload da aplicação**: `NODE_OPTIONS` vazava para o npm (ex.: injeção de falha dos testes, `--inspect`) e instalava nada — o servidor então morria com `ERR_MODULE_NOT_FOUND: express`. O ambiente do npm é limpo e a falha agora aborta o start.

### Tests

- Nova suíte `scripts/manual-tests/fase6-runtime-daemon.mjs` — **40 verificações, 0 falhas**: runtime criado com `.version` correto, UI copiada, `node_modules` não copiado, **linha de comando do daemon aponta para `~/.jobfinder/runtime/src/server/index.mjs`** (prova de que não roda do cache do npx), log em disco com a versão correta, sobrevivência à morte do terminal, lock escrito, segunda execução não empilha instâncias, lock obsoleto não impede arranque, `stop` encerra e limpa, `--foreground` prende o servidor, e o **servidor spawnando o worker** (com `worker-state.json` e processo vivo).
- Suítes adaptadas à arquitetura nova: `startup-keepalive` (38/38 — home compartilhado para instalar o runtime uma vez; eventos do worker agora são lidos do JSONL), `fase2-worker` (39/39), `fase4-npx-start` (12/12), `fase5-daemon` (22/22). Regressão completa: **228 checks, 0 falhas**.

## [0.1.16] — 2026-11-22

### Added

- **Modo daemon (`node scripts/cli.mjs --daemon`)**: o servidor sobe **detached** do terminal interativo e sobrevive ao fechamento da sessão — a resposta definitiva ao terminal (MobaXterm, wrapper do `npx`, PowerShell) que mata o processo filho. `stdio: ['ignore', <log>, <log>]` (nunca `inherit`), `windowsHide`, `creationFlags: CREATE_NEW_PROCESS_GROUP`, estado do daemon em `jobfinder-daemon.json` via **JsonStore** (atômico, nunca `fs.writeFileSync`). O terminal volta ao prompt em ~300 ms.
- **Comando `stop`** (`--stop` / `--daemon-stop`): encerra o daemon com SIGTERM, espera o encerramento gracioso, força com SIGKILL se necessário e limpa o pid do registro. Roda limpo quando não há daemon.
- **`scripts/start-windows.ps1`** (+ wrapper `start-windows.cmd` para duplo clique): detecta porta em uso, sobe o daemon via `Start-Process` (desacoplado dos pipes do terminal — com `&` ou `Start-Process -Wait` o PowerShell fica pendurado esperando handles do processo nativo), confere o `/api/health` e informa PID, log e como parar. Flag `-Local` usa o working copy; `-Version` fixa a versão do npm.
- **`ecosystem.config.cjs` + scripts PM2** (`pm2:start`, `pm2:stop`, `daemon:logs`): JobFinder como serviço real, com reinício automático em caso de crash. `pm2` entra como **optionalDependency** — a regra do projeto é executar nativamente, sem infraestrutura obrigatória; sem pm2 tudo continua funcionando.
- **README**: nova seção "Rodando como Serviço (Windows/Linux)" comparando as quatro formas (foreground / `--daemon` / script Windows / PM2).

### Notas

- O daemon grava o log em `~/.jobfinder/jobfinder.log` (respeita `JOBFINDER_HOME`/`JOBFINDER_DATA_DIR`).
- `JOBFINDER_MODE=daemon` é propagado ao processo para identificar o modo no ambiente.
- Validado: `npm ci` continua instalando pm2 como dependência opcional sem falhar (245 pacotes).

### Tests

- Nova suíte `scripts/manual-tests/fase5-daemon.mjs` — **21 verificações, 0 falhas**: launcher volta ao prompt com código 0 em < 8 s, pid registrado, HTTP 200, log em disco com a versão correta (não `0.0.00`), daemon sobrevive à morte do terminal, rodar duas vezes não duplica, `stop` encerra e limpa o registro, `stop` sem daemon não quebra.
- PM2 validado ponta a ponta: `pm2 start ecosystem.config.cjs` → app `online` (pid + uptime), `/api/health` 200, `pm2 stop` → `stopped`.
- Script Windows validado ponta a ponta (`-Local`): start → HTTP 200 e `exit 0` sem travar; `-Stop` → porta não responde mais e `exit 0`.

## [0.1.15] — 2026-11-21

### Fixed

- **Versão `0.0.00` ao rodar via `npx`**: `readPkgVersion()` em `src/server/index.mjs` lia `package.json` com `path.resolve(process.cwd(), 'package.json')`. Sob `npx` o cwd é o diretório do usuário (home do MobaXterm, um path qualquer do PowerShell), a leitura falhava em silêncio e o servidor imprimia `JobFinder v0.0.00 (npm 0.0.0)`. Agora a versão vem de `JOBFINDER_VERSION` (definida pelo launcher, que lê o `package.json` a partir da própria localização do arquivo) ou, na ausência dela, de `createRequire(import.meta.url)` + `require('../../package.json')` — resolvido a partir **deste módulo**, nunca do cwd. O fallback ruidoso (`console.error`) substitui o silencioso.
- **Retenção do event loop com rastro forense**: `beforeExit` no launcher **e** no servidor registra os handles ativos antes de qualquer saída natural e re-arma um timer de keep-alive **referenciado** (sem `unref()`) quando o socket do servidor não está entre eles — a saída silenciosa agora é impossível sem deixar `[jobfinder] launcher: event loop esvaziando (beforeExit code=…) — handles: …` no terminal. `exit` registra o código final nos dois processos. Nenhum `server.unref()` e nenhum `process.exit(0)` no caminho de startup.

### Tests

- Nova suíte `scripts/manual-tests/fase4-npx-start.mjs` — **12 verificações, 0 falhas**, rodando o binário de um **diretório estranho** (reprodução do ambiente `npx`/MobaXterm): versão correta na linha do `listen`, processo vivo depois do banner, HTTP 200, caminho `node src/server/index.mjs` direto sem `JOBFINDER_VERSION` (valida o `createRequire`) e caminho completo com worker ativo.

## [0.1.14] — 2026-11-20

### Security

- **Saneamento de credenciais — nenhuma senha em nenhuma superfície**: removido o cartão âmbar de "Primeiro acesso" da tela de login, que exibia e-mail e senha padrão. O terminal já não os exibia (0.1.12) e agora nenhuma rota, resposta de API, log ou documento os expõe.
- **Rota `GET /api/auth/defaults` descontinuada**: era o canal que alimentava o cartão com o e-mail do usuário semeado. Removida do router — nenhum endpoint devolve mais credenciais.
- **Onboarding por variável de ambiente**: o first-run account aceita `JOBFINDER_INITIAL_EMAIL` e `JOBFINDER_INITIAL_PASSWORD` (mínimo de 6 caracteres). Sem elas, o seed embutido é usado e a senha deve ser trocada em **Configurações → Segurança** no primeiro acesso. O valor nunca é renderizado em lugar nenhum.
- **Smoke test do CI sem credenciais no repositório**: `.github/workflows/publish-npm.yml` define as variáveis de seed dentro do step, em vez de embutir e-mail/senha no arquivo versionado.
- **Documentação**: README e CHANGELOG sem credenciais; a seção "First login" passa a explicar o onboarding (env/`auth.json`) sem citar senha. Nota correspondente adicionada à tela de login.

### Notas

- A tela de login ficou apenas com o formulário (e-mail, senha, mostrar/ocultar, entrar) e a nota de onboarding em texto simples.
- Instalações existentes não são afetadas: um `auth.json` já criado é preservado e as env vars só valem na primeira criação.

## [0.1.13] — 2026-11-20

### Changed

- **Arquitetura: servidor Express embutido no processo do CLI (fim do `spawn`)**: `scripts/cli.mjs` agora importa `start()` de `src/server/index.mjs` diretamente e roda o `app.listen()` **no próprio processo**. Um socket de servidor escutando na porta mantém o event loop do Node aberto **matematicamente** — nenhum comportamento de terminal hostil (MobaXterm, wrapper do npx, redirecionamento, pipes fechados) pode mais esvaziá-lo. Esta é a correção definitiva para o encerramento prematuro que perseguia o Windows desde a 0.1.7.
- **Worker desacoplado e silencioso**: o worker continua sendo processo filho (tarefas pesadas não travam a UI), mas agora com `stdio: ['ignore','ignore','ignore']` — ele **grava seus logs em arquivo** (`worker.log` para o ciclo de vida e `worker-error.log` para falhas). Um terminal que engasga ao ler os pipes do worker não tem mais como perturbá-lo. A detecção de órfão por `stdin` EOF e o `JOBFINDER_TAKEOVER` permanecem.
- **Sinais**: o CLI encerra o worker no primeiro Ctrl+C e o shutdown gracioso do servidor (mesmo processo) assume a partir daí; o segundo sinal força a saída.

### Fixed

- **Resiliência inquebrável do launcher**: `keep-alive` de 24 h sem `unref()` no `start`, handlers de `unhandledRejection`/`uncaughtException`/EPIPE no topo e o registro `[jobfinder] launcher exiting with code N` — nenhuma morte futura fica sem explicação.

### Tests

- **Novo teste de estresse** (`startup-keepalive.mjs`, ambiente hostil): sobe o app pelo CLI, **destrói o `stdout`/`stderr` do launcher** (simulando a queda do MobaXterm) e **mata o worker à força** — o CLI continua vivo, o servidor responde HTTP 200 em todos os pontos e o worker é reiniciado. Suíte completa: 38 keepalive + 39 fase2-worker + 32 auth + 16 serviços + 22 E2E + 5 unit.

## [0.1.12] — 2026-11-18

### Security

- **Remoção definitiva da senha no terminal**: a linha `Login: <email> / <senha>` foi **deletada** do startup do servidor — o terminal não exibe mais e-mail nem senha (a recomendação de troca de senha continua apenas na UI, em Configurações → Segurança). Verificado em boot real: stdout/stderr sem senha, sem e-mail e sem `Login:`.

### Fixed

- **`EPERM` no `rename` atômico (Windows)**: `JsonStore.write` agora usa `renameAtomic` — em `EPERM`/`EACCES`/`EBUSY` (antivírus, editor ou outro processo segurando o destino) o rename é retentado com backoff (5 × 50 ms) e, se ainda falhar, o destino é removido antes da última tentativa (`unlink` + `rename`); falha definitiva limpa o `.tmp` e propaga o erro. Nenhum `.tmp` órfão em nenhum caminho.
- **Worker não morre por falha de escrita de estado**: `patchState`/`patchStateSync` envolvem a escrita em try/catch — `EPERM` (ou qualquer erro de I/O) VAI para `worker-error.log` + log + console e a escrita é tentada de novo no próximo tick/heartbeat; `process.exit` não é chamado.
- **Restart do worker determinístico (fim do falso "outro worker dono")**: (1) detecção de órfão por **pipe** — o supervisor mantém o stdin do worker aberto; quando ele morre (inclusive kill externo), o worker vê EOF e se encerra na hora, sem depender de `ppid` (que o Windows recicla); (2) o launcher passa `JOBFINDER_TAKEOVER=1` em seus spawns — no boot e no restart, uma heartbeat velha de pid reciclado nunca mais bloqueia o worker novo.
- **Loop do worker à prova de fuga síncrona**: callbacks dos timers (tick e heartbeat) em try/catch, com re-agendamento.

### Tests

- `tests/test_atomic_write_concurrency.js` (stub → real, node:test): 40 updates concorrentes sem perder registro, mutator que lança preserva o arquivo anterior, `.tmp` restante não quebra o store, **rename travado com EPERM retentado até dar certo** e **EPERM permanente falhando alto sem .tmp órfão**.
- `startup-keepalive.mjs`: novo cenário **worker direto com rename sabotado (EPERM permanente)** — sobrevive, registra em `worker-error.log`. Suíte: 32 keepalive + 39 fase2-worker + 32 auth + 16 serviços + 22 E2E.

## [0.1.11] — 2026-11-16

### Fixed

- **Crash do Worker (exit `4294967295` / `0xFFFFFFFF`) não encerra mais o processo principal** (Windows/MobaXterm): o launcher passou a **supervisionar** o worker — a saída dele só é registrada (`[jobfinder] worker encerrou (code/signal). O servidor web continua rodando.`) e, com o servidor no ar, um worker novo é iniciado automaticamente (até 5 tentativas, 3 s de intervalo; nunca durante o shutdown — sem órfãos). `process.exit` não é chamado nesse caminho.
- **Worker não morre mais por falha de I/O no console**: escritas em `stdout`/`stderr` passaram por um helper à prova de throw (`safeWrite`); `unhandledRejection` é registrado e o processo **continua rodando** (antes um EPIPE/escrita quebrada no MobaXterm podia derrubar o worker); `uncaughtException` registra e sai(1) — com o launcher reiniciando o worker.
- **`worker-error.log`**: falhas inesperadas do worker (rejection, exceção, erro de stdio) agora são gravadas em `<dataDir>/worker-error.log` — o único artefato que sobrevive a um pipe morto, permitindo diagnosticar o crash no terminal hostil.
- **Heartbeat fresca de pid morto não bloqueia mais um worker novo**: `anotherWorkerOwnsState()` confirma que o pid dono do estado está vivo (`process.kill(pid, 0)`). Sem isso, um worker morto por kill externo (que no Windows pula o handler de exit) deixava a heartbeat "fresca" e o restart seria recusado como duplicado.
- **Loop do worker à prova de fuga**: os callbacks dos timers (tick e heartbeat) estão envoltos em try/catch — uma falha síncrona é reportada e o loop é re-agendado, nunca abandonado.

### Changed

- Mensagem de encerramento do worker no launcher agora é em português e explícita sobre a continuidade do servidor.

### Tests

- `startup-keepalive.mjs` cobre o worker de ponta a ponta: crash do worker com o CLI vivo + **restart automático** (pid novo assumindo a fila), `worker-error.log` com rejection injetada, worker sobrevivendo a EPIPE com heartbeat no disco. Suíte: 29 keepalive + 39 fase2-worker + 32 auth + 16 serviços + 22 E2E.

## [0.1.10] — 2026-11-15

### Documentation

- **Regra permanente de infraestrutura**: nova seção "Regras de Infraestrutura" no `AGENTS.md` — **Multiplataforma e Sem Docker Obrigatório**. O JobFinder deve rodar nativamente no Windows e no Linux; é proibido adicionar dependências obrigatórias de Docker/containers para desenvolvimento, testes ou execução; nada pode quebrar a execução direta via Node.js em nenhum dos dois sistemas; compatibilidade cruzada via bibliotecas nativas do Node (`path`, `os`, `node:fs`, `node:child_process`).
- **Skill `windows-runtime-guard` → `runtime-guard`** (renomeada para refletir o escopo multiplataforma): além do Blindagem de runtime (EPIPE, sinais, spawn), passou a documentar explicitamente a regra de execução nativa em Windows e Linux sem imposição de Docker, com item dedicado no checklist. Referências atualizadas no `AGENTS.md` e na stub `tests/test_windows_keepalive.js`.

## [0.1.08] — 2026-11-15

### Fixed

- **Encerramento prematuro do CLI após a introdução do Background Worker** (regressão da 0.1.7): o launcher delegava 100% da sua sobrevivência aos handles dos processos filhos — com o event loop vazio, o Node saía com código 0 **em silêncio**, logo após o banner de startup, e o terminal voltava ao prompt. Causas combinadas: (1) nenhum keep-alive próprio no `cli.mjs`; (2) o servidor era spawnado com `stdio: 'inherit'` (proibido pela `windows-runtime-guard` — um terminal quebrado, ex. MobaXterm, o matava com EPIPE); (3) o guardião de órfãos do worker tratava **qualquer** erro ≠ EPERM do `process.kill(ppid, 0)` como "pai morreu", podendo se suicidar por falso-positivo no Windows. Agora: o `cli.mjs` tem um keep-alive referenciado (timer de 60 s, independente de qualquer filho); o servidor é spawnado via `spawnSupervised` com `stdio: ['ignore','pipe','pipe']` + `windowsHide` + `CREATE_NEW_PROCESS_GROUP`, com a saída encaminhada pelo launcher (o servidor não escreve mais direto no terminal); o guardião só considera o pai morto em **ESRCH** (pid inexistente); e o launcher passou a registrar `[jobfinder] launcher exiting with code N` para que nenhuma morte futura fique sem explicação.

### Added

- Regressão `startup-keepalive.mjs` cobre o worker: sobe o app pelo launcher, confirma pid/heartbeat em `worker-state.json`, **mata o worker e o CLI continua vivo servindo HTTP 200** (só loga `worker exited`), e valida o modo `JOBFINDER_NO_WORKER=1`. Suíte: 21 keepalive + 39 fase2-worker + 32 auth + 16 serviços + 22 E2E.

## [0.1.07] — 2026-11-14

### Added

- **Background Worker autônomo (`src/server/worker.mjs`)**: processo Node separado que mantém as automações rodando com o navegador fechado (ou nunca aberto). Spawnado pelo launcher (`scripts/cli.mjs`) com `windowsHide: true`, `creationFlags: 0x00000200` e `stdio: 'pipe'` (nunca `inherit`), e sob demanda pela API (`POST /api/worker/start`). Loop próprio (padrão 30 s, `JOBFINDER_WORKER_INTERVAL`) com heartbeat a cada 5 s em `worker-state.json`.
- **Endpoint `GET /api/worker/status`**: `isRunning`, `status`, `desired`, `pid`, `activeTask` (ex.: "publicando 2 post(s) agendado(s) · processando 3 cascata(s) de DM"), `nextTickAt`, `lastTickAt`, `intervalMs`, `lastError`, `stats` (passes, posts publicados, DMs enviadas, cascatas pausadas, ignorados, falhas) e as 10 últimas ações (`logs`).
- **Controles na UI**: `POST /api/worker/start`, `POST /api/worker/stop` (pausa — o processo continua vivo e ocioso) e `POST /api/worker/tick` (força um passe; usado por testes e quem quer agir agora). Botões **Iniciar/Pausar** e **Executar agora** no card "Automação em segundo plano" do Painel e na seção **Execução** das Configurações.
- **Worker Status Badge** no cabeçalho: ponto verde pulsante "Worker ativo", âmbar "Worker pausado" ou cinza "Worker parado".
- **`worker-state.json` / `worker-control.json`** no data dir (`DATA_FILES`), escritos sempre via `JsonStore`: o worker publica estado, a API publica apenas o `desired` — nenhuma escrita concorrente entre os dois processos no mesmo arquivo.

### Changed

- **Fila compartilhada entre processos**: `runWorkerPass` invalida o cache de `posts.json`/`dm-cascades.json`/`connections.json` e `publishPost` invalida `posts.json` antes de cada mutação. Sem isso o worker (cache próprio) nunca via itens criados pela UI e um post podia ser sobrescrito. É o caso documentado de "escritor externo" do `atomic-write-guard`.
- **`syncLiveConfig` passa a invalidar o cache** antes de ler: o worker agora reage ao toggle de dry-run da UI sem precisar reiniciar (antes o toggle só valeria no processo da API).
- **`JsonStore.write` usa arquivo temporário por PID** (`<arquivo>.tmp.<pid>`): com API e worker no mesmo diretório de dados, um `.tmp` fixo causava `EPERM` no `rename` no Windows.
- **Cron interno removido da API** (`index.mjs` não chama mais `startWorkers`): `services/workers.mjs` virou `runWorkerPass` — um passe de trabalho puro, compartilhado pelo worker e pela rota de tick manual. Nenhum `setInterval` fica no processo da API.
- **`GET /api/worker/status` como fonte da verdade da UI** (react-state-guard): `useWorkerStatus` faz polling de 5 s com `setTimeout` recursivo + `AbortController` e cleanup; `api.js` aceita `signal`.
- **Worker não fica órfão**: além de o launcher encerrar o filho no SIGINT/SIGTERM/SIGBREAK (com `SIGKILL` após 2 s), o worker detecta a morte do pai (`process.ppid`) e se encerra — inclusive quando o launcher é morto à força.

### Fixed

- **`createLinkedInClient is not defined` em `checkReplies`**: a migração da Fase 1 para `requireLiveLinkedInClient` deixou `checkReplies` sem o cliente de leitura; a checagem de respostas (pausar cascata quando o contato responde) quebrava silenciosamente dentro do worker.
- **Worker morria instantaneamente (exit code 0)**: os timers do loop estavam `unref()` — num processo cujo único trabalho é o loop, isso esvazia o event loop. O `unref()` só é correto no cron interno do servidor (onde o socket mantém o loop vivo).

### Tests

- Nova suíte `scripts/manual-tests/fase2-worker.mjs` — **39 verificações, 0 falhas** (3 execuções consecutivas): spawn pelo launcher, post agendado publicado automaticamente em dry-run, limite de 5 DMs/dia, bloqueio de ação real sem canal, JSON corrompido não derruba o worker (com backup do store), estresse de 10 posts no mesmo minuto sem corromper o JSON, pausar/retomar pela API e ausência de processos órfãos no Windows.
- Suíte de regressão íntegra: `fase1-auth-dryrun` 32/32 · `fase1-dryrun-services` 16/16 · `fase1-ui-e2e` 22/22 · `startup-keepalive` 12/12.

## [0.1.06] — 2026-11-13

### Added

- **Skills de prevenção de regressões (`.agents/skills/`)**: sete documentos obrigatórios, adaptados das lições do Thunderbolt para a arquitetura React + Node + JSON do JobFinder — `systemic-view-guard` (dependências entre UI/API/serviços/storage/launcher), `parallel-session-guard` (uma sessão por repositório, `git status` pré-commit, `rebase` antes do push), `surgical-scope-guard` (menor diff possível, arquivos sensíveis só com autorização explícita), `atomic-write-guard` (toda escrita em JSON via `JsonStore`, nunca `fs.writeFileSync` em estado), `windows-runtime-guard` (handlers de `unhandledRejection`/EPIPE/sinais, `spawn` com `windowsHide` + `creationFlags` + `stdio: pipe`), `contract-test-guard` (testar comportamento HTTP/clique/persistência, não strings) e `react-state-guard` (backend como fonte da verdade, sem `setInterval` sem limpeza, `AbortController` no polling).
- **`AGENTS.md` na raiz**: instrução de leitura obrigatória das skills, regras de projeto (versionamento visual, release via GitHub Actions, push com `rebase`, suíte de testes antes do commit, proibição de sessões paralelas), mapa rápido do repositório e convenções de código.
- **`tests/`**: pasta criada com stubs (`test_systemic_dependencies.js`, `test_atomic_write_concurrency.js`, `test_windows_keepalive.js`, `test_api_contracts.js`, `test_ui_state.spec.js`) documentando o que cada suíte deve cobrir nas próximas fases — rodáveis com `node --test tests/*.js`.
- **README**: nova seção em "Development" descrevendo as skills, o `AGENTS.md` e a suíte de testes.

### Notas

- Nenhum código funcional foi alterado: apenas documentação, `AGENTS.md` e stubs de teste. A suíte existente (`scripts/manual-tests/`) continua passando (82 checks) e os stubs rodam limpos com `node --test tests/*.js` (5 skipped).

## [0.1.05] — 2026-11-13

### Changed

- **Nenhuma abertura automática de navegador**: o launcher (`scripts/cli.mjs`) não abre mais o navegador do sistema ao iniciar. O terminal apenas imprime a URL (`http://127.0.0.1:4040`) e a mensagem `Press Ctrl+C to stop.`, aguardando a ação do usuário — abrir uma janela sem ser pedido não é aceitável para um produto hospedado (SaaS). A função `openBrowser` foi removida, as flags `--open`/`--no-open` viraram no-ops (ainda aceitas por compatibilidade) e a chave `openBrowserOnStart` saiu do config padrão.
- **Marca reposicionada para SaaS**: removidas todas as menções a "100% local" / "local-first" / "seus dados nunca saem desta máquina" da UI (badge do login, rodapé da sidebar — que fica apenas com o perfil e o botão **Sair** —, rodapé do conteúdo, cartões de Vagas, Candidaturas e Header) e do CLI (subtítulo do banner agora é "LinkedIn Automation • Intelligent Workflows"). A descrição do pacote npm e o README seguem o mesmo reposicionamento.

### Removed

- Bloco "100% local" (link para o GitHub) do rodapé da sidebar e badge "100% local" da tela de login; frases de posicionamento exclusivamente local em toda a interface.

## [0.1.04] — 2026-11-12

### Added

- **Sistema de login local (autenticação single-user)**: conta única criada no primeiro boot em `~/.jobfinder/auth.json` com a senha em **hash scrypt** (salt + verificação em tempo constante — nunca em texto puro). Sessão via token assinado (HMAC-SHA256) em **cookie HTTP-only** (`jobfinder_session`, 7 dias, `SameSite=Lax`), também aceito como `Authorization: Bearer` para testes de API. Novo arquivo `src/server/storage/authStore.mjs` + rotas `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/session`, `PUT /api/auth/password`, `GET /api/auth/defaults`. *(Nota de 2026-11-20: as credenciais de seed foram removidas desta entrada e a rota `/auth/defaults` foi descontinuada na 0.1.14 — ver “Saneamento de credenciais”.)*
- **Proteção de rotas**: todo o app (exceto `/login`) exige sessão ativa — sem sessão, a UI redireciona para `/login` e a API responde `401 unauthorized`. Ficam públicos apenas `/api/auth/*`, `/api/health` (smoke test do CI) e `/api/channels/oauth/callback` (redirect do LinkedIn). Um `401` em qualquer request derruba a sessão e volta para o login.
- **Tela de login** (`src/ui/src/pages/Login.jsx`) no padrão visual da tela de login do ProdMaker, adaptada para a identidade JobFinder (`#1e1b4b`, acento indigo): painel de marca escuro com orbs/partículas animadas e os 4 passos do fluxo (Publique com LLM → Conecte-se → DMs em cascata → Candidate-se), painel de formulário com ícones, mostrar/ocultar senha, caixa de erro e dica de primeiro acesso com as credenciais padrão (a dica desaparece quando a senha deixa de ser a padrão).
- **Logout e conta na sidebar**: rodapé da sidebar mostra o usuário logado (avatar + e-mail) e o botão **Sair**, ao lado do selo "100% local".
- **Seção "Execução" nas Configurações**: switch para **desativar o dry-run**, com o aviso *"Ao desativar o modo Dry-run, o JobFinder executará ações reais no LinkedIn (postagens, convites, DMs e candidaturas). Use com responsabilidade."*, modal de confirmação antes de ativar o modo real e persistência imediata da flag em `config.json`.
- **Seção "Segurança" nas Configurações**: alteração de senha do usuário logado (senha atual, nova senha, confirmação) com validações (mínimo de 6 caracteres, confirmação, senha atual correta) e atualização do hash em `auth.json`.
- **Rota `/configuracoes`** (alias de `/config`, que continua funcionando) com o item da sidebar apontando para o novo endereço.
- **Badge "Real Mode"** (vermelho) no topo quando o dry-run está desativado, ao lado do badge âmbar `dry-run` quando está ativo; o avatar do header mostra as iniciais da conta logada.

### Changed

- **Flag `dryRun` aplicada de verdade no backend**: novo `src/server/storage/configSync.mjs` mantém o objeto de configuração vivo sincronizado após `PUT /api/config` (antes um toggle só valia após reiniciar o servidor). `createLinkedInClient` passou a respeitar a flag lendo o config atual e o novo `requireLiveLinkedInClient` bloqueia ações reais **sem canal conectado** com `503 channel_required` em vez de simular silenciosamente — usado pelo publisher (postagens), pelos convites e pelas cascatas de DM (o tick é marcado como `skipped` com o motivo, sem travar o worker).
- **`auth.json` faz parte do skeleton** (`DATA_FILES`): `jobfinder install` e o smoke test do CI criam/validam o arquivo; o `AuthStore` também migra arquivos antigos (preenche `sessionSecret`/usuário).
- Startup do servidor registra no log e no console o usuário de login e avisa quando a **senha padrão** ainda está em uso.
- Versão `0.1.02` → `0.1.04` (npm `0.1.4`): a `0.1.03` já tinha sido consumida pelo release do badge de versão dinâmica na sidebar.

### Fixed

- **Encerramento prematuro do processo Node.js na inicialização**: o app imprimia o banner de startup (`listening on http://127.0.0.1:4040` + `DRY-RUN mode`) e o processo morria em seguida, devolvendo o terminal ao prompt. Desde o Node 15, qualquer `unhandledRejection` derruba o processo silenciosamente (exit 1) — uma promise solta em qualquer serviço (storage, workers, LLM, LinkedIn) era suficiente para matar o app logo após o banner. Além disso, um `EPIPE` no stdout herdado (terminal/pipe que desaparece — caso do Windows/MobaXterm) também encerrava o processo sem mensagem visível. Agora `src/server/index.mjs` e `scripts/cli.mjs` instalam handlers de processo no topo: `unhandledRejection` é registrado no log (e no console) sem derrubar o servidor; `uncaughtException` encerra de forma visível; erros de `stdout`/`stderr` (EPIPE) são ignorados; o `http.Server` fica pinado em escopo de módulo e em `globalThis.__jobfinder`; o shutdown (SIGINT/SIGTERM/SIGBREAK) é idempotente, para os workers e força a saída após 3 s; o launcher só encerra quando o servidor filho termina e passa a imprimir `[jobfinder] server exited (code/signal)` — a causa do encerramento nunca mais fica invisível. Teste de regressão: `node scripts/manual-tests/startup-keepalive.mjs` (boot via launcher, boot direto, `unhandledRejection` injetado, stdout fechado e shutdown gracioso).

## [0.1.03] — 2026-11-12

### Fixed

- **Versão dinâmica ao lado do logo na sidebar**: a versão agora é injetada no build via `define.__APP_VERSION__` no `vite.config.js`, lida do `package.json` da raiz (fonte única da verdade), e exibida como badge `vX.Y.ZZ` ao lado de "JobFinder" (borda `indigo-400/30`, fundo `indigo-500/10` translúcido, texto `text-[10px]` — padrão visual LeadMaster). Tooltip mostra também a forma canônica do npm (`0.1.03` → `0.1.3`). O rodapé da sidebar deixou de exibir a versão duplicada e mantém apenas "100% local". O workflow faz o build da UI após o bump de versão, então cada release reflete o número correto sem edição manual.

## [0.1.02] — 2026-11-12

### Fixed

- **Sidebar fixa com scroll independente na área de conteúdo**: refatoração do shell para o padrão de dashboard clássico — raiz `flex h-screen overflow-hidden`, sidebar `h-full` (navegação com `overflow-y-auto` interno e rodapé fixo via `mt-auto`), `<main>` `flex-1 flex-col h-full overflow-hidden` e o wrapper de conteúdo com `flex-1 overflow-y-auto overflow-x-hidden`. A sidebar não rola mais com a página, o rodapé da sidebar (versão + "100% local") fica sempre visível e não há scroll horizontal nem layout shift na troca de rotas. Colapso responsivo da sidebar em telas < 768 px fica como item futuro (app é desktop-first).

## [0.1.01] — 2026-11-12

### Fixed

- **Porta padrão `3030` → `4040`**: `config.json` (default + `officialRedirectUri`), fallback do servidor e do launcher, proxy do Vite em dev, textos de ajuda e documentação.
- **`jsonStore` tolerante a BOM**: arquivos JSON editados por ferramentas externas (ex.: `Set-Content` do PowerShell grava BOM) não são mais tratados como corrompidos — o store remove o BOM antes do parse.
- **Compatibilidade publicada no npm**: `@danhachuel/jobfinder@0.1.0` (visual `0.1.00`) publicada via workflow (`latest` + `next`), instalável via `npx`.

## [0.1.00] — 2026-11-12

First functional release of JobFinder (deliverables of PRD §12):

- App installable via `npx @danhachuel/jobfinder` with a local React+Vite+Tailwind UI at `localhost:4040`
- Módulo 1 (Postagens): manual + agendada + geração por LLM (OpenAI, Anthropic, DeepSeek, Ollama local)
- Módulo 2 (Conexões & DMs): convites com variáveis, limite semanal de 100, cascatas com até 5 mensagens/dia
- Módulo 3 (Vagas): match semântico currículo↔vaga, busca com score, Easy Apply em dry-run (Playwright opcional para live)
- Armazenamento 100% local em JSON (`~/.jobfinder/`) — nenhum banco externo, nenhum servidor do JobFinder
- Workflow `publish-npm.yml` ativo (smoke tests + dist-tag `next` → `latest`)
- Pasta `legal/` completa em inglês
- `README.md` com instalação/uso e `CHANGELOG.md` histórico

### Fixed

- `.gitignore`: o padrão amplo `storage/` escondia `src/server/storage/` do commit (quebrava o `npm ci` do CI e o pacote npx). Agora ancorado na raiz: `/storage/` e `/.jobfinder/`.
- `package-lock.json` (raiz e `src/ui`) sincronizados com o bump `0.1.00` ( exigência do `npm ci` no CI).

## [0.0.01] — 2026-11-12

### Added

- **npx launcher** `jobfinder` (`scripts/cli.mjs`): `install` creates the `~/.jobfinder/` skeleton (idempotent, never overwrites data); the default command starts the local server on `localhost:4040`. Flags: `--port`, `--host`, `--data-dir`, `--open/--no-open`, `--dry-run`, `--version`, `--help`.
- **Root `package.json`**: `@danhachuel/jobfinder`, ESM, `bin.jobfinder`, scripts `dev`/`dev:server`/`dev:ui`/`build`/`start`/`install`, engines `node >= 20.19`. Dependencies: `express`, `mammoth`, `pdfjs-dist`; optional: `playwright` (loaded on demand for Easy Apply); dev: `concurrently`.
- **Local JSON store bootstrap** (`src/server/storage/bootstrap.mjs`): `config.json` (LLM provider, LinkedIn auth mode, rate limits, dry-run), `channels/topics/posts/connections/dm-cascades/jobs/applications/resume.json`, `logs/`, plus 3 seed topics. Data directory: `~/.jobfinder/`, overridable via `JOBFINDER_HOME` or `--data-dir`.
- **Backend core**:
  - `src/server/storage/jsonStore.mjs` — atomic JSON reads/writes (tmp + rename) with a per-file serialization queue, plus collection helpers (query with filter/sort/pagination, create/patch/remove).
  - `src/server/storage/logger.mjs` — daily JSONL logs in `logs/YYYY-MM-DD.jsonl` with automatic secret redaction and a `tail`/`dates` reader for the UI.
  - `src/server/middleware/rateLimiter.mjs` — central `RateLimiter` (human-like random delays 1–4 s, per-action-key throttle) + `countToday` / `countThisWeek` quota helpers.
  - `src/server/middleware/errors.mjs` — `HttpError` + `asyncRoute`; the central error handler maps errors to a stable `{ error: { code, message } }` shape.
  - `src/server/app.mjs` — Express 5 app factory: JSON body parsing, `/api` router, static serving of the built UI with SPA fallback, 503 hint when the UI build is missing.
  - `src/server/index.mjs` — entrypoint with `EADDRINUSE` guidance and graceful shutdown; env overrides `JOBFINDER_PORT` / `JOBFINDER_HOST` / `JOBFINDER_DATA_DIR` / `JOBFINDER_DRY_RUN`.
  - Routes: `GET /api/health`, `GET /api/logs`, `GET /api/config`, `PUT /api/config` (validated partial merge; secrets are redacted in responses).
- **LinkedIn layer** (`src/server/services/linkedin/`):
  - `cookies.mjs` — Netscape/JSON `cookies.txt` parsing, cookie-header builder, session sanity check (`li_at` + `JSESSIONID`).
  - `officialApi.mjs` — OAuth 2.0 (authorization URL, code exchange, refresh) + REST `/rest/posts` (fallback `ugcPosts`) + OpenID profile; outreach clearly flagged as unsupported on the official API.
  - `voyagerClient.mjs` — cookie fallback client (ported from cv-cat/LinkedinApis, davidobbs anti-detection, Isaac-Foster invitations): people search, invitations, messaging (conversations/events), job search, cookie posting, JSESSIONID rotation on 403.
  - `dryRun.mjs` — simulation client (people, conversations, jobs, posts, DMs) so the whole app is explorable with zero credentials; every result is flagged `simulated: true`.
  - `index.mjs` — unified facade selecting `dry-run` (default) / `official` / `cookie` per the active channel; channel factory + secret redaction.
  - Routes: `GET /api/channels`, `GET /api/linkedin/status`, `POST /api/linkedin/test`, `POST /api/channels/official`, `POST /api/channels/oauth/start`, `GET /api/channels/oauth/callback`, `POST /api/channels/cookies` (raw body), `POST|DELETE /api/channels/:id`.
- **Módulo Conexões & DMs** (`src/server/services/outreach/`):
  - `templates.mjs` — `{{nome}}`/`{{empresa}}`/`{{cargo}}` interpolation with headline parsing; 300-char invitation limit.
  - `invitations.mjs` — keyword search + batch sends through the central rate limiter; weekly quota (default 100) enforced per invite; history in `connections.json`.
  - `cascades.mjs` — DM cascade engine: sequences up to 5 messages/day (hard limit), min interval (default 30 min), per-step `delayDays`, automatic pause on reply detection, manual approval gate; stats ("X de 5 hoje").
  - Routes: `POST /api/connections/search`, `POST /api/connections/invitations`, `GET /api/connections`, `GET /api/connections/limits`, `GET|POST /api/cascades`, `POST /api/cascades/:id/status|approve`, `GET /api/cascades/stats`, `POST /api/cascades/tick|check-replies`.
- **Módulo Vagas** (`src/server/services/jobs/`):
  - `resumeParser.mjs` — local extraction for PDF (pdfjs-dist), DOCX (mammoth) and TXT; skills, titles, years, education and languages; stored in `resume.json`.
  - `matcher.mjs` — TF-IDF + cosine semantic match (offline), calibrated 0–100 score, skill gaps and recommendation (ported from Parthshewale18/AI-Resume-Job-Matcher).
  - `jobSearch.mjs` — job search through the LinkedIn facade with automatic scoring; save/discard/status in `jobs.json`.
  - `easyApply.mjs` — Easy Apply automation: dry-run is the default; live mode uses Playwright (optional dependency) with the channel session cookies, human pacing and `needs_intervention` reports; daily quota (default 20).
  - Routes: `POST|GET /api/resume`, `POST /api/jobs/search`, `GET|POST /api/jobs`, `POST /api/jobs/:id/status|match`, `GET /api/jobs/stats`, `GET|POST /api/applications`, `POST /api/applications/:id/retry`, `GET /api/applications/limits`.
- **Dashboard**: `GET /api/dashboard` aggregates connection state, module counters, 7-day publishing series, invitations series, DM daily state and recent logs for the Painel page.
- **Workers**: `src/server/services/workers.mjs` — single internal cron (every minute) running the post scheduler + cascade engine and inbox monitoring every 10 minutes.
- **UI React + Vite + Tailwind v4** (`src/ui/`, visual base = LeadMaster):
  - `index.css` — Tailwind v4 CSS-first theme: sidebar `#1e1b4b`, accent `#818cf8`, Inter (bundled via @fontsource-variable/inter), component classes (card, btn, input, sidebar-link).
  - `components/Sidebar.jsx` — sidebar escura com grupos colapsáveis (Conexões, Vagas) e o botão fixo "Criar API Oficial do LinkedIn" com badge "⚠ Recomendado" quando não configurado.
  - `components/Layout.jsx` + `Header.jsx` — shell com título da página, badge de dry-run/conectado, "Ver tutorial" e avatar.
  - `components/` — `MetricCard`, `ProgressBar`, `QuotaBar` (Goal Gradient), `StatusBadge`, `Spinner`, `EmptyState`, `Modal`, `Toast` e charts Chart.js (`BarsChart` horizontais + `DoughnutChart`).
  - Páginas (9 rotas): `Dashboard` (cards, quotas, 2 gráficos, checklist de onboarding, atividade), `Postagens` (compositor manual + preview lado a lado + histórico com filtros/paginação), `Agendar` (geração LLM com preview obrigatório, fila com barra de progresso), `Conexoes` (busca por palavra-chave, seleção em lote, `{{variáveis}}`, barra "X de 100"), `DmCascades` (até 5 mensagens/dia, delays em dias, aprovação manual, pausa por resposta, "X de 5 hoje"), `Vagas` (upload de currículo PDF/DOCX/TXT, match score + lacunas, salvar/descartar, candidatar dry-run), `Candidaturas` (histórico, relatório, retry, cota diária), `Integracoes` (OAuth oficial, upload de cookies.txt com passo a passo, canais ativar/remover, avisos de risco, suporte), `Config` (LLM, limites de rate, servidor, temas CRUD).
  - `vite.config.js` — dev em :5173 com proxy `/api` → :4040; build em `src/ui/dist` (servido pelo backend em produção).
- **CI/CD**: `.github/workflows/publish-npm.yml` (adaptado do modelo Thunderbolt): triggers `workflow_dispatch` (inputs `version`, `dist_tag=next`) + push de tags `v*`; validação da versão visual `MAJOR.MINOR.PATCH` com PATCH de 2 dígitos, `npm ci`, build da UI, `node --check` do launcher, checagem de metadados do pacote (nome `@danhachuel/jobfinder`, `bin.jobfinder`), `npm pack --dry-run`, smoke test do `install` (skeleton JSON completo) e boot da API em dry-run, publish com `--tag next`, verificação do tarball publicada e promoção a `latest` no push de tag.
- **`legal/` (em inglês)**: `index.html` (índice + fatos-chave), `privacy.html` (política de privacidade) e `terms.html` (termos de uso), adaptados do Thunderbolt para o domínio JobFinder, com as menções obrigatórias: uso por conta e risco do usuário, possível violação dos Termos de Serviço do LinkedIn, armazenamento 100% local (sem coleta de dados), nenhum dado transmitido a servidores do JobFinder, cookies de sessão armazenados localmente e nunca compartilhados, usuário responsável por respeitar os limites de rate do LinkedIn.
- **README.md completo**: o que é/onde o faz, requisitos (Node ≥ 20.19, Playwright e Ollama opcionais), comandos de instalação (CMD/MobaXterm + normal), fluxo de uso, flags do launcher, layout de `~/.jobfinder/`, desenvolvimento, política de publicação (versionamento visual + GitHub Actions) e links legais. Remoção dos `.gitkeep` obsoletos e `*.tgz` adicionado ao `.gitignore`.
- **Directory skeleton** for the backend (`src/server/routes`, `src/server/storage`, `src/server/services/{linkedin,llm,posting,outreach,jobs}`) and the UI (`src/ui/{public,src/{components,pages,lib}}`).
- **`.gitignore`** protecting `node_modules/`, `dist/`, `storage/`, `.jobfinder/`, `.env`, `cookies.txt` and logs.
