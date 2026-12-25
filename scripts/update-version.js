#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const packageJsonPath = resolve(__dirname, '../package.json');
const targetPath = resolve(__dirname, '../src/version.ts');

const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
const content = `// Auto-generated version file.\n// Keep this in sync by running "npm run build" (prebuild hook).\nexport const pkg = {\n  name: ${JSON.stringify(packageJson.name)},\n  version: ${JSON.stringify(packageJson.version)}\n} as const;\nexport const version = pkg.version;\n`;

const existing = readFileSync(targetPath, 'utf8');
if (existing !== content) {
  writeFileSync(targetPath, content, 'utf8');
}

// Keep the version-pinned references in sync with package.json.
// Only the "current release" markers are rewritten; plain `xno-skills`
// references are left alone so docs never hardcode a version.
const versionPin = (src) =>
  src
    .replace(
      /xno-skills@(?:latest|\d+\.\d+\.\d+)(?=\s+xno-mcp|["']?,\s*["']mcp["']|\s+mcp\b)/g,
      `xno-skills@${packageJson.version}`,
    )
    .replace(
      /(?<=npm install -g (?:--allow-scripts=xno-skills )?)xno-skills@(?:latest|\d+\.\d+\.\d+)/g,
      `xno-skills@${packageJson.version}`,
    );

for (const rel of ['skills/nano/SKILL.md', 'README.md', 'src/cli.ts']) {
  const filePath = resolve(__dirname, '..', rel);
  const src = readFileSync(filePath, 'utf8');
  const pinned = versionPin(src).replace(
    /(github\.com\/CasualSecurityInc\/xno-skills\/blob\/v)\d+\.\d+\.\d+(?=\/src\/nano-actions\.ts)/g,
    (_, prefix) => `${prefix}${packageJson.version}`,
  );
  if (src !== pinned) writeFileSync(filePath, pinned, 'utf8');
}
