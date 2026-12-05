# TODO — 0.1.33: extinção total do dry-run (modo real obrigatório)

> Decisão do produto: o JobFinder é SaaS e executa ações REAIS. Nenhum dry-run,
> nenhuma simulação, nenhum badge/toggle. Sem credencial → bloqueia e avisa.

## Inventário
- [x] Mapear todas as ocorrências (62 arquivos, 488 ocorrências)

## 1. Storage / schema
- [ ] `storage/bootstrap.mjs`: remover default `dryRun` + migração que retira a chave legada
- [ ] `storage/configSync.mjs`: sem `dryRun` no sync/comentários; strip da chave legada na leitura

## 2. Facade LinkedIn (fim da simulação)
- [ ] DELETAR `services/linkedin/dryRun.mjs`
- [ ] `services/linkedin/index.mjs`: sem modo dry-run; sem canal → 503 `channel_required`
      ("Conecte sua conta no LinkedIn para que a automação possa agir.")
- [ ] `requireLiveLinkedInClient`: throws quando não há canal (novo substituto do dry-run)

## 3. Automação (execução real)
- [ ] `jobs/easyApply.mjs`: remover branch dryRun → Playwright real; falha = erro explícito
- [ ] `jobs/portals/BasePortalScraper.js`: remover dryRun → preencher, enviar, verificar
- [ ] `jobs/portals/portalApply.mjs`: sem dryRun; status submitted/needs_intervention/failed
- [ ] `jobs/portals/LinkedInAdapter.js`, `IndeedPortal.js`, `GupyPortal.js`: sem dry_run/simulated
- [ ] `jobs/jobSearch.mjs`, `services/workers.mjs` (fila), `worker.mjs` (logs)

## 4. Postagem / outreach
- [ ] `posting/publisher.mjs`, `posting/scheduler.mjs`
- [ ] `outreach/invitations.mjs`, `outreach/cascades.mjs`

## 5. Rotas
- [ ] `routes/config.mjs` (validação dryRun), `routes/jobs.mjs` (params), `routes/applications.mjs`
      (status dry_run), `routes/dashboard.mjs`, `routes/health.mjs`, `routes/outreach.mjs`,
      `routes/channels.mjs`

## 6. Launcher / boot
- [ ] `scripts/cli.mjs`: flag `--dry-run`, `JOBFINDER_DRY_RUN`, `dryRun: false`, textos
- [ ] `src/server/index.mjs`: env JOBFINDER_DRY_RUN + banner DRY-RUN/REAL MODE

## 7. UI
- [ ] `Config.jsx` (toggle), `Header.jsx` + `Layout.jsx` (badges), `StatusBadge.jsx`
- [ ] `Candidaturas.jsx` (avisos + card "Sobre o Easy Apply"), `Vagas.jsx`, `Conexoes.jsx`,
      `Dashboard.jsx`, `Integracoes.jsx`, `Postagens.jsx`, `Agendar.jsx`

## 8. Testes (reescritos por comportamento)
- [ ] `tests/test_portals.js`, `test_api_contracts.js`, `test_systemic_dependencies.js`,
      `test_ui_state.spec.js`, `test_atomic_write_concurrency.js` (só comentário)
- [ ] `scripts/manual-tests/fase1-auth-dryrun.mjs` → `fase1-auth.mjs` (sem toggle)
- [ ] `scripts/manual-tests/fase1-dryrun-services.mjs` → sem canal = bloqueio explícito
- [ ] `fase7-portals.mjs` (submit real via fixture), `fase8-limite-diario.mjs`,
      `fase2-worker.mjs`, `fase1-ui-e2e.mjs`, `startup-keepalive.mjs`

## 9. Docs
- [ ] `README.md`, `AGENTS.md`, `legal/terms.html`, `legal/privacy.html`
- [ ] CHANGELOG: `0.1.33 — Refactor(Critical): Remoção completa do modo dry-run...`

## 10. Release
- [ ] bump 0.1.33 (4 arquivos) + README comandos
- [ ] suíte completa verde + build UI
- [ ] commit → fetch/rebase → push → workflow_dispatch (next) → tag v0.1.33 → verificar npm