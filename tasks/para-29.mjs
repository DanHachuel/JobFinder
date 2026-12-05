/** Ajusta o repo para publicar como 0.1.29 (designação do usuário). */
import fs from 'node:fs';

const REPO = 'C:/Users/danha/Documents/REPOSITORIO/JobFinder';
// 1) package.json + locks: 0.1.30 -> 0.1.29
for (const f of ['package.json', 'src/ui/package.json', 'package-lock.json', 'src/ui/package-lock.json']) {
  const p = `${REPO}/${f}`;
  let s = fs.readFileSync(p, 'utf8');
  s = s.replace(/"version": "0\.1\.30"/g, '"version": "0.1.29"');
  fs.writeFileSync(p, s);
}
// 2) CHANGELOG: entrada [0.1.30] -> [0.1.29] (o usuário designou 0.1.29)
const cl = `${REPO}/CHANGELOG.md`;
let c = fs.readFileSync(cl, 'utf8');
c = c.replace('## [0.1.30] - 2026-12-05', '## [0.1.29] - 2026-12-05');
fs.writeFileSync(cl, c);
console.log('repo ajustado para 0.1.29');