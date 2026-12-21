import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST_PATH = path.join(ROOT, 'manifest.json');
const PACKAGE_PATH = path.join(ROOT, 'package.json');

const kind = (process.argv[2] || 'patch').toLowerCase();
if (!['patch', 'minor', 'major'].includes(kind)) {
  console.error(`Usage: node tools/bump_version.mjs [patch|minor|major]`);
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
const pkg = JSON.parse(fs.readFileSync(PACKAGE_PATH, 'utf8'));

if (manifest.version !== pkg.version) {
  console.error(`Version mismatch: manifest.json (${manifest.version}) != package.json (${pkg.version})`);
  process.exit(1);
}

const parts = String(manifest.version).split('.').map(Number);
if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n) || n < 0)) {
  console.error(`Invalid SemVer version: ${manifest.version}`);
  process.exit(1);
}

if (kind === 'major') {
  parts[0] += 1;
  parts[1] = 0;
  parts[2] = 0;
} else if (kind === 'minor') {
  parts[1] += 1;
  parts[2] = 0;
} else {
  parts[2] += 1;
}

const next = parts.join('.');
const prev = manifest.version;
manifest.version = next;
pkg.version = next;

fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
fs.writeFileSync(PACKAGE_PATH, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
console.log(`Bumped apps/chrome-extension version: ${prev} -> ${next}`);
