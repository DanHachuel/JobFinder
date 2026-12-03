# AGENTS.md — JobFinder

> **⚠️ ATENÇÃO AGENTE:** Antes de iniciar qualquer tarefa, leia todos os arquivos em
> `.agents/skills/*/SKILL.md`. Eles contêm regras críticas para evitar regressões.
> Siga-as à risca. **Na dúvida, não altere.**

## Skills obrigatórias

| Skill | Quando ler | Regra central |
|---|---|---|
| `systemic-view-guard` | toda tarefa | antes de alterar um arquivo, verifique quem depende dele |
| `parallel-session-guard` | início de tarefa, pré-commit, pré-push | uma sessão por repositório; `git status` antes de commitar; `rebase` antes do push |
| `surgical-scope-guard` | toda edição | menor diff possível; arquivos sensíveis só com autorização explícita |
| `atomic-write-guard` | qualquer escrita em `storage/` | só via `JsonStore`; nunca `fs.writeFileSync` em estado |
| `runtime-guard` | launcher, servidor, processos, spawn | manter handlers de EPIPE/rejection; `stdio: 'pipe'`, `windowsHide`; múltiplas plataformas |
| `contract-test-guard` | testes e correção de bugs | testar comportamento (HTTP/clique/persistência), não strings |
| `react-state-guard` | UI React | backend é a fonte da verdade; sem `setInterval` sem limpeza |

## Regras de projeto

1. **Versão.** Visual `MAJOR.MINOR.PATCH` com PATCH de dois dígitos (`0.1.10`); o npm
   publica a forma canônica (`0.1.10`). Bump em `package.json`, `src/ui/package.json` e nos
   dois `package-lock.json`.
2. **CHANGELOG.** Uma entrada por release, no topo, em `Keep a Changelog`.
3. **Release.** Exclusivamente via GitHub Actions
   (`.github/workflows/publish-npm.yml`): commit → push → `workflow_dispatch` com
   `dist_tag=next` → push da tag `v0.1.10` promove a `latest`. Nunca `npm publish` local.
4. **Push.** Após o commit: `git fetch origin` + `git rebase origin/main` + `git push origin main`.
5. **Testes.** Rodar a suíte antes de commitar; com falha, **não commitar**:
   ```bash
   node scripts/manual-tests/fase1-auth-dryrun.mjs
   node scripts/manual-tests/fase1-dryrun-services.mjs
   node scripts/manual-tests/fase1-ui-e2e.mjs
   node scripts/manual-tests/startup-keepalive.mjs
   node --test tests/*.js          # contratos/concorrencia/UI (stubs por enquanto)
   ```
   > `node --test tests/` não funciona no Node 22: a pasta `tests/` não é auto-detectada
   > (só `test/` é). Use sempre o glob `tests/*.js`.
6. **Sessões paralelas.** Se encontrar alterações que não são suas no working tree: **pare**,
   reporte e pergunte — não descarte nem comite trabalho alheio.
7. **Documentação.** Mudança de comportamento → atualizar `README.md` (comandos de
   instalação, uso) e `CHANGELOG.md` no mesmo commit.
8. **FORMATO OBRIGATÓRIO DE ENTREGA.** Todo relatório de release DEVE terminar com a seção
   **"Comandos de instalação"**, contendo os comandos `npx` da **versão publicada** (nunca
   `@latest` — o usuário instala a versão exata que foi entregue):

   ```
   Windows / CMD / MobaXterm:
     npx.cmd --yes --prefer-online @danhachuel/jobfinder@0.1.25 install
     npx.cmd --yes --prefer-online @danhachuel/jobfinder@0.1.25
   Linux / Mac:
     npx --yes --prefer-online @danhachuel/jobfinder@0.1.25 install
     npx --yes --prefer-online @danhachuel/jobfinder@0.1.25
   ```

   É **terminantemente proibido** misturar no relatório do JobFinder logs de ferramentas de
   IA externas ou de agentes de terceiros (plugins de memória, runtimes de outros agentes,
   sessões paralelas de outras máquinas etc.). O relatório trata exclusivamente do JobFinder;
   problemas de infraestrutura do operador do agente ficam fora do escopo do produto.
9. **REGRA DE INSTALAÇÃO ZERO-TOUCH.** É proibido pedir ao usuário para rodar comandos
   manuais de instalação (`npm install`, etc.). O `setupRuntime` deve instalar ou copiar
   todas as dependências de forma automática e **silenciosa**, usando fallbacks robustos
   para contornar bloqueios do Windows (antivírus, scripts de pós-instalação, rede):
   1. cópia do `node_modules` já presente no pacote (`fs.cpSync`) — instantânea, o `npx`
      já baixou tudo;
   2. `npm install --prefix <runtime>`;
   3. `npm install --prefix <runtime> --ignore-scripts`.
   Diagnóstico do npm vai para `<home>/runtime-install.log` — nunca instrução de ação no
   terminal. O app é um SaaS rodando por `npx`: instalar/atualizar é responsabilidade dele.
10. **REGRA DE PRODUTO (ZERO-TOUCH):** O JobFinder é um SaaS. O usuário final nunca deve ver
    logs de instalação (`npm install`), comandos manuais ou termos técnicos de infraestrutura
    no terminal (`runtime`, `node_modules`, `cache do npx`, `reparo`, caminhos internos).
    A preparação do ambiente deve ser 100% invisível e silenciosa. Se ocorrer um erro, use
    uma mensagem amigável de produto, nunca técnica.

## Regras de Infraestrutura

> **Multiplataforma e Sem Docker Obrigatório:** O projeto deve rodar nativamente no Windows e
> no Linux. É proibido adicionar dependências obrigatórias de Docker ou containers para o
> fluxo de desenvolvimento e execução. O código deve ser agnóstico ao sistema operacional.

- **Execução nativa nos dois sistemas.** Windows e Linux são suportados de forma equivalente:
  `node scripts/cli.mjs` (ou `npx @danhachuel/jobfinder`) precisa subir o app sem nenhuma
  camada extra de infraestrutura em qualquer um dos dois.
- **Docker é opcional, nunca requisito.** Pode existir como conveniência de quem quiser usar,
  mas nenhum teste, script de build, launcher ou documentação pode exigir Docker/containers
  para desenvolver, testar ou rodar o JobFinder.
- **Nada que quebre a execução direta via Node.js.** Nenhuma dependência ou abstração de
  infraestrutura entra no projeto se ela impedir o `node` nativo em Windows ou Linux
  (ex.: binários exclusivos de um SO, serviço externo obrigatório, paths hardcoded).
- **Bibliotecas nativas do Node para compatibilidade cruzada.** Use `path`, `os`,
  `node:fs`, `node:child_process` (com as flags já registradas na skill `runtime-guard`) em
  vez de assumir shell, separador de caminho ou semântica POSIX.

## Mapa rápido do repositório

```
scripts/
  cli.mjs                  # launcher npx (arquivo sensível)
  manual-tests/            # suíte de smoke/E2E atual
src/server/
  index.mjs                # entrypoint, sinais, workers (arquivo sensível)
  app.mjs / context.mjs    # factory Express + singletons
  middleware/              # auth.mjs (sessão), errors.mjs, rateLimiter.mjs
  routes/                  # contratos HTTP (/api/*)
  services/                # posting, outreach, jobs, llm, linkedin, workers
  storage/                 # jsonStore.mjs (atômico), bootstrap, logger, authStore
src/ui/
  src/lib/                 # api.js, auth.jsx
  src/components/          # Layout, Sidebar, Header, Widgets, Toast, Charts
  src/pages/               # Dashboard, Postagens, Agendar, Conexoes, DmCascades,
                           # Vagas, Candidaturas, Integracoes, Config, Login
tests/                     # stub de contratos/concorrencia/UI (node --test)
.agents/skills/            # este conjunto de regras
```

## Convenções

- ESM com extensão `.mjs` no servidor; `.jsx` no UI.
- Rotas: `asyncRoute` + `HttpError` (`middleware/errors.mjs`); respostas de erro no formato
  `{ error: { code, message } }`.
- Mensagens de UI em português; identificadores e comentários de código em inglês.
- Estado persistido em `~/.jobfinder/` (override: `JOBFINDER_HOME`, `--data-dir`).
- Nenhum dado sai da máquina do usuário; nenhum servidor do JobFinder.