# Lições — JobFinder

## 2026-12-05 — Release: nunca publicar antes do pacote estar completo

**O que aconteceu:** a Fase 4 (0.1.27) foi commitada e publicada via workflow enquanto
as mudanças de documentação (remoção das menções ao Ollama em README/legal) e a UI
multi-portal ainda estavam fora. O npm não permite republicar uma versão já publicada,
então foi preciso um bump extra (0.1.28) só para carregar docs + UI.

**Regra derivada:**
1. O disparo do `workflow_dispatch` (dist_tag=next) é o ÚLTIMO passo do release — só
   depois que a suíte completa passar E os docs (README, legal, CHANGELOG) estarem no
   commit que a tag vai apontar.
2. Antes de dispatchar, conferir `npm view @danhachuel/jobfinder dist-tags --json`: se
   `next`/`latest` já aponta para a versão sendo entregue, o conteúdo novo exige bump.
3. Sequência corrada: bump (4 arquivos de versão) → CHANGELOG → README → suíte completa
   (5 manuais + `node --test tests/*.js`) → commit → fetch/rebase/push → dispatch next
   → watch do run → push da tag → confirmar `latest`/`next` na versão entregue.

## 2026-12-05 — Falhas em cascata na suíte keepalive eram estado sujo, não código

**O que aconteceu:** `startup-keepalive.mjs` falhou em várias seções porque reps manuais
minhas (workers/servidores subtos para depurar EPERM) deixaram processos órfãos e
portas ocupadas. Rodando a suíte com ambiente limpo: 38/0.

**Regra derivada:** antes de rodar a suíte manual após depuração, matar os node.exe
órfãos do JobFinder e conferir as portas 4180-4190. Falha de boot no teste não é
necessariamente regressão do código.