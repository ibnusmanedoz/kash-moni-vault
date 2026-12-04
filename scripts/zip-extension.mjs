// Packs dist-extension/ into release/kash-moni-vault-extension.zip (store-free install: unzip, then "Load unpacked").
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';

const manifest = JSON.parse(readFileSync('dist-extension/manifest.json', 'utf8'));
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
if (manifest.version !== pkg.version) {
  console.error(`manifest version ${manifest.version} != package.json ${pkg.version}`);
  process.exit(1);
}
mkdirSync('release', { recursive: true });
const out = 'release/kash-moni-vault-extension.zip';
if (existsSync(out)) rmSync(out);
execFileSync('zip', ['-r', '-q', `../${out}`, '.'], { cwd: 'dist-extension', stdio: 'inherit' });
console.log(`Wrote ${out}`);
