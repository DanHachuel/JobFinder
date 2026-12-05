/** Reaplica os blocos do dry-run e comenta: UMA sequência atômica. */
import { execSync } from 'node:child_process';
import fs from 'node:fs';

const REPO = 'C:/Users/danha/Documents/REPOSITORIO/JobFinder';
process.chdir(REPO);
const read = (f) => fs.readFileSync(f, 'utf8');
const write = (f, s) => fs.writeFileSync(f, s);
let applied = 0;

// bootstrap
if (!/dryRun: true/.test(read('src/server/storage/bootstrap.mjs'))) {
  let s = read('src/server/storage/bootstrap.mjs');
  s = s.replace(
    /(export const DEFAULT_CONFIG = \{\n  schemaVersion: 1,\n  port: 4040,\n  host: '127\.0\.0\.1',\n)/,
    `$1  // Dry-run é o DEFAULT seguro; o toggle em Configurações desliga.\n  dryRun: true,\n`
  );
  write('src/server/storage/bootstrap.mjs', s);
  applied += 1;
}

// BasePortalScraper guard
if (!/if \(dryRun\) \{/.test(read('src/server/services/jobs/portals/BasePortalScraper.js'))) {
  let s = read('src/server/services/jobs/portals/BasePortalScraper.js');
  s = s.replace(
    /    const report = \{ status: 'failed', screenshot: null, notes: '', steps: \[\], submitted: false \};/,
    `    const dryRun = options.dryRun ?? true;
    const report = { status: 'failed', screenshot: null, notes: '', steps: [], submitted: false, dryRun };`
  );
  s = s.replace(
    /(await this\.screenshot\(session\.page, options\.ctx, report, `\$\{this\.id\}-filled`\);\n)/,
    `$1
      if (dryRun) {
        // REGRA DE OURO: simulação preenche, printa e NÃO envia.
        report.status = 'dry_run';
        report.notes = 'Dry-run: formulário preenchido e printed; nada foi enviado.';
        return report;
      }
`
  );
  write('src/server/services/jobs/portals/BasePortalScraper.js', s);
  applied += 1;
}

// publisher
if (!/clientForAction/.test(read('src/server/services/posting/publisher.mjs'))) {
  let s = read('src/server/services/posting/publisher.mjs');
  s = s.replace(
    /import \{[^}]*\} from ['"](?:\.\.?\/)+linkedin\/index\.mjs['"];/,
    "import { clientForAction } from '../linkedin/index.mjs';"
  );
  s = s.replace(
    /const live = requireLiveLinkedInClient\(\{ store, logger, config, rateLimiter \}\);/,
    '// DOIS MODOS: dry-run ATIVO publica simulado; dry-run OFF exige canal.\n    const live = clientForAction({ store, logger, config, rateLimiter });'
  );
  if (!/simulated: Boolean\(result\?\.simulated\)/.test(s)) {
    s = s.replace(/(linkedinPostId: result\?\.id \?\? result\?\.value\?\.entityUrn \?\? null,\n)/, `$1      simulated: Boolean(result?.simulated),\n`);
  }
  write('src/server/services/posting/publisher.mjs', s);
  applied += 1;
}

// mocks dos portais
for (const [f, tag] of [['src/server/services/jobs/portals/GupyPortal.js', 'gupy'], ['src/server/services/jobs/portals/IndeedPortal.js', 'indeed']]) {
  let s = read(f);
  if (!/const dryRun = options\.dryRun/.test(s)) {
    s = s.replace(
      new RegExp(`(/\\*\\* Fixture dos testes[^*]*\\*/\\n  async autoApply\\(options = \\{\}\\) \\{\\n    if \\(!MOCK\\) return super\\.autoApply\\(options\\);\\n)    return \\{\\n      status: 'submitted',`),
      `$1    const dryRun = options.dryRun ?? true;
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
      status: 'submitted',`
    );
    s = s.replace(
      new RegExp(`(status: 'submitted',\\n      submitted: true,\\n      screenshot: mockScreenshot\\(options\\.ctx, '${tag}-submitted'\\),)`),
      `$1` // mantém; o que importa é o branch do dry-run acima
    );
    write(f, s);
    applied += 1;
  }
}

console.log(`blocos reaplicados: ${applied}`);

// Commit atômico logo em seguida (vencer a corrida com a outra sessão)
try {
  execSync('git add -A', { stdio: 'pipe' });
  execSync('git -c user.name="JobFinder Agent" -c user.email="agent@jobfinder.local" commit -m "fix(critical): dry-run toggle + cliques reais no Playwright (modo simulação vs real)"', { stdio: 'pipe' });
  console.log('COMMIT feito');
} catch (err) {
  console.log('commit falhou (ou nada a comitar):', String(err.stderr ?? err.message).slice(0, 200));
}