import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { createServer, type Server } from 'node:http';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_BIN_PATH = path.resolve(__dirname, '../bin/xno-skills');

function getText(result: unknown): string {
  return (((result as any).content as any[])[0] as any).text;
}

describe('MCP Server Integration', () => {
  let client: Client;
  let transport: StdioClientTransport;
  let rpcServer: Server;
  let rpcUrl: string;
  let processRequests = 0;
  const balanceBatchRequests: string[][] = [];
  const receivableBatchRequests: string[][] = [];
  let mockAccountInfo: any = { error: 'Account not found' };
  let mockReceivableBlocks: Record<string, { amount: string; source?: string }> = {};
  let mockProcessResponse: any = { error: 'Block work is less than threshold' };

  function mcpEnv(): NodeJS.ProcessEnv {
    return {
      ...process.env,
      XNO_MCP_MOCK_OWS: 'true',
      // Without this the server prefers local PoW and really solves the puzzle,
      // which costs ~5s per block and made the send/receive tests time out in CI.
      // Pointing work at the mock RPC keeps the remote-then-fallback path under
      // test, which is the path a configured work peer actually takes. The local
      // engine has its own coverage in test/pow.test.ts.
      XNO_FORCE_LOCAL_POW: '0',
      NANO_RPC_URL: rpcUrl,
      NANO_WORK_URL: rpcUrl,
    };
  }

  beforeAll(async () => {
    rpcServer = createServer((req, res) => {
      if (req.method !== 'POST') {
        res.writeHead(405).end();
        return;
      }

      let body = '';
      req.setEncoding('utf8');
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        const payload = JSON.parse(body || '{}');
        const action = payload.action;
        let response: unknown;

        if (action === 'version') {
          response = {
            rpc_version: '1',
            store_version: '26',
            protocol_version: '21',
            node_vendor: 'Nano V26.1',
            network: 'live',
          };
        } else if (action === 'block_count') {
          response = { count: '100', unchecked: '0', cemented: '90' };
        } else if (action === 'process') {
          processRequests++;
          response = mockProcessResponse;
        } else if (action === 'work_generate') {
          setTimeout(() => {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ work: 'f'.repeat(16) }));
          }, 50);
          return;
        } else if (action === 'account_history') {
          response = { history: [] };
        } else if (action === 'accounts_balances') {
          balanceBatchRequests.push(payload.accounts);
          response = {
            balances: Object.fromEntries(
              payload.accounts.map((account: string) => [account, { balance: '20', pending: '5' }]),
            ),
          };
        } else if (action === 'accounts_receivable') {
          receivableBatchRequests.push(payload.accounts);
          response = {
            blocks: Object.fromEntries(
              payload.accounts.map((account: string) => [account, { ['a'.repeat(64)]: { amount: '5' } }]),
            ),
          };
        } else if (action === 'account_balance') {
          response = { balance: '0', pending: '0' };
        } else if (action === 'account_info') {
          response = mockAccountInfo;
        } else if (action === 'receivable' || action === 'accounts_pending') {
          response = { blocks: mockReceivableBlocks };
        } else {
          response = { error: `unsupported action: ${action}` };
        }

        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(response));
      });
    });

    await new Promise<void>((resolve) => {
      rpcServer.listen(0, '127.0.0.1', resolve);
    });
    const address = rpcServer.address();
    if (!address || typeof address === 'string') throw new Error('failed to start RPC test server');
    rpcUrl = `http://127.0.0.1:${address.port}`;
  });

  it('should start and connect successfully (Handshake test)', async () => {
    const testClient = new Client({ name: 'startup-test', version: '1.0.0' }, { capabilities: {} });

    const testTransport = new StdioClientTransport({
      command: 'node',
      args: [MCP_BIN_PATH, 'mcp'],
      env: mcpEnv(),
    });

    // This is the core "it starts" check
    await expect(testClient.connect(testTransport)).resolves.not.toThrow();
    await testClient.close();
  }, 10000); // 10s timeout for startup

  beforeAll(async () => {
    client = new Client(
      { name: 'test-client', version: '1.0.0' },
      {
        versionNegotiation: { mode: { pin: '2026-07-28' } },
      },
    );

    transport = new StdioClientTransport({
      command: 'node',
      args: [MCP_BIN_PATH, 'mcp'],
      env: mcpEnv(),
    });

    await client.connect(transport);
  });

  afterAll(async () => {
    if (client) {
      await client.close();
    }
    if (rpcServer) {
      await new Promise<void>((resolve) => rpcServer.close(() => resolve()));
    }
  });

  it('tells the host how to start', () => {
    expect(client.getInstructions()).toContain('wallet_list');
  });

  it('should list all available tools', async () => {
    const result = await client.listTools();
    const toolNames = result.tools.map((t) => t.name);

    expect(toolNames).not.toContain('generate_wallet');
    expect(toolNames).not.toContain('derive_address');
    expect(toolNames).toContain('util_convert');
    expect(toolNames).toContain('util_validate');
    expect(toolNames).toContain('wallet_create');
    expect(toolNames).toContain('wallet_list');
    for (const name of ['wallet_balance', 'rpc_account_balance', 'rpc_receivable']) {
      expect(result.tools.find((tool) => tool.name === name)?.outputSchema).toMatchObject({ type: 'object' });
    }
    expect(toolNames).not.toContain('wallet_addresses');
    expect(toolNames).toContain('wallet_receive');
    expect(toolNames).toContain('wallet_send');
    expect(toolNames).toContain('config_get');
    expect(toolNames).toContain('config_set');
  });

  it('deduplicates wallet balance reads for names sharing an account', async () => {
    const created = await client.callTool({ name: 'wallet_create', arguments: { name: 'batch-test-wallet' } });
    expect(created.isError).not.toBe(true);
    const wallets = ['A', 'batch-test-wallet'];
    const result = await client.callTool({ name: 'wallet_balance', arguments: { wallets } });
    expect(result.isError).not.toBe(true);
    const data = JSON.parse((result.content as { text: string }[])[0].text);
    expect(data.map((item: { wallet: string }) => item.wallet)).toEqual(wallets);
    expect(result.structuredContent).toEqual({ wallets: data });
    expect(data[0].balanceRaw).toBe('20');
    expect(balanceBatchRequests.splice(0)).toEqual([[data[0].address]]);
  });

  it('uses one plural RPC per multi-account read', async () => {
    const addresses = [
      'nano_3i1aq1cchnmbn9x5rsbap8b15akfh7wj7pwskuzi7ahz8oq6cobd99d4r3b7',
      'nano_1pu7p5n3ghq1i1p4rhmek41f5add1uh34xpb94nkbxe8g4a6x1p69emk8y1d',
    ];
    const balances = await client.callTool({ name: 'rpc_account_balance', arguments: { addresses } });
    expect(balances.isError).not.toBe(true);
    const receivable = await client.callTool({ name: 'rpc_receivable', arguments: { addresses } });
    expect(receivable.isError).not.toBe(true);
    expect(balanceBatchRequests.splice(0)).toEqual([addresses]);
    expect(receivableBatchRequests.splice(0)).toEqual([addresses]);
    expect(JSON.parse((receivable.content as { text: string }[])[0].text)).toEqual(
      Object.fromEntries(addresses.map((address) => [address, [{ hash: 'a'.repeat(64), amount: '5' }]])),
    );
  });

  it('preserves single-account text and structured results and tool errors', async () => {
    const address = 'nano_3i1aq1cchnmbn9x5rsbap8b15akfh7wj7pwskuzi7ahz8oq6cobd99d4r3b7';
    const balance = await client.callTool({ name: 'rpc_account_balance', arguments: { address } });
    expect(balance.structuredContent).toEqual({ balance: '0', pending: '0' });
    expect(JSON.parse(getText(balance))).toEqual(balance.structuredContent);
    const receivable = await client.callTool({ name: 'rpc_receivable', arguments: { address } });
    expect(receivable.structuredContent).toEqual({ blocks: JSON.parse(getText(receivable)) });
    const error = await client.callTool({ name: 'rpc_account_balance', arguments: { address: 'invalid' } });
    expect(error.isError).toBe(true);
    expect(error.structuredContent).toMatchObject({ code: 'INTERNAL_ERROR', retriable: false });
  });

  it('should convert units via util_convert tool', async () => {
    const result = await client.callTool({
      name: 'util_convert',
      arguments: {
        amount: '1',
        from: 'xno',
        to: 'raw',
      },
    });

    expect(result.isError).toBeFalsy();
    expect(getText(result)).toBe('1000000000000000000000000000000');
  });

  it('should list wallets using OWS', async () => {
    const result = await client.callTool({ name: 'wallet_list', arguments: {} });
    expect(result.isError).toBeFalsy();
    const out = JSON.parse(getText(result));
    expect(out.some((p: any) => p.name === 'A')).toBe(true);
  });

  it('should validate an address via util_validate tool', async () => {
    const address = 'nano_1pu7p5n3ghq1i1p4rhmek41f5add1uh34xpb94nkbxe8g4a6x1p69emk8y1d';
    const result = await client.callTool({
      name: 'util_validate',
      arguments: { address },
    });

    expect(result.isError).toBeFalsy();
    const validation = JSON.parse(getText(result));
    expect(validation.valid).toBe(true);
  });

  it('should return error for invalid tool', async () => {
    try {
      await client.callTool({
        name: 'invalid_tool',
        arguments: {},
      });
    } catch (error: any) {
      expect(error).toBeDefined();
    }
  });

  it('should accept valid representative in config_set', async () => {
    const validRep = 'nano_3arg3asgtigae3xckabaaewkx3bzsh7nwz7jkmjos79ihyaxwphhm6qgjps4';
    const result = await client.callTool({
      name: 'config_set',
      arguments: { defaultRepresentative: validRep },
    });

    expect(result.isError).toBeFalsy();
    const config = JSON.parse(getText(result));
    expect(config.defaultRepresentative).toBe(validRep);
  });

  it('should create a payment request with explicit OWS wallet', async () => {
    const result = await client.callTool({
      name: 'payment_create',
      arguments: { walletName: 'A', amountXno: '0.01', reason: 'explicit wallet test' },
    });

    expect(result.isError).toBeFalsy();
    const out = JSON.parse(getText(result));
    expect(out.id).toBeDefined();
    expect(out.amountXno).toBe('0.01');
  });

  it('should list payment requests', async () => {
    const result = await client.callTool({
      name: 'payment_list',
      arguments: {},
    });

    expect(result.isError).toBeFalsy();
    const out = JSON.parse(getText(result));
    expect(out.items).toBeInstanceOf(Array);
    expect(out.items.length).toBeGreaterThanOrEqual(1);
    expect(out.items[0].id).toBeDefined();
    expect(out.total).toBeGreaterThanOrEqual(1);
  });

  it('should filter payment requests by status', async () => {
    const result = await client.callTool({
      name: 'payment_list',
      arguments: { status: 'pending' },
    });

    expect(result.isError).toBeFalsy();
    const out = JSON.parse(getText(result));
    for (const r of out.items) {
      expect(r.status).toBe('pending');
    }
  });

  it('should check payment request status', async () => {
    const createResult = await client.callTool({
      name: 'payment_create',
      arguments: { walletName: 'A', amountXno: '0.5', reason: 'status check test' },
    });
    const created = JSON.parse(getText(createResult));

    const result = await client.callTool({
      name: 'payment_status',
      arguments: { id: created.id },
    });

    expect(result.isError).toBeFalsy();
    const out = JSON.parse(getText(result));
    expect(out.id).toBe(created.id);
    expect(out.status).toBe('pending');
    expect(out.amountRaw).toBe('500000000000000000000000000000');
  });

  it('tracks payment source and refuses a substituted refund address', async () => {
    const source = 'nano_3arg3asgtigae3xckabaaewkx3bzsh7nwz7jkmjos79ihyaxwphhm6qgjps4';
    const wrong = 'nano_1pu7p5n3ghq1i1p4rhmek41f5add1uh34xpb94nkbxe8g4a6x1p69emk8y1d';
    const amountRaw = '500000000000000000000000000000';
    const sendHash = 'a'.repeat(64);
    const receiveHash = 'b'.repeat(64);
    const refundHash = 'c'.repeat(64);

    const createResult = await client.callTool({
      name: 'payment_create',
      arguments: { walletName: 'A', amountXno: '0.5', reason: 'refund provenance regression' },
    });
    const created = JSON.parse(getText(createResult));
    mockReceivableBlocks = { [sendHash]: { amount: amountRaw, source } };
    mockProcessResponse = { hash: receiveHash };

    const progress: number[] = [];
    const previousProcesses = processRequests;
    const receiveResult = await client.callTool(
      { name: 'payment_receive', arguments: { id: created.id } },
      {
        onprogress: (event) => {
          progress.push(event.progress);
        },
      },
    );
    expect(progress.slice(0, 4)).toEqual([1, 2, 3, 4]);
    expect(processRequests - previousProcesses).toBe(1);
    expect(receiveResult.isError).toBeFalsy();
    const received = JSON.parse(getText(receiveResult));
    expect(received.received[0].hash).toBe(receiveHash);
    expect(received.paymentRequest.status).toBe('received');
    expect(received.paymentRequest.receivedRaw).toBe(amountRaw);

    const statusResult = await client.callTool({ name: 'payment_status', arguments: { id: created.id } });
    const status = JSON.parse(getText(statusResult));
    expect(status.receivedBlocks).toEqual([{ sendHash, source, amountRaw, receiveHash }]);

    const dryRun = await client.callTool({ name: 'payment_refund', arguments: { id: created.id, execute: false } });
    expect(dryRun.isError).toBeFalsy();
    expect(JSON.parse(getText(dryRun)).candidates).toEqual([{ address: source, amountRaw, amountXno: '0.5' }]);

    const wrongRefund = await client.callTool({
      name: 'payment_refund',
      arguments: { id: created.id, execute: true, confirmAddress: wrong },
    });
    expect(wrongRefund.isError).toBeTruthy();
    expect(getText(wrongRefund)).toMatch(/does not match a recorded original source/i);

    mockReceivableBlocks = {};
    mockAccountInfo = { frontier: receiveHash, balance: amountRaw, representative: source, block_count: '1' };
    mockProcessResponse = { hash: refundHash };
    const refund = await client.callTool({
      name: 'payment_refund',
      arguments: { id: created.id, execute: true, confirmAddress: source },
    });
    expect(refund.isError).toBeFalsy();
    const refunded = JSON.parse(getText(refund));
    expect(refunded.paymentRequest.status).toBe('refunded');
    expect(refunded.paymentRequest.refundedRaw).toBe(amountRaw);

    const second = await client.callTool({ name: 'payment_refund', arguments: { id: created.id, execute: false } });
    expect(second.isError).toBeTruthy();
    expect(getText(second)).toMatch(/No refundable received funds/i);

    mockAccountInfo = { error: 'Account not found' };
    mockReceivableBlocks = {};
    mockProcessResponse = { error: 'Block work is less than threshold' };
  }, 60_000);

  it('should error for unknown payment request', async () => {
    const result = await client.callTool({
      name: 'payment_status',
      arguments: { id: 'nonexistent' },
    });

    expect(result.isError).toBeTruthy();
  });

  it('should return on-chain history for OWS wallet', async () => {
    const result = await client.callTool({
      name: 'wallet_history',
      arguments: { wallet: 'A' },
    });

    expect(result.isError).toBeFalsy();
    const out = JSON.parse(getText(result));
    expect(out.items).toBeInstanceOf(Array);
  });

  it('should set maxSendXno via config_set', async () => {
    const result = await client.callTool({
      name: 'config_set',
      arguments: { maxSendXno: '5.0' },
    });

    expect(result.isError).toBeFalsy();
    const config = JSON.parse(getText(result));
    expect(config.maxSendXno).toBe('5.0');
  });

  it('should set powTimeoutMs via config_set', async () => {
    const result = await client.callTool({
      name: 'config_set',
      arguments: { powTimeoutMs: 45000 },
    });

    expect(result.isError).toBeFalsy();
    const config = JSON.parse(getText(result));
    expect(config.powTimeoutMs).toBe(45000);
  });

  it('should show maxSendXno in config_get', async () => {
    const result = await client.callTool({
      name: 'config_get',
      arguments: {},
    });

    expect(result.isError).toBeFalsy();
    const config = JSON.parse(getText(result));
    expect(config.maxSendXno).toBe('5.0');
  });

  it('should embed max-send cap in wallet_send tool description', async () => {
    const result = await client.listTools();
    const sendTool = result.tools.find((t) => t.name === 'wallet_send');
    expect(sendTool).toBeDefined();
    expect(sendTool!.description).toContain('per-transaction limit');
  });

  it('should return health status via wallet_ows_health tool', async () => {
    const result = await client.callTool({
      name: 'wallet_ows_health',
      arguments: {},
    });

    expect(result.isError).toBeFalsy();
    const out = JSON.parse(getText(result));
    expect(out.status).toBe('Ready');
    expect(out.mode).toBe('Mock');
  });

  it('should probe RPC capabilities including work_generate', async () => {
    const result = await client.callTool({
      name: 'rpc_probe_caps',
      arguments: { rpcUrl, timeoutMs: 1000 },
    });

    expect(result.isError).toBeFalsy();
    const out = JSON.parse(getText(result));
    expect(out.url).toBe(rpcUrl);
    expect(out.reachable).toBe(true);
    expect(out.caps.jsonRpc).toBeDefined();
    expect(out.caps.jsonRpc.ok).toBe(true);
    expect(out.caps.version).toBeDefined();
    expect(out.caps.version.ok).toBe(true);
    expect(out.caps.blockCount).toBeDefined();
    expect(out.caps.blockCount.ok).toBe(true);
    expect(out.caps.processInvalid).toBeDefined();
    expect(typeof out.caps.processInvalid.ok).toBe('boolean');
    expect(typeof out.caps.processInvalid.status).toBe('string');
    expect(out.caps.workGenerate).toBeDefined();
    expect(typeof out.caps.workGenerate.ok).toBe('boolean');
    expect(typeof out.caps.workGenerate.latencyMs).toBe('number');
    expect(typeof out.caps.workGenerate.status).toBe('string');
  }, 15000);

  it('should generate a QR code for an address', async () => {
    const address = 'nano_1pu7p5n3ghq1i1p4rhmek41f5add1uh34xpb94nkbxe8g4a6x1p69emk8y1d';
    const result = await client.callTool({
      name: 'util_qr',
      arguments: { address },
    });

    expect(result.isError).toBeFalsy();
    const out = (result.content as any)[0].text;
    expect(out).toContain('▄');
  });

  it('should list resources (wallet-status template)', async () => {
    const result = await client.listResources();
    expect(result.resources).toBeInstanceOf(Array);
    const walletA = result.resources.find((r: any) => r.uri === 'xno-wallet://A');
    expect(walletA).toBeDefined();
    expect(walletA!.name).toBe('A');
  });

  it('should list resource templates', async () => {
    const result = await client.listResourceTemplates();
    const templateUris = result.resourceTemplates.map((t: any) => t.uriTemplate);
    expect(templateUris).toContain('xno-wallet://{name}');
    expect(templateUris).toContain('xno-wallet://{name}/account/{index}');
    expect(templateUris).toContain('xno-wallet://{name}/history');
  });

  it('should read xno-payment-requests://list resource', async () => {
    const result = await client.readResource({ uri: 'xno-payment-requests://list' });
    expect(result.contents).toBeInstanceOf(Array);
    expect(result.contents.length).toBeGreaterThan(0);
    const text = (result.contents[0] as any).text;
    const parsed = JSON.parse(text);
    expect(parsed).toBeInstanceOf(Array);
  });

  it('should read xno-wallet://A resource', async () => {
    const result = await client.readResource({ uri: 'xno-wallet://A' });
    expect(result.contents).toBeInstanceOf(Array);
    const parsed = JSON.parse((result.contents[0] as any).text);
    expect(parsed.wallet).toBe('A');
    expect(parsed.address).toBeDefined();
  });
});
