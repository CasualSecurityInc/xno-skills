#!/usr/bin/env node
/**
 * postinstall, best effort: versions up to 6.2.2 kept state inside the package
 * directory. Copy out whatever survives, either in place or in the old package
 * that npm has renamed to a hidden sibling and is about to delete.
 * Silent, and never fails the install.
 */
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

try {
  const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const parent = dirname(packageDir);
  // Only for installed copies: running `npm install` in a source checkout must not touch HOME.
  const installed = basename(parent) === 'node_modules';
  const retired = readdirSync(parent)
    .filter((name) => name.startsWith(`.${basename(packageDir)}-`))
    .map((name) => join(parent, name));
  // The package being replaced comes first: it holds the newest state.
  const sources = (installed ? [...retired, packageDir] : [])
    .flatMap((dir) => [join(dir, 'dist', 'esm', '.xno-mcp'), join(dir, 'dist', 'cjs', '.xno-mcp')])
    .filter((dir) => existsSync(dir));

  if (sources.length > 0) {
    const { migrateInstalledDirState } = await import('../dist/esm/state-store.js');
    const home = resolve(process.env.XNO_MCP_HOME?.trim() || join(homedir(), '.xno-mcp'));
    for (const source of sources) migrateInstalledDirState(source, home);
  }
} catch {
  // Nothing to do: the CLI tries the in-place directory again when it runs.
}
