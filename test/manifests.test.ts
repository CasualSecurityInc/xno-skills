import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const readJson = (file: string) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
const pkg = readJson('package.json');

describe('shipped MCP configs', () => {
  it('run our own package at the current version', () => {
    const servers = [readJson('.claude-plugin/marketplace.json').plugins[0].mcpServers['xno-mcp']];

    for (const server of servers) {
      expect(server.command).toBe('npx');
      expect(server.args).toEqual(['-y', `xno-skills@${pkg.version}`, 'mcp']);
    }
  });
});
