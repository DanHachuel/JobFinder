/**
 * Extinção total do dry-run — aplicação idempotente sobre o estado atual do disco.
 * Roda uma vez e sai; cada bloco só substitui quando o padrão ainda existe.
 */
import fs from 'node:fs';

let applied = 0;
const edit = (file, pairs) => {
  let s = fs.readFileSync(file, 'utf8');
  for (const [from, to] of pairs) {
    if (s.includes(from)) {
      s = s.split(from).join(to);
      applied += 1;
    }
  }
  fs.writeFileSync(file, s, 'utf8');
};

/* ---- BasePortalScraper: sem branch de simulação ---- */
edit('src/server/services/jobs/portals/BasePortalScraper.js', [
  [`    // DOIS MODOS: dryRun=true (regra de ouro) preenche, printa e NÃO clica;
    // dryRun=false executa o envio real. Quem decide é o config.json.
    const dryRun = options.dryRun ?? true;
`, ''],
  [`    const report = { status: 'failed', screenshot: null, notes: '', steps: [], submitted: false, dryRun };`,
   "    const report = { status: 'failed', screenshot: null, notes: '', steps: [], submitted: false };"],
  [`      if (dryRun) {
        // REGRA DE OURO: simulação preenche, printa e NÃO envia.
        report.status = 'dry_run';
        report.notes = 'Dry-run: formulário preenchido e printed; nada foi enviado.';
        return report;
      }

`, ''],
]);

/* ---- Indeed / Gupy: fixture sempre REAL ---- */
for (const [file, tag] of [['src/server/services/jobs/portals/IndeedPortal.js', 'indeed'], ['src/server/services/jobs/portals/GupyPortal.js', 'gupy']]) {
  edit(file, [
    [`  /** Fixture dos testes de contrato: mesmo retorno, sem navegador nem rede.
   *  Respeita o dry-run: simula só o preenchimento quando o modo é simulação. */
  async autoApply(options = {}) {
    if (!MOCK) return super.autoApply(options);
    const dryRun = options.dryRun ?? true;
    if (dryRun) {
      return {
        status: 'dry_run',
        submitted: false,
        dryRun: true,
        screenshot: mockScreenshot(options.ctx, '${tag}-dry-run'),
        notes: 'Dry-run (fixture): formulário preenchido; nada foi enviado.',
        steps: ['fixture: opened job page', 'fixture: filled form'],
      };
    }
    return {
      status: 'submitted',
      submitted: true,
      dryRun: false,
      screenshot: mockScreenshot(options.ctx, '${tag}-submitted'),
      notes: 'Candidatura enviada (fixture determinística dos testes de contrato).',
      steps: ['fixture: opened job page', 'fixture: filled form', 'fixture: submit confirmed'],
    };
  }`,
      `  /** Fixture dos testes de contrato: mesmo retorno REAL, sem navegador nem rede. */
  async autoApply(options = {}) {
    if (!MOCK) return super.autoApply(options);
    return {
      status: 'submitted',
      submitted: true,
      screenshot: mockScreenshot(options.ctx, '${tag}-submitted'),
      notes: 'Candidatura enviada (fixture determinística dos testes de contrato).',
      steps: ['fixture: opened job page', 'fixture: filled form', 'fixture: submit confirmed'],
    };
  }`],
  ]);
}

/* ---- portalApply: sem dryRun ---- */
edit('src/server/services/jobs/portals/portalApply.mjs', [
  [`  // Modo: body (UI) > config.json (toggle Real Mode) > dry-run por padrão.
  // É este valor que decide simular (preencher+print) ou enviar de verdade.
  const dryRun = input?.dryRun ?? ctx.config?.dryRun ?? true;
`, ''],
  ['    dryRun,\n', ''],
]);

/* ---- publisher: ação real sempre ---- */
edit('src/server/services/posting/publisher.mjs', [
  [`    // DOIS MODOS: dry-run ATIVO publica simulado; dry-run OFF exige canal.
    const live = clientForAction({ store, logger, config, rateLimiter });`,
   `    // Ação REAL: canal do LinkedIn obrigatório (nada é simulado desde 0.1.33).
    const live = requireLiveLinkedInClient({ store, logger, config, rateLimiter });`],
  ["import { clientForAction } from '../linkedin/index.mjs'", "import { requireLiveLinkedInClient } from '../linkedin/index.mjs'"],
  ["import { clientForAction, requireLiveLinkedInClient } from '../linkedin/index.mjs'", "import { requireLiveLinkedInClient } from '../linkedin/index.mjs'"],
]);

/* ---- routes ---- */
edit('src/server/routes/channels.mjs', [
  [`        // dryRun: espelho do config.json (toggle Simulação/Modo Real).
        dryRun: config.dryRun !== false,
        dryRunReason: mode === 'dry-run' ? (config.dryRun !== false && channel ? 'global-dry-run' : 'no-channel') : null,
`, ''],
  ["connected: Boolean(channel) && mode !== 'dry-run',", 'connected: Boolean(channel),'],
  ["if (channel && !profile && mode !== 'dry-run') {", 'if (channel && !profile) {'],
  ["  createLinkedInClient,\n", ''],
]);

edit('src/server/routes/config.mjs', [
  [`      // Toggle Simulação/Modo Real: só booleano é aceito.
      if (patch.dryRun !== undefined && typeof patch.dryRun !== 'boolean') {
        throw badRequest('dryRun must be a boolean');
      }

`, ''],
]);

edit('src/server/routes/dashboard.mjs', [['        dryRun: config.dryRun !== false,\n', '']]);
edit('src/server/routes/health.mjs', [[`        // dryRun: espelho do config.json (toggle Simulação/Modo Real da UI).
        dryRun: config?.dryRun !== false,
`, '']]);
edit('src/server/routes/jobs.mjs', [
  ['candidatura em portal externo (dry-run: print sem enviar)', 'candidatura REAL em portal externo'],
  ['        dryRun: req.body?.dryRun,\n', ''],
  ["linkedIn.applyToJob(ctx, { job, dryRun: req.body?.dryRun })", 'linkedIn.applyToJob(ctx, { job })'],
]);

/* ---- storage ---- */
edit('src/server/storage/bootstrap.mjs', [
  [`  // Dry-run é o DEFAULT seguro: nada é enviado de verdade até o usuário
  // desligar o toggle em Configurações → Segurança (modo real).
  dryRun: true,
`, ''],
]);

/* ---- servidor / launcher ---- */
edit('src/server/index.mjs', [
  [`  if (process.env.JOBFINDER_DRY_RUN === '1') {
    context.config.dryRun = true;
    logger.warn('startup', 'dry-run mode forced by JOBFINDER_DRY_RUN=1');
  }

`, ''],
  [`    if (context.config.dryRun) {
      console.log('DRY-RUN mode: no real LinkedIn actions will be sent.');
    } else {
      console.log('REAL MODE: live LinkedIn actions are enabled (dry-run is OFF).');
    }
`, ''],
  [" *   JOBFINDER_DRY_RUN=1  (removido na 0.1.33 — não existe mais modo de simulação)\n", ''],
]);

edit('scripts/cli.mjs', [
  ['chromium: download falhou (${detail}) — candidaturas seguem em dry-run até a próxima preparação',
   'chromium: download falhou (${detail}) — candidaturas falham de forma explícita até a próxima preparação'],
]);

/* ---- PortalsRegistry: notas do catálogo ---- */
edit('src/server/services/jobs/portals/PortalsRegistry.js', [
  ["notes: 'POC desta fase: busca + candidatura assistida (dry-run tira print e não envia).'",
   "notes: 'POC desta fase: busca + candidatura assistida (execução real, com print como evidência).'"],
]);

console.log('blocos aplicados:', applied);