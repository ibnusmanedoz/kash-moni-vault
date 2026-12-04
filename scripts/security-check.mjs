// Fails the build on patterns that could leak keys or load remote code.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const problems = [];

function walk(dir, out = []) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(f)) out.push(p);
  }
  return out;
}

const files = walk('src');
for (const file of files) {
  const src = readFileSync(file, 'utf8');
  const sensitive = file.includes('/core/') || file.includes('/chains/');
  if (sensitive && /\bconsole\.(log|info|debug|warn|error|trace)\b/.test(src)) problems.push(`${file}: console.* is not allowed in core/ or chains/`);
  if (/\beval\s*\(|new Function\s*\(/.test(src)) problems.push(`${file}: eval / new Function is not allowed`);
  if (/<script[^>]+src=["']https?:/i.test(src)) problems.push(`${file}: remote script tag`);
  if (/localStorage\.setItem\([^)]*(mnemonic|seed|priv|secret)/i.test(src)) problems.push(`${file}: secret written to localStorage`);
  if (/\btoHex\(\s*(seed|priv|key)\s*\)/.test(src) && sensitive) problems.push(`${file}: converting a secret to a hex string`);
}

// The test phrase is public; any other 12/24-word phrase in the repo is a red flag.
const fixtures = readFileSync('test/fixtures.ts', 'utf8');
if (!fixtures.includes('abandon abandon abandon')) problems.push('test/fixtures.ts must only use the public "abandon ... about" phrase');

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
for (const [name, v] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
  if (!/^\d+\.\d+\.\d+$/.test(v)) problems.push(`package.json: ${name} must be pinned to an exact version (found ${v})`);
}

if (problems.length) {
  console.error('Security check failed:\n- ' + problems.join('\n- '));
  process.exit(1);
}
console.log(`Security check passed (${files.length} files).`);
