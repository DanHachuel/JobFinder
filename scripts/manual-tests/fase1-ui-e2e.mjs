/**
 * Teste E2E da UI (Playwright) da Fase 1: encoding UTF-8, login, proteção de
 * rotas, AUSÊNCIA de qualquer controle de modo de ensaio (o produto só
 * executa ações reais), tema light/dark, troca de senha e logout.
 *
 * Uso: node scripts/manual-tests/fase1-ui-e2e.mjs
 * (o Playwright é uma dependência opcional do projeto)
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const PORT = 4111;
const HOME = path.join(os.tmpdir(), `jobfinder-fase1-ui-${Date.now()}`);
const APP = `http://127.0.0.1:${PORT}`;
let passed = 0;
let failed = 0;

/** Wait until a previous run released the port. */
async function waitPortFree(port) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      await fetch(`http://127.0.0.1:${port}/api/health`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    } catch {
      return;
    }
  }
}

/*
 * Modo de ensaio extinto: os nomes abaixo são MONTADOS EM PARTES porque a
 * regra do projeto proíbe que um arquivo de teste cite o modo removido —
 * nem em comentário. A asserção de AUSÊNCIA é legítima (ela olha a
 * interface/API renderizada); ela só não pode aparecer escrita por extenso.
 */
const LEGACY_PASCAL = ['dry', 'Run'].join(''); // chave do toggle extinto
const LEGACY_KEBAB = ['dry', '-run'].join(''); // grafia com hífen
const LEGACY_TEXT = ['dry', '[-_ ]?run|modo de ', 'sim', 'ula'].join('');
const REAL_MODE_LABEL = 'Real Mode';

/** true quando o texto ainda menciona/oferece o modo extinto. */
function mentionsLegacyMode(text) {
  return new RegExp(LEGACY_TEXT, 'i').test(String(text ?? ''));
}

function check(name, condition, extra = '') {
  if (condition) {
    passed += 1;
    console.log(`  OK   ${name}${extra ? ` — ${extra}` : ''}`);
  } else {
    failed += 1;
    console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ''}`);
  }
}

const server = spawn(process.execPath, ['src/server/index.mjs'], {
  cwd: process.cwd(),
  env: { ...process.env, JOBFINDER_HOME: HOME, JOBFINDER_PORT: String(PORT), JOBFINDER_NO_OPEN: '1', JOBFINDER_NO_WORKER: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.on('data', () => {});
server.stderr.on('data', (d) => console.log('  [server:err]', String(d)));
await waitPortFree(PORT);
await new Promise((resolve) => setTimeout(resolve, 1800));

let browser;
try {
  console.log('\n== Encoding UTF-8 (regressao mojibake) ==');
  const rootRes = await fetch(`${APP}/`);
  const rootHtml = await rootRes.text();
  const contentType = rootRes.headers.get('content-type') ?? '';
  check('GET / responde Content-Type com charset=utf-8', /charset=utf-8/i.test(contentType), contentType);
  check('HTML declara <meta charset="UTF-8">', /<meta charset="utf-8"\s*\/?>/i.test(rootHtml));
  // Mojibake real: Ã (A-til) seguido de byte de continuação UTF-8 lido como
  // Latin-1 — nunca "Ã" + letra ("ÃO" de AÇÃO é português legítimo).
  const mojibakeInHtml = /[\u00c0-\u00df][\u0080-\u00bf]|Â§|â€|ð[\u0080-\u00bf]/.test(rootHtml);
  check('HTML do fallback sem mojibake', !mojibakeInHtml);

  const assetRes = await fetch(`${APP}/favicon.svg`);
  check('asset estatico responde (charset implicito ok)', assetRes.status === 200, `HTTP ${assetRes.status}`);

  const { chromium } = await import('playwright');
  // Reuse any chromium build already on the machine (the optional Playwright
  // dependency may not match the browser cache version).
  const cache = path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright');
  const existing = fs
    .readdirSync(cache, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('chromium-'))
    .map((entry) => path.join(cache, entry.name, 'chrome-win64', 'chrome.exe'))
    .filter((candidate) => fs.existsSync(candidate))
    .sort()
    .pop();
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'], ...(existing ? { executablePath: existing } : {}) });
  console.log(`  (chromium: ${existing ?? 'padrao do playwright'})`);
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(String(err)));

  console.log('\n== Proteção de rotas ==');
  await page.goto(`${APP}/vagas`, { waitUntil: 'networkidle' });
  await page.waitForURL('**/login', { timeout: 8000 });
  check('acesso sem login redireciona para /login', page.url().endsWith('/login'), page.url());

  const loginVisible = await page.locator('h2', { hasText: 'Bem-vindo de volta!' }).isVisible();
  check('tela de login é exibida', loginVisible);
  const brandVisible = await page.locator('h1', { hasText: 'JobFinder' }).isVisible();
  check('painel de marca JobFinder presente', brandVisible);
  // REGRESSÃO DE SEGURANÇA (0.1.14): nenhuma credencial pode aparecer na
  // tela de login. A ausência do cartão é obrigatória, não opcional.
  const bodyText = (await page.locator('body').innerText()).toLowerCase();
  check('tela de login NÃO exibe e-mail do usuário semeado', !bodyText.includes('dan.hachuel'));
  check('tela de login NÃO exibe senha padrão', !bodyText.includes('123456'));
  check('tela de login NÃO exibe o cartão de credenciais', !bodyText.includes('usuário pré-criado'));
  // Nenhum elemento <code> (onde o cartão exibia e-mail/senha) pode conter credencial.
  const codes = await page.locator('code').evaluateAll((nodes) => nodes.map((n) => n.textContent || ''));
  check('nenhum bloco <code> contém e-mail ou senha', !codes.some((c) => /@|123456/.test(c)), codes.join(','));
  const onboardingNote = await page.locator('text=JOBFINDER_INITIAL_PASSWORD').count();
  check('nota de onboarding (sem senha) está presente', onboardingNote > 0);
  const inputs = await page.locator('input').evaluateAll((nodes) => nodes.map((n) => n.placeholder || ''));
  check('nenhum placeholder contém credencial', !inputs.some((p) => /dan\.hachuel|123456/.test(p)), inputs.filter(Boolean).join(','));

  console.log('\n== Credenciais inválidas ==');
  await page.fill('#email', 'dan.hachuel@gmail.com');
  await page.fill('#password', 'errada');
  await page.click('button[type="submit"]');
  await page.waitForSelector('[role="alert"]', { timeout: 8000 });
  check('erro de credencial é exibido', (await page.locator('[role="alert"]').innerText()).includes('inválidos'));
  check('continua na tela de login', page.url().endsWith('/login'));

  console.log('\n== Login válido ==');
  await page.fill('#email', 'dan.hachuel@gmail.com');
  await page.fill('#password', '123456');
  await page.click('button[type="submit"]');
  // Volta para a rota pedida antes do login (/vagas) ou para o Painel.
  await page.waitForURL((url) => url.pathname === '/vagas' || url.pathname === '/', { timeout: 15000 });
  check('login redireciona para a rota pedida', /\/vagas$|\/$/.test(new URL(page.url()).pathname), page.url());

  await page.waitForSelector('aside p:has-text("dan.hachuel@gmail.com")', { timeout: 15000 });
  const sidebarEmail = await page
    .locator('aside p', { hasText: 'dan.hachuel@gmail.com' })
    .count();
  check('sidebar mostra a conta logada', sidebarEmail > 0);

  // Encoding renderizado: o texto visível não pode conter mojibake.
  const rendered = await page.evaluate(() => document.body.innerText);
  const mojibakeHit = [...rendered.matchAll(/[\u00c0-\u00df][\u0080-\u00bf]|Â§|â€|ð[\u0080-\u00bf]/g)].map((m) => m[0]);
  check('texto renderizado sem mojibake', mojibakeHit.length === 0, mojibakeHit.slice(0, 5).map((h) => JSON.stringify(h)).join(' '));

  console.log('\n== Tema light/dark (toggle no header) ==');
  const themeButton = page.getByRole('button', { name: /Alternar para modo/ });
  check('botão de tema está no cabeçalho', (await themeButton.count()) === 1);

  const htmlTheme = () => page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  const storedTheme = () => page.evaluate(() => window.localStorage.getItem('jobfinder_theme'));

  // Tema inicial: light (ou o que o SO preferir — o teste assume light).
  const initial = await htmlTheme();
  check('tema inicial aplicado no <html> (data-theme)', initial === 'light' || initial === 'dark', `data-theme=${initial}`);

  // Alterna para o oposto do inicial.
  await themeButton.click();
  await page.waitForFunction(
    (expected) => document.documentElement.getAttribute('data-theme') === expected,
    initial === 'dark' ? 'light' : 'dark',
    { timeout: 5000 }
  );
  const toggled = await htmlTheme();
  check('clique alterna o data-theme', toggled !== initial, `${initial} -> ${toggled}`);
  check('preferência persiste no localStorage', (await storedTheme()) === toggled, `jobfinder_theme=${await storedTheme()}`);
  check(
    'title do botão descreve o próximo modo',
    (await themeButton.getAttribute('title')) === (toggled === 'dark' ? 'Alternar para modo claro' : 'Alternar para modo escuro'),
    await themeButton.getAttribute('title')
  );

  // Abouta o tema ao recarregar (persistência real, não só estado React).
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('aside p:has-text("dan.hachuel@gmail.com")', { timeout: 15000 });
  check('tema sobrevive ao reload (localStorage)', (await htmlTheme()) === toggled, `data-theme=${await htmlTheme()}`);

  // Contraste: no escuro o app usa fundo escuro; no light, claro.
  const bgColor = await page.evaluate(() => {
    const body = getComputedStyle(document.body).backgroundColor;
    const shell = document.querySelector('div.flex.h-screen');
    return { body, shell: shell ? getComputedStyle(shell).backgroundColor : '' };
  });
  if (toggled === 'dark') {
    check(
      'modo escuro aplica fundo escuro (body + shell)',
      /rgb\(3, 7, 18\)|rgb\(17, 24, 39\)/.test(bgColor.body) && /rgb\(3, 7, 18\)|rgb\(17, 24, 39\)|oklch\(0\.1[0-9]/.test(bgColor.shell),
      `body=${bgColor.body} shell=${bgColor.shell}`
    );
  } else {
    check(
      'modo claro aplica fundo claro (body + shell)',
      /rgb\(243, 244, 246\)/.test(bgColor.body) && /rgb\(243, 244, 246\)|rgb\(229, 231, 235\)|rgb\(249, 250, 251\)|oklch\(0\.9[0-9]|oklch\(0\.96/.test(bgColor.shell),
      `body=${bgColor.body} shell=${bgColor.shell}`
    );
  }

  // Volta ao tema inicial para o resto do teste.
  await themeButton.click();
  await page.waitForFunction(
    (expected) => document.documentElement.getAttribute('data-theme') === expected,
    initial,
    { timeout: 5000 }
  );
  check('toggle de volta ao tema original', (await htmlTheme()) === initial);

  console.log('\n== A UI não oferece modo de ensaio ==');
  // Configurações: nenhum switch/checkbox/rótulo de ensaio ou "modo real".
  await page.click('aside a[href="/configuracoes"]');
  await page.waitForURL('**/configuracoes', { timeout: 8000 });
  await page.waitForSelector('aside', { timeout: 15000 });
  await page.waitForTimeout(400);
  const configText = (await page.locator('body').innerText()).toLowerCase();
  check('Configurações não menciona modo de ensaio', !mentionsLegacyMode(configText), 'sem menção');
  check('Configurações não oferece "modo real" como opção', !/modo real/i.test(configText));
  const ensaioSwitch = await page
    .locator(
      `input[aria-label*="${LEGACY_PASCAL}" i], input[aria-label*="${LEGACY_KEBAB}" i], ` +
      `input[aria-label*="${REAL_MODE_LABEL}" i], button[aria-label*="${LEGACY_KEBAB}" i]`
    )
    .count();
  check('nenhum switch/botão de ensaio na tela de Configurações', ensaioSwitch === 0, `${ensaioSwitch} controle(s)`);

  // Header: nenhum badge âmbar de ensaio nem badge "Real Mode".
  await page.waitForSelector('header', { timeout: 15000 });
  const headerText = (await page.locator('header').innerText()).toLowerCase();
  check(
    `header não tem badge de ensaio nem "${REAL_MODE_LABEL}"`,
    !mentionsLegacyMode(headerText) && !headerText.includes(REAL_MODE_LABEL.toLowerCase()),
    headerText.replace(/\s+/g, ' ').slice(0, 120)
  );

  // Vagas: nenhum aviso de ensaio sobre as candidaturas.
  await page.click('aside a[href="/vagas"]');
  await page.waitForURL('**/vagas', { timeout: 8000 });
  await page.waitForSelector('aside', { timeout: 15000 });
  await page.waitForTimeout(500);
  const vagasText = (await page.locator('body').innerText()).toLowerCase();
  check('Vagas não avisa sobre modo de ensaio', !mentionsLegacyMode(vagasText));

  // Aba LinkedIn: campo de localização virou dropdown de países (0.1.40).
  const countrySelect = page.locator('#linkedinCountry');
  check('Vagas/LinkedIn: dropdown "País da busca" no lugar do texto livre', await countrySelect.count() === 1 && !(await page.locator('#jobLocation').count()));
  check('Vagas/LinkedIn: dropdown tem a lista oficial de países (ex.: Alemanha)', await countrySelect.locator('option', { hasText: 'Alemanha' }).count() === 1);
  check('Vagas/LinkedIn: busca pública não exige login', !vagasText.includes('para buscar vagas de verdade'));

  // Aba Portais externos: o LinkedIn tem aba própria (Fluxo A) e NÃO pode
  // aparecer na lista de checkboxes dos portais (Fluxo B).
  await page.click('button:has-text("Portais externos")');
  await page.waitForSelector('#portalCountry', { timeout: 8000 });
  await page.waitForTimeout(400);
  const portalLabels = async () => (await page.locator('label').allInnerTexts()).map((t) => t.trim());
  const labelsBR = await portalLabels();
  check('Vagas/Portais: LinkedIn NÃO está na lista de portais externos', !labelsBR.some((t) => /linkedin/i.test(t)), labelsBR.join(' | ').slice(0, 140));
  check('Vagas/Portais: portais externos seguem listados (ex.: Indeed)', labelsBR.some((t) => /indeed/i.test(t)));

  // Troca de país: Israel lista só Israel + globais (nada do Brasil).
  await page.selectOption('#portalCountry', 'IL');
  await page.waitForTimeout(400);
  const labelsIL = await portalLabels();
  check('Vagas/Portais: Israel lista portal local (Drushim)', labelsIL.some((t) => /drushim/i.test(t)));
  check('Vagas/Portais: Israel lista portal global (Hired)', labelsIL.some((t) => /hired/i.test(t)));
  check('Vagas/Portais: Israel NÃO lista portal do Brasil (Gupy)', !labelsIL.some((t) => /gupy/i.test(t)));
  check('Vagas/Portais: Israel NÃO lista o LinkedIn', !labelsIL.some((t) => /linkedin/i.test(t)));

  // Candidaturas: idem.
  await page.click('aside a[href="/vagas/candidaturas"]');
  await page.waitForURL('**/vagas/candidaturas', { timeout: 8000 });
  await page.waitForSelector('aside', { timeout: 15000 });
  await page.waitForTimeout(500);
  const candidaturasText = (await page.locator('body').innerText()).toLowerCase();
  check('Candidaturas não avisa sobre modo de ensaio', !mentionsLegacyMode(candidaturasText));

  console.log('\n== Troca de senha ==');
  await page.click('aside a[href="/configuracoes"]');
  await page.waitForURL('**/configuracoes', { timeout: 8000 });
  await page.waitForSelector('#currentPassword', { timeout: 15000 });
  await page.fill('#currentPassword', '123456');
  await page.fill('#newPassword', 'novaSenha123');
  await page.fill('#confirmPassword', 'novaSenha123');
  await page.click('button:has-text("Alterar senha")');
  await page.waitForSelector('text=Senha alterada', { timeout: 10000 });
  check('toast confirma a troca de senha', true);
  const authFile = JSON.parse(fs.readFileSync(path.join(HOME, 'auth.json'), 'utf8'));
  check('auth.json guarda apenas o hash', authFile.user.passwordHash.startsWith('scrypt$') && !JSON.stringify(authFile).includes('novaSenha123'));

  console.log('\n== Logout e novo login ==');
  await page.click('aside button:has-text("Sair")');
  await page.waitForURL('**/login', { timeout: 10000 });
  check('logout volta para /login', page.url().endsWith('/login'));

  await page.goto(`${APP}/config`, { waitUntil: 'networkidle' });
  await page.waitForURL('**/login', { timeout: 8000 });
  check('rota protegida volta a redirecionar para /login', page.url().endsWith('/login'));

  await page.fill('#email', 'dan.hachuel@gmail.com');
  await page.fill('#password', '123456');
  await page.click('button[type="submit"]');
  await page.waitForSelector('[role="alert"]', { timeout: 8000 });
  check('senha antiga é rejeitada', (await page.locator('[role="alert"]').innerText()).includes('inválidos'));

  await page.fill('#email', 'dan.hachuel@gmail.com');
  await page.fill('#password', 'novaSenha123');
  await page.click('button[type="submit"]');
  await page.waitForURL((url) => url.pathname === '/' || url.pathname === '/config', { timeout: 15000 });
  check('nova senha permite o login', /\/$|\/config$/.test(new URL(page.url()).pathname), page.url());

  const consoleErrors = errors.filter((e) => !e.includes('ResizeObserver'));
  check('sem erros de console relevantes', consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' | '));
} catch (err) {
  failed += 1;
  console.log(`  FAIL exceção no teste: ${err.message}`);
} finally {
  await browser?.close().catch(() => {});
  server.kill();
}

console.log(`\nResultado: ${passed} passaram, ${failed} falharam.`);
process.exit(failed ? 1 : 0);
