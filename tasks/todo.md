# TODO — Fase 4: Módulo de Vagas (Portal Connector Engine)

## Status
- [x] PortalsRegistry.js — catálogo completo do PORTAIS.md (47+ portais, países, ids únicos);
      apenas Indeed e Gupy 'implemented' (POC); LinkedIn é Fluxo A (fora do registry)
- [x] BasePortalScraper.js — sessão humana (AmmarAR97), multi-step, dry-run = regra de ouro
      (preenche, print em <home>/screenshots, NÃO envia); launch dentro do try (erro do browser
      não vira 500); mockScreenshot para modo mock
- [x] IndeedPortal.js / GupyPortal.js — seletores reais + modo determinístico (MOCK=1)
- [x] portalMatch.mjs — match 0-100 + lacunas + respostas abertas pelo LLM CONFIGURADO
      (config.llm; sem provider fixo no código); fallback local TF-IDF sem credencial
- [x] LinkedInAdapter.js — Fluo A separado (busca + Easy Apply nativo por cookies)
- [x] portalApply.mjs — orquestrador (quota 20/dia configurável, persistência via store)
- [x] Rotas: /jobs/portals, /jobs/portals/search, /jobs/:id/apply-portal,
      /jobs/linkedin/apply, /jobs/linkedin/search
- [x] Worker: processApplicationQueue (status 'queued', teto por passe, quota, dry-run)
- [x] jobs.json: status 'queued' aceito + campo 'portal' persistido
- [x] UI /vagas: abas LinkedIn / Portais externos + checkboxes (implementados clicáveis) +
      botão "Candidatar-se com IA" (match > 70) + badge do portal/IA
- [x] tests/test_portals.js (12) + fase7-portals.mjs (18): catálogo, busca, dry-run com
      print real (Playwright), fila do worker com quota/limite por passe
- [x] Build da UI (corrigido: ícone 'Linkedin' inexistente no lucide e case de searchLinkedIn)

## Release
- [ ] bump 0.1.27 (feito) → suíte completa verde → commit/push → workflow_dispatch next → tag