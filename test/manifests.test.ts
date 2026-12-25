import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';

const readJson = (file: string) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
const pkg = readJson('package.json');

describe('shipped MCP configs', () => {
  it('run our own package at the current version', () => {
    const servers = [
      readJson('.claude-plugin/marketplace.json').plugins[0].mcpServers['xno-mcp'],
      readJson('mcp.json').mcpServers['xno-mcp'],
    ];

    for (const server of servers) {
      expect(server.command).toBe('npx');
      expect(server.args).toEqual(['-y', `xno-skills@${pkg.version}`, 'mcp']);
    }
  });
});

describe('catalog manifests', () => {
  it('agree with package.json and point at files that exist', () => {
    const plugin = readJson('.cursor-plugin/plugin.json');
    const server = readJson('server.json');

    expect(plugin).toMatchObject({ name: pkg.name, version: pkg.version, license: 'MIT' });
    expect(existsSync(new URL(`../${plugin.logo}`, import.meta.url))).toBe(true);
    expect(server).toMatchObject({ name: pkg.mcpName, version: pkg.version });
    expect(server.packages[0]).toMatchObject({ identifier: pkg.name, version: pkg.version });
    expect(server.description.length).toBeLessThanOrEqual(100);
  });
});

describe('server card', () => {
  it('marks tools that publish irreversible blocks as destructive', () => {
    const tools: Array<{ name: string; annotations: { destructiveHint: boolean } }> =
      readJson('mcpb/server-card.json').tools;

    for (const name of ['wallet_send', 'wallet_change_rep', 'wallet_submit_block', 'payment_refund']) {
      expect(tools.find((tool) => tool.name === name)?.annotations.destructiveHint, name).toBe(true);
    }
  });
});
