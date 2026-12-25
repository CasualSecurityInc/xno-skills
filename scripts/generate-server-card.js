#!/usr/bin/env node
/**
 * Generate mcpb/server-card.json by introspecting the MCP tool definitions.
 * Run after the ESM build (needs dist/esm/mcp.js compiled output).
 */
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const mcpEntry = resolve(__dirname, '../bin/xno-mcp');
const outputPath = resolve(__dirname, '../mcpb/server-card.json');

if (!existsSync(mcpEntry)) {
  console.error('[generate-server-card] bin/xno-mcp not found. Run tsc first.');
  process.exit(1);
}

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The server loads its state directory on start; a build must not touch the real one.
const stateHome = mkdtempSync(join(tmpdir(), 'xno-build-'));
process.on('exit', () => rmSync(stateHome, { recursive: true, force: true }));

function requestToolList() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [mcpEntry], {
      env: { ...process.env, XNO_MCP_MOCK_OWS: 'true', XNO_MCP_HOME: stateHome },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let buffer = '';
    let initialized = false;
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error('Timeout waiting for tools/list response'));
    }, 15000);

    child.stdout.on('data', (d) => {
      buffer += d.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line);

          // tools/list response — we're done
          if (msg.result?.tools !== undefined) {
            clearTimeout(timeout);
            child.stdin.end();
            child.kill();
            resolve(msg.result.tools);
            return;
          }

          // initialize response — complete handshake, then query tools/list
          if (msg.id === 1 && !initialized) {
            initialized = true;
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
            setTimeout(() => {
              const toolsList = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
              child.stdin.write(toolsList + '\n');
            }, 200);
          }
        } catch {
          /* not JSON, ignore */
        }
      }
    });

    child.stderr.on('data', () => {
      // Suppress stderr noise during scan
    });

    // Start MCP handshake: send initialize, then await response
    const init = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'xno-server-card', version: '1.0.0' },
      },
    });
    child.stdin.write(init + '\n');
  });
}

const pkg = JSON.parse(readFileSync(resolve(__dirname, '../package.json'), 'utf-8'));

// Generate .claude-plugin/marketplace.json (no tool introspection needed)
const marketplaceDir = resolve(__dirname, '../.claude-plugin');
mkdirSync(marketplaceDir, { recursive: true });

// Every shipped config must name our own package: `npx <other-name>` would run
// whatever is registered on npm under that name, next to the user's wallets.
const mcpServerEntry = { command: 'npx', args: ['-y', `${pkg.name}@${pkg.version}`, 'mcp'] };

const marketplace = {
  $schema: 'https://json.schemastore.org/claude-code-marketplace.json',
  name: 'casual-security-inc',
  owner: {
    name: 'Casual Security Inc',
  },
  metadata: {
    description: 'Nano (XNO) cryptocurrency toolkit for AI agents',
    version: pkg.version,
  },
  plugins: [
    {
      name: pkg.name,
      description:
        'Nano (XNO) wallet operations, send/receive, balances, payment requests, QR codes, and protocol analysis — without handling private keys.',
      source: {
        source: 'github',
        repo: 'CasualSecurityInc/xno-skills',
      },
      version: pkg.version,
      license: 'MIT',
      category: 'crypto',
      keywords: ['nano', 'xno', 'cryptocurrency', 'wallet', 'mcp'],
      strict: false,
      mcpServers: {
        'xno-mcp': mcpServerEntry,
      },
    },
  ],
};

const marketplacePath = resolve(marketplaceDir, 'marketplace.json');
writeFileSync(marketplacePath, JSON.stringify(marketplace, null, 2));
console.log(`[generate-server-card] Wrote marketplace.json to ${marketplacePath}`);

let tools;
try {
  tools = await requestToolList();
} catch (err) {
  console.error('[generate-server-card] Failed to query tools:', err.message);
  process.exit(1);
}

const card = {
  serverInfo: {
    name: pkg.name,
    version: pkg.version,
  },
  authentication: {
    required: false,
    schemes: [],
  },
  tools,
  resources: [],
  prompts: [],
};

writeFileSync(outputPath, JSON.stringify(card, null, 2));
console.log(`[generate-server-card] Wrote ${tools.length} tools to ${outputPath}`);
