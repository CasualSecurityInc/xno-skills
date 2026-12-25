import { McpServer, ResourceTemplate, type ServerContext } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { generateAsciiQr, generateSvgQr } from './qr.js';
import {
  rpcAccountBalance,
  rpcAccountsBalances,
  rpcAccountsFrontiers,
  rpcAccountInfo,
  rpcProbeCaps,
  rpcReceivable,
  rpcAccountsReceivable,
} from './rpc.js';
import { convertUnits, nanoToRaw, rawToNano } from './convert.js';
import { getSystemInfo, getEffectiveLocalPowRecommended } from './meta.js';
import { validateAddress } from './validate.js';
import { decodeNanoAddress } from './nano-address.js';
import { buildNanoStateBlockHex } from './state-block.js';
import { version } from './version.js';
import { NOMS, recommendLocalPow } from '@openrai/nano-core/node';
import {
  DEFAULT_TIMEOUT_MS,
  DEFAULT_REPRESENTATIVE,
  executeChange,
  executeReceive,
  executeSend,
  getNanoAddress,
  getNanoBalance,
  getNanoBalances,
  getNanoHistory,
  getNanoAccountInfo,
  isRpcError,
  createNanoWallet,
  listNanoWallets,
  signWalletMessage,
  submitPreparedBlock,
  toToolError,
  toToolSuccess,
  verifyNanoMessage,
} from './nano-actions.js';
import {
  generateId,
  loadConfig,
  listPaymentRequests,
  getPaymentRequest,
  putPaymentRequest,
  updatePaymentRequest,
  saveConfig,
  putTransactionRecord,
  listTransactions,
  type PaymentRequest,
  type TransactionRecord,
  type XnoConfig,
} from './state-store.js';
import { resolveEffectiveWorkUrls, resolveEffectiveRpcUrls, DEFAULT_RPC_URLS } from './config.js';
import { createNanoRuntime } from './nano-runtime.js';
import { listWalletsProxy } from './ows.js';
import {
  applyPaymentReceive,
  paymentMissingSourceRaw,
  paymentReceivedRaw,
  recordPaymentRefund,
  refundCandidates,
  selectPaymentReceiveHash,
} from './payment-state.js';

// ---------------------------------------------------------------------------
// Annotation helpers
// ---------------------------------------------------------------------------

const READONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const READONLY_EXTERNAL = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } as const;
/** Publishes an irreversible block, and calling it twice publishes twice. */
const IRREVERSIBLE = { ...DESTRUCTIVE, idempotentHint: false, openWorldHint: true } as const;

const SERVER_INSTRUCTIONS = [
  'Nano (XNO) wallet tools. Keys stay in the local OWS vault: never ask for, generate or handle seeds or private keys.',
  'Start with wallet_list to see existing wallets and system_diag to check the setup.',
  'Call wallet_create only when the user asks for a new wallet.',
  'Confirm the destination and amount with the user before wallet_send; sends cannot be reversed and are capped by XNO_MAX_SEND or the maxSendXno setting.',
  'Use payment_create and payment_status to request and verify incoming payments.',
  'Pending funds are not spendable until wallet_receive has run.',
].join('\n');

// ---------------------------------------------------------------------------
// Shared input schema fragments
// ---------------------------------------------------------------------------

const walletParam = z.string().describe('OWS wallet name');
const indexParam = z.number().default(0).describe('Account index (OWS only supports 0)');
const rpcUrlParam = z.string().optional().describe('Override RPC URL');
const jsonParam = z.boolean().default(false).describe('Output in JSON format');
const CHARACTER_LIMIT = 25_000;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

type McpState = {
  config: XnoConfig;
};

const state: McpState = {
  config: loadConfig(),
};

const DEFAULT_MAX_SEND_XNO = (() => {
  const env = process.env.XNO_MAX_SEND;
  if (env !== undefined && env.trim()) return env.trim();
  return '1.0';
})();

/**
 * Reload config from disk. The shared runtime invalidates its cached default client
 * when endpoint or timeout fields change.
 */
function requireFreshConfig(): XnoConfig {
  const fresh = loadConfig();
  state.config = fresh;
  return fresh;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const runtime = createNanoRuntime({ getConfig: requireFreshConfig, logScope: 'xno-mcp', cacheDefaultClient: true });
const getNanoClient = (explicitRpc?: string) => runtime.getNanoClient(explicitRpc);
const readersFor = (explicitRpc?: string) => runtime.readersFor(explicitRpc);

function persistConfig(): void {
  saveConfig(state.config);
}

// Transactions are append-only and each one is its own file, so concurrent
// stdio instances never contend on the same path.
function appendTransaction(record: TransactionRecord): void {
  putTransactionRecord(record);
}

function makeProgressReporter({ mcpReq }: ServerContext) {
  const progressToken = mcpReq._meta?.progressToken;
  if (progressToken === undefined) return undefined;
  return (progress: number, total: number, message: string) =>
    mcpReq.notify({
      method: 'notifications/progress',
      params: { progressToken, progress, total, message },
    });
}

function walletNameFromArgs(args: any): string {
  return String(args?.wallet ?? args?.name ?? args?.walletName ?? '');
}

function walletIndexFromArgs(args: any): number {
  const index = Number(args?.index ?? args?.accountIndex ?? 0);
  if (index !== 0) {
    throw new Error(`OWS wallets only support account index 0. Requested index: ${index}`);
  }
  return index;
}

async function checkOwsHealth() {
  try {
    const wallets = await listWalletsProxy();
    return {
      status: 'Ready',
      walletCount: wallets.length,
      mode: process.env.XNO_MCP_MOCK_OWS === 'true' ? 'Mock' : 'Native',
    };
  } catch (error: any) {
    return { status: 'Error', message: error.message, mode: 'Native' };
  }
}

function truncateResult(result: Record<string, unknown>): Record<string, unknown> {
  const json = JSON.stringify(result, null, 2);
  if (json.length <= CHARACTER_LIMIT) return result;
  const items = result.items as unknown[] | undefined;
  if (!items || items.length <= 1) return { ...result, truncated: true };
  const half = Math.max(1, Math.floor(items.length / 2));
  return {
    ...result,
    items: items.slice(0, half),
    truncated: true,
    truncation_message: `Response truncated from ${items.length} to ${half} items. Use offset parameter to see more.`,
  };
}

// ---------------------------------------------------------------------------
// Resources
// ---------------------------------------------------------------------------

const receivableBlock = z.object({ hash: z.string(), amount: z.string(), source: z.string().optional() });
const rawBalance = z.object({ balance: z.string(), pending: z.string() });
const walletBalance = z.object({
  address: z.string(),
  balanceRaw: z.string(),
  pendingRaw: z.string(),
  balanceXno: z.string(),
  pendingXno: z.string(),
  pendingBlocks: z.array(receivableBlock),
});

function createMcpServer() {
  const mcpServer = new McpServer(
    { name: 'xno-mcp', version },
    { capabilities: { tools: {}, resources: {} }, instructions: SERVER_INSTRUCTIONS },
  );
  mcpServer.registerResource(
    'payment-requests',
    'xno-payment-requests://list',
    {
      title: 'Nano Payment Requests List',
      description: 'List of all Nano payment requests tracked by xno-skills',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.toString(),
          mimeType: 'application/json',
          text: JSON.stringify(listPaymentRequests(), null, 2),
        },
      ],
    }),
  );

  mcpServer.registerResource(
    'wallet-status',
    new ResourceTemplate('xno-wallet://{name}', {
      list: async () => {
        const wallets = await listNanoWallets();
        return {
          resources: wallets.map((wallet) => ({
            uri: `xno-wallet://${wallet.name}`,
            name: wallet.name,
            title: `Nano wallet ${wallet.name}`,
            description: `Nano account summary for OWS wallet ${wallet.name}${wallet.id ? ` (${wallet.id})` : ''}`,
            mimeType: 'application/json',
          })),
        };
      },
    }),
    {
      title: 'OWS Nano Wallet Status',
      description: 'Status and balances for an OWS Nano wallet',
      mimeType: 'application/json',
    },
    async (uri, { name }) => {
      const wallet = String(name);
      const cfg = requireFreshConfig();
      const address = await getNanoAddress(wallet);
      const balance = await getNanoBalance(wallet, readersFor(), { config: cfg }, 0);
      return {
        contents: [
          {
            uri: uri.toString(),
            mimeType: 'application/json',
            text: JSON.stringify({ wallet, address, balance }, null, 2),
          },
        ],
      };
    },
  );

  mcpServer.registerResource(
    'wallet-account',
    new ResourceTemplate('xno-wallet://{name}/account/{index}', { list: undefined }),
    {
      title: 'OWS Nano Account Details',
      description: 'Details for an OWS Nano account',
      mimeType: 'application/json',
    },
    async (uri, { name, index: indexVar }) => {
      const wallet = String(name);
      const index = Number(indexVar);
      if (index !== 0) throw new Error(`OWS wallets only support account index 0. Requested index: ${index}`);
      const cfg = requireFreshConfig();
      const address = await getNanoAddress(wallet, index);
      const balance = await getNanoBalance(wallet, readersFor(), { config: cfg }, index);
      return {
        contents: [
          {
            uri: uri.toString(),
            mimeType: 'application/json',
            text: JSON.stringify({ wallet, index, address, balance }, null, 2),
          },
        ],
      };
    },
  );

  mcpServer.registerResource(
    'wallet-history',
    new ResourceTemplate('xno-wallet://{name}/history', { list: undefined }),
    {
      title: 'OWS Nano Wallet Transaction History',
      description: 'Transaction history for an OWS Nano wallet',
      mimeType: 'application/json',
    },
    async (uri, { name }) => {
      const wallet = String(name);
      const cfg = requireFreshConfig();
      const txs = await getNanoHistory(wallet, readersFor(), { config: cfg }, { count: 100 });
      return {
        contents: [
          {
            uri: uri.toString(),
            mimeType: 'application/json',
            text: JSON.stringify(txs, null, 2),
          },
        ],
      };
    },
  );

  // ---------------------------------------------------------------------------
  // Tools
  // ---------------------------------------------------------------------------

  // ── system ─────────────────────────────────────────────────────────────────

  mcpServer.registerTool(
    'system_diag',
    {
      title: 'System Diagnostics',
      description: 'Show version and environment metadata for xno-skills and OWS. Useful for troubleshooting.',
      inputSchema: {},
      annotations: READONLY,
    },
    async () => {
      const cfg = requireFreshConfig();
      let localPowRecommended = false;
      try {
        localPowRecommended = getEffectiveLocalPowRecommended(recommendLocalPow);
      } catch {}
      const effectiveWorkUrls = resolveEffectiveWorkUrls(cfg);
      return toToolSuccess(
        getSystemInfo({
          localPowRecommended,
          effectiveRpcUrls: resolveEffectiveRpcUrls(undefined, cfg),
          effectiveWorkUrls,
        }),
      );
    },
  );

  // ── config ─────────────────────────────────────────────────────────────────

  mcpServer.registerTool(
    'config_get',
    {
      title: 'Get Configuration',
      description: 'Read the current xno-mcp configuration including RPC URLs, timeouts, and spending limits.',
      inputSchema: {},
      annotations: READONLY,
    },
    async () => toToolSuccess(requireFreshConfig()),
  );

  mcpServer.registerTool(
    'config_set',
    {
      title: 'Set Configuration',
      description:
        'Update the xno-mcp configuration. Any provided fields overwrite existing values; omitted fields are preserved. Set a string field to "" or null to reset it to default; set a number field to null to reset it to default.',
      inputSchema: {
        rpcUrl: z.string().nullable().optional().describe('Primary Nano RPC endpoint URL (set to "" or null to reset)'),
        workUrl: z.string().nullable().optional().describe('Remote PoW endpoint URL (set to "" or null to reset)'),
        timeoutMs: z.number().nullable().optional().describe('Request timeout in milliseconds (default: 15000)'),
        powTimeoutMs: z
          .number()
          .nullable()
          .optional()
          .describe('Proof-of-work timeout in milliseconds (default: max(timeoutMs * 4, 30000))'),
        defaultRepresentative: z
          .string()
          .nullable()
          .optional()
          .describe('Default representative nano_ address for new accounts (set to "" or null to reset)'),
        maxSendXno: z
          .string()
          .nullable()
          .optional()
          .describe('Maximum XNO allowed per send transaction (default: 1.0, set to "" or null to reset)'),
      },
      annotations: WRITE,
    },
    async (args) => {
      function setField(key: keyof XnoConfig, value: unknown): void {
        if (value === undefined) return;
        if (value === null || value === '') {
          delete state.config[key];
        } else {
          (state.config as any)[key] = value;
        }
      }
      setField('rpcUrl', args.rpcUrl);
      setField('workUrl', args.workUrl);
      setField('timeoutMs', args.timeoutMs);
      setField('powTimeoutMs', args.powTimeoutMs);
      setField('defaultRepresentative', args.defaultRepresentative);
      setField('maxSendXno', args.maxSendXno);
      persistConfig();
      return toToolSuccess(state.config);
    },
  );

  // ── wallet ─────────────────────────────────────────────────────────────────

  mcpServer.registerTool(
    'wallet_create',
    {
      title: 'Create Nano Wallet',
      description:
        'Create a wallet in the local OWS vault. Call only when the user explicitly asks to create a wallet.',
      inputSchema: { name: z.string().describe('New wallet name') },
      annotations: WRITE,
    },
    async ({ name }) => {
      try {
        return toToolSuccess(await createNanoWallet(name));
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  mcpServer.registerTool(
    'wallet_list',
    {
      title: 'List Wallets',
      description: 'List all OWS wallets that have Nano accounts.',
      inputSchema: {},
      annotations: READONLY,
    },
    async () => toToolSuccess(await listNanoWallets()),
  );

  mcpServer.registerTool(
    'wallet_address',
    {
      title: 'Get Wallet Address',
      description: 'Show the Nano address for a specific OWS wallet and account index.',
      inputSchema: {
        wallet: walletParam,
        index: indexParam,
      },
      annotations: READONLY,
    },
    async (args) => toToolSuccess(await getNanoAddress(args.wallet, args.index)),
  );

  mcpServer.registerTool(
    'wallet_balance',
    {
      title: 'Get Wallet Balance',
      description: 'Show balances and pending blocks for OWS wallets. Prefer wallets for multiple names in one batch.',
      inputSchema: {
        wallet: walletParam.optional(),
        wallets: z.array(walletParam).min(1).optional().describe('Wallet names to query together'),
        index: indexParam,
        count: z.number().default(10).describe('Max pending blocks to return'),
        rpcUrl: rpcUrlParam,
      },
      outputSchema: z.union([
        walletBalance,
        z.object({ wallets: z.array(walletBalance.extend({ wallet: z.string() })) }),
      ]),
      annotations: READONLY_EXTERNAL,
    },
    async (args, extra) => {
      try {
        const cfg = requireFreshConfig();
        const ctx = {
          config: cfg,
          appendTransaction,
          reportProgress: makeProgressReporter(extra),
        };
        if (args.wallets && args.wallet === undefined) {
          const wallets = await getNanoBalances(args.wallets, readersFor(args.rpcUrl), ctx, args.index, args.count);
          return toToolSuccess(wallets, { wallets });
        }
        if (args.wallet === undefined || args.wallets) throw new Error('Provide exactly one of wallet or wallets');
        return toToolSuccess(await getNanoBalance(args.wallet, readersFor(args.rpcUrl), ctx, args.index, args.count));
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  mcpServer.registerTool(
    'wallet_receive',
    {
      title: 'Receive Pending Blocks',
      description:
        'Receive pending Nano blocks for an OWS wallet. Automatically handles open vs receive block creation, signs via OWS, generates PoW, and broadcasts.',
      inputSchema: {
        wallet: walletParam,
        index: indexParam,
        count: z.number().default(10).describe('Max receivable blocks to consider'),
        onlyHash: z.string().optional().describe('Receive only this specific send block hash'),
        representative: z
          .string()
          .optional()
          .describe('Representative for first-open account (defaults to configured default)'),
        rpcUrl: rpcUrlParam,
      },
      annotations: WRITE,
    },
    async (args, extra) => {
      try {
        const cfg = requireFreshConfig();
        const ctx = {
          config: cfg,
          appendTransaction,
          reportProgress: makeProgressReporter(extra),
        };
        return toToolSuccess(
          await executeReceive(args.wallet, args.rpcUrl, ctx, readersFor(args.rpcUrl), {
            index: args.index,
            count: args.count,
            onlyHash: args.onlyHash,
            representative: args.representative,
          }),
        );
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  mcpServer.registerTool(
    'wallet_send',
    {
      title: 'Send Nano',
      description:
        'Send Nano from an OWS wallet. Signs via OWS, generates PoW, and broadcasts. Gated by a configurable per-transaction limit.',
      inputSchema: {
        wallet: walletParam,
        index: indexParam,
        destination: z.string().describe('Destination Nano address (nano_...)'),
        amountXno: z.string().describe('Amount to send in XNO (e.g. "0.01")'),
        rpcUrl: rpcUrlParam,
      },
      annotations: IRREVERSIBLE,
    },
    async (args, extra) => {
      try {
        const cfg = requireFreshConfig();
        const ctx = {
          config: cfg,
          appendTransaction,
          reportProgress: makeProgressReporter(extra),
        };
        return toToolSuccess(
          await executeSend(args.wallet, args.rpcUrl, ctx, readersFor(args.rpcUrl), args.destination, args.amountXno, {
            index: args.index,
          }),
        );
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  mcpServer.registerTool(
    'wallet_change_rep',
    {
      title: 'Change Representative',
      description: 'Change the representative for an OWS wallet account. Signs via OWS, generates PoW, and broadcasts.',
      inputSchema: {
        wallet: walletParam,
        index: indexParam,
        representative: z.string().describe('New representative Nano address (nano_...)'),
        rpcUrl: rpcUrlParam,
      },
      annotations: IRREVERSIBLE,
    },
    async (args, extra) => {
      try {
        const cfg = requireFreshConfig();
        const ctx = {
          config: cfg,
          appendTransaction,
          reportProgress: makeProgressReporter(extra),
        };
        return toToolSuccess(
          await executeChange(args.wallet, args.rpcUrl, ctx, readersFor(args.rpcUrl), args.representative, {
            index: args.index,
          }),
        );
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  mcpServer.registerTool(
    'wallet_submit_block',
    {
      title: 'Submit Prepared Block',
      description:
        'Sign and submit a previously prepared unsigned Nano block hex using an OWS wallet. Useful for custom block workflows.',
      inputSchema: {
        wallet: walletParam,
        index: indexParam,
        txHex: z.string().describe('Unsigned block hex string'),
        subtype: z.enum(['send', 'receive', 'open', 'change']).describe('Block subtype'),
        rpcUrl: rpcUrlParam,
      },
      annotations: IRREVERSIBLE,
    },
    async (args, extra) => {
      try {
        const cfg = requireFreshConfig();
        const ctx = {
          config: cfg,
          appendTransaction,
          reportProgress: makeProgressReporter(extra),
        };
        return toToolSuccess(
          await submitPreparedBlock(args.wallet, args.rpcUrl, ctx, readersFor(args.rpcUrl), args.txHex, args.subtype, {
            index: args.index,
          }),
        );
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  mcpServer.registerTool(
    'wallet_info',
    {
      title: 'Get Account Info',
      description:
        'Discover the current state (balance, frontier, representative) of any Nano account by wallet name or explicit address.',
      inputSchema: {
        wallet: z.string().optional().describe('OWS wallet name (alternative to address)'),
        address: z.string().optional().describe('Nano address to inspect (alternative to wallet)'),
      },
      annotations: READONLY_EXTERNAL,
    },
    async (args) => {
      try {
        if (!args.wallet && !args.address) throw new Error("Either 'wallet' or 'address' must be provided");
        if (args.wallet && args.address) throw new Error("Cannot specify both 'wallet' and 'address'");
        const cfg = requireFreshConfig();
        return toToolSuccess(
          await getNanoAccountInfo({ wallet: args.wallet, address: args.address }, readersFor(), { config: cfg }),
        );
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  mcpServer.registerTool(
    'wallet_ows_health',
    {
      title: 'OWS Health Check',
      description: 'Check whether the OWS wallet daemon is reachable and responding correctly.',
      inputSchema: {},
      annotations: READONLY_EXTERNAL,
    },
    async () => toToolSuccess(await checkOwsHealth()),
  );

  mcpServer.registerTool(
    'wallet_history',
    {
      title: 'Get Transaction History',
      description: 'View the confirmed transaction history for an OWS wallet account.',
      inputSchema: {
        wallet: walletParam,
        index: z.number().optional().describe('Account index (defaults to 0)'),
        limit: z.number().int().min(1).max(100).default(20).describe('Max entries to return'),
        offset: z.number().int().min(0).default(0).describe('Number of entries to skip for pagination'),
      },
      annotations: READONLY_EXTERNAL,
    },
    async (args) => {
      try {
        const cfg = requireFreshConfig();
        const ctx = { config: cfg, appendTransaction };
        const all = await getNanoHistory(args.wallet, readersFor(), ctx, {
          index: args.index ?? 0,
          count: args.limit + args.offset,
        });
        const page = all.slice(args.offset, args.offset + args.limit);
        return toToolSuccess(
          truncateResult({
            items: page,
            total: all.length,
            offset: args.offset,
            has_more: all.length > args.offset + page.length,
            ...(all.length > args.offset + page.length ? { next_offset: args.offset + page.length } : {}),
          }),
        );
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  // ── payment ────────────────────────────────────────────────────────────────

  mcpServer.registerTool(
    'payment_create',
    {
      title: 'Create Payment Request',
      description: 'Create a tracked Nano payment request. Generates a QR code and returns a request ID for tracking.',
      inputSchema: {
        walletName: z.string().describe('OWS wallet name to receive funds'),
        accountIndex: z.number().default(0).describe('Account index (OWS only supports 0)'),
        amountXno: z.string().describe('Requested amount in XNO (e.g. "0.1")'),
        reason: z.string().describe('Description or reason for the payment request'),
      },
      annotations: WRITE,
    },
    async (args) => {
      try {
        const address = await getNanoAddress(args.walletName, args.accountIndex);
        const id = generateId();
        const requestRecord: PaymentRequest = {
          id,
          owsWalletId: args.walletName,
          accountIndex: args.accountIndex,
          address: address.address,
          amountRaw: nanoToRaw(args.amountXno),
          reason: args.reason,
          status: 'pending',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          receivedBlocks: [],
        };
        putPaymentRequest(requestRecord);
        const qr = await generateAsciiQr(address.address, args.amountXno);
        return toToolSuccess({ id, address: address.address, amountXno: args.amountXno, qr });
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  mcpServer.registerTool(
    'payment_list',
    {
      title: 'List Payment Requests',
      description: 'List tracked Nano payment requests, optionally filtered by wallet or status.',
      inputSchema: {
        walletName: z.string().optional().describe('Filter by wallet name'),
        status: z.string().optional().describe('Filter by status: pending, partial, funded, received'),
        limit: z.number().int().min(1).max(100).default(50).describe('Maximum results to return'),
        offset: z.number().int().min(0).default(0).describe('Number of results to skip for pagination'),
      },
      annotations: READONLY,
    },
    async (args) => {
      let list = listPaymentRequests();
      if (args.walletName) list = list.filter((r) => r.owsWalletId === args.walletName);
      if (args.status) list = list.filter((r) => r.status === args.status);
      const total = list.length;
      const page = list.slice(args.offset, args.offset + args.limit);
      return toToolSuccess(
        truncateResult({
          items: page,
          total,
          offset: args.offset,
          has_more: total > args.offset + page.length,
          ...(total > args.offset + page.length ? { next_offset: args.offset + page.length } : {}),
        }),
      );
    },
  );

  mcpServer.registerTool(
    'payment_status',
    {
      title: 'Get Payment Status',
      description: 'Check the status of a specific payment request by ID.',
      inputSchema: {
        id: z.string().describe('Payment request ID'),
      },
      annotations: READONLY,
    },
    async (args) => {
      const rec = getPaymentRequest(args.id);
      if (!rec) return toToolError(new Error('Not found'));
      return toToolSuccess(rec);
    },
  );

  mcpServer.registerTool(
    'payment_receive',
    {
      title: 'Receive Payment',
      description: 'Receive pending funds associated with a payment request. Updates the request status.',
      inputSchema: {
        id: z.string().describe('Payment request ID'),
        sendHash: z
          .string()
          .optional()
          .describe('Optional Nano send block hash to bind this receive when multiple receivables are pending'),
      },
      annotations: WRITE,
    },
    async (args, extra) => {
      try {
        const rec = getPaymentRequest(args.id);
        if (!rec) throw new Error('Not found');
        const cfg = requireFreshConfig();
        const readers = readersFor();
        const paymentAddress = await getNanoAddress(rec.owsWalletId, rec.accountIndex);
        const pending = await readers.receivable(paymentAddress.address, 10);
        const onlyHash = selectPaymentReceiveHash(pending, args.sendHash);
        const ctx = {
          config: cfg,
          appendTransaction,
          reportProgress: makeProgressReporter(extra),
        };
        const result = await executeReceive(rec.owsWalletId, undefined, ctx, readers, {
          index: rec.accountIndex,
          count: 10,
          ...(onlyHash ? { onlyHash } : {}),
        });
        // Re-read at write time: rec was fetched before the receive, so writing it
        // back directly would discard anything another instance wrote meanwhile.
        const updated = updatePaymentRequest(rec.id, (current) => applyPaymentReceive(current, result.received));
        const receivedRaw = paymentReceivedRaw(updated);
        return toToolSuccess({
          ...result,
          paymentRequest: {
            id: updated.id,
            status: updated.status,
            receivedRaw: receivedRaw.toString(),
            receivedXno: rawToNano(receivedRaw.toString()),
            remainingRaw:
              receivedRaw >= BigInt(updated.amountRaw) ? '0' : (BigInt(updated.amountRaw) - receivedRaw).toString(),
          },
        });
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  mcpServer.registerTool(
    'payment_refund',
    {
      title: 'Refund Payment',
      description:
        'Refund a payment request by sending received funds back to their recorded original source. Requires confirmation with execute: true.',
      inputSchema: {
        id: z.string().describe('Payment request ID'),
        execute: z.boolean().default(false).describe('Set to true to execute the refund (dry-run otherwise)'),
        confirmAddress: z
          .string()
          .optional()
          .describe('Destination address for the refund (must match a recorded original source)'),
      },
      annotations: DESTRUCTIVE,
    },
    async (args, extra) => {
      try {
        const rec = getPaymentRequest(args.id);
        if (!rec) throw new Error('Not found');
        const candidates = refundCandidates(rec);
        const missingSourceRaw = paymentMissingSourceRaw(rec);
        if (!args.execute) {
          if (!candidates.length)
            throw new Error(
              missingSourceRaw > 0n
                ? 'Received funds exist but their original source address is unavailable; refusing to guess a refund destination.'
                : 'No refundable received funds are recorded for this payment request. Call payment_receive after the payer sends funds.',
            );
          return toToolSuccess({
            id: rec.id,
            execute: false,
            status: rec.status,
            candidates,
            ...(missingSourceRaw > 0n
              ? {
                  missingSourceRaw: missingSourceRaw.toString(),
                  missingSourceXno: rawToNano(missingSourceRaw.toString()),
                }
              : {}),
          });
        }
        if (!args.confirmAddress) throw new Error('confirmAddress is required when execute is true.');
        const candidate = candidates.find((item) => item.address === args.confirmAddress);
        if (!candidate)
          throw new Error(
            'confirmAddress does not match a recorded original source with refundable funds. Refusing to send.',
          );
        const cfg = requireFreshConfig();
        const ctx = {
          config: cfg,
          appendTransaction,
          reportProgress: makeProgressReporter(extra),
        };
        const result = await executeSend(
          rec.owsWalletId,
          undefined,
          ctx,
          readersFor(),
          candidate.address,
          candidate.amountXno,
          { index: rec.accountIndex },
        );
        const updated = updatePaymentRequest(rec.id, (current) => {
          recordPaymentRefund(current, candidate.address, candidate.amountRaw, result.hash);
        });
        return toToolSuccess({
          ...result,
          paymentRequest: {
            id: updated.id,
            status: updated.status,
            refundedRaw: candidate.amountRaw,
            refundedXno: candidate.amountXno,
          },
        });
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  // ── util ───────────────────────────────────────────────────────────────────

  mcpServer.registerTool(
    'util_convert',
    {
      title: 'Convert Units',
      description: 'Convert between Nano units (raw, XNO).',
      inputSchema: {
        amount: z.string().describe('Value to convert (e.g. "1.5")'),
        from: z.string().describe('Source unit: raw or xno'),
        to: z.string().describe('Target unit: raw or xno'),
      },
      annotations: READONLY,
    },
    async (args) => {
      const result = convertUnits(args.amount, args.from, args.to);
      return { content: [{ type: 'text' as const, text: result }] };
    },
  );

  mcpServer.registerTool(
    'util_validate',
    {
      title: 'Validate Address',
      description: 'Validate a Nano address offline. Checks prefix, alphabet, and Blake2b-40 checksum.',
      inputSchema: {
        address: z.string().describe('Nano address to validate (nano_... or xrb_...)'),
      },
      annotations: READONLY,
    },
    async (args) => toToolSuccess(validateAddress(args.address)),
  );

  mcpServer.registerTool(
    'util_qr',
    {
      title: 'Generate QR Code',
      description: 'Generate an ASCII or SVG QR code for a Nano address, optionally with an amount.',
      inputSchema: {
        address: z.string().describe('Nano address to encode (nano_...)'),
        amountXno: z.string().optional().describe('Optional amount in XNO to embed in the QR URI'),
        format: z.enum(['ascii', 'svg']).default('ascii').describe('Output format: ascii or svg'),
      },
      annotations: READONLY_EXTERNAL,
    },
    async (args) => {
      if (args.format === 'svg')
        return { content: [{ type: 'text' as const, text: generateSvgQr(args.address, args.amountXno) }] };
      return { content: [{ type: 'text' as const, text: await generateAsciiQr(args.address, args.amountXno) }] };
    },
  );

  // ── rpc ────────────────────────────────────────────────────────────────────

  mcpServer.registerTool(
    'rpc_probe_caps',
    {
      title: 'Probe RPC Capabilities',
      description:
        'Probe Nano node RPC capabilities: JSON RPC, version, ledger-read, process, and remote PoW (work_generate) support.',
      inputSchema: {
        rpcUrl: z.string().optional().describe('RPC URL(s) to probe, comma-separated (defaults to configured URL)'),
        timeoutMs: z.number().optional().describe('Timeout per probe in milliseconds'),
      },
      annotations: READONLY_EXTERNAL,
    },
    async (args) => {
      try {
        const cfg = requireFreshConfig();
        const targetUrl = args.rpcUrl ?? (cfg.rpcUrl || process.env.NANO_RPC_URL || DEFAULT_RPC_URLS[0]);
        const client = getNanoClient(targetUrl);
        return toToolSuccess(
          await rpcProbeCaps(client, targetUrl, { timeoutMs: args.timeoutMs ?? cfg.timeoutMs ?? DEFAULT_TIMEOUT_MS }),
        );
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  mcpServer.registerTool(
    'rpc_account_balance',
    {
      title: 'Get Account Balance (RPC)',
      description: 'Fetch confirmed balances and pending amounts via RPC. Prefer addresses for multiple Nano accounts.',
      inputSchema: {
        address: z.string().optional().describe('Nano address to query'),
        addresses: z.array(z.string()).min(1).optional().describe('Nano addresses to query together'),
        rpcUrl: rpcUrlParam,
      },
      outputSchema: z.union([rawBalance, z.object({ balances: z.record(z.string(), rawBalance) })]),
      annotations: READONLY_EXTERNAL,
    },
    async (args) => {
      try {
        const cfg = requireFreshConfig();
        const client = getNanoClient(args.rpcUrl);
        const options = { timeoutMs: cfg.timeoutMs || DEFAULT_TIMEOUT_MS };
        if (args.addresses && args.address === undefined) {
          return toToolSuccess(await rpcAccountsBalances(client, [...new Set(args.addresses)], options));
        }
        if (args.address === undefined || args.addresses)
          throw new Error('Provide exactly one of address or addresses');
        return toToolSuccess(await rpcAccountBalance(client, args.address, options));
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  mcpServer.registerTool(
    'rpc_account_info',
    {
      title: 'Get Account Info (RPC)',
      description:
        'Fetch detailed account info including frontier hash, balance, representative, and block count via RPC.',
      inputSchema: {
        address: z.string().describe('Nano address to query'),
        rpcUrl: rpcUrlParam,
      },
      annotations: READONLY_EXTERNAL,
    },
    async (args) => {
      try {
        const cfg = requireFreshConfig();
        const client = getNanoClient(args.rpcUrl);
        return toToolSuccess(
          await rpcAccountInfo(client, args.address, { timeoutMs: cfg.timeoutMs || DEFAULT_TIMEOUT_MS }),
        );
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  mcpServer.registerTool(
    'rpc_receivable',
    {
      title: 'List Receivable (RPC)',
      description: 'List pending receivable blocks via RPC. Prefer addresses for multiple Nano accounts.',
      inputSchema: {
        address: z.string().optional().describe('Nano address to query'),
        addresses: z.array(z.string()).min(1).optional().describe('Nano addresses to query together'),
        count: z.number().default(10).describe('Max blocks to return'),
        rpcUrl: rpcUrlParam,
      },
      outputSchema: z.union([
        z.object({ blocks: z.array(receivableBlock) }),
        z.record(z.string(), z.array(receivableBlock)),
      ]),
      annotations: READONLY_EXTERNAL,
    },
    async (args) => {
      try {
        const cfg = requireFreshConfig();
        const client = getNanoClient(args.rpcUrl);
        const options = { timeoutMs: cfg.timeoutMs || DEFAULT_TIMEOUT_MS };
        if (args.addresses && args.address === undefined) {
          return toToolSuccess(await rpcAccountsReceivable(client, [...new Set(args.addresses)], args.count, options));
        }
        if (args.address === undefined || args.addresses)
          throw new Error('Provide exactly one of address or addresses');
        const blocks = await rpcReceivable(client, args.address, args.count, options);
        return toToolSuccess(blocks, { blocks });
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  // ── block ──────────────────────────────────────────────────────────────────

  mcpServer.registerTool(
    'block_send',
    {
      title: 'Build Send Block',
      description:
        'Build an unsigned send block hex for a manual/expert workflow. Does NOT sign, generate PoW, or broadcast.',
      inputSchema: {
        account: z.string().describe('Sender Nano address'),
        to: z.string().describe('Recipient Nano address'),
        amountXno: z.string().describe('Amount to send in XNO'),
        rpcUrl: rpcUrlParam,
      },
      annotations: READONLY_EXTERNAL,
    },
    async (args) => {
      try {
        const cfg = requireFreshConfig();
        const client = getNanoClient(args.rpcUrl);
        const senderPk = decodeNanoAddress(args.account).publicKey;
        const recipientPk = decodeNanoAddress(args.to).publicKey;
        const info = await rpcAccountInfo(client, args.account, { timeoutMs: cfg.timeoutMs || DEFAULT_TIMEOUT_MS });
        if (isRpcError(info)) throw new Error(`Account not opened: ${info.error}`);
        const currentBalance = BigInt(info.balance);
        const sendRaw = BigInt(nanoToRaw(args.amountXno));
        if (sendRaw <= 0n) throw new Error('Amount must be positive');
        if (sendRaw > currentBalance) throw new Error('Insufficient balance');
        const blockHex = buildNanoStateBlockHex({
          accountPublicKey: senderPk,
          previous: info.frontier,
          representativePublicKey: decodeNanoAddress(info.representative || DEFAULT_REPRESENTATIVE).publicKey,
          balanceRaw: (currentBalance - sendRaw).toString(),
          link: recipientPk,
        });
        return toToolSuccess({
          blockHex,
          account: args.account,
          to: args.to,
          amountRaw: sendRaw.toString(),
          previous: info.frontier,
        });
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  mcpServer.registerTool(
    'block_receive',
    {
      title: 'Build Receive Block',
      description:
        'Build an unsigned receive (or open) block hex for a manual/expert workflow. Does NOT sign, generate PoW, or broadcast.',
      inputSchema: {
        account: z.string().describe('Recipient Nano address'),
        hash: z.string().optional().describe('Hash of the pending send block to receive'),
        amountRaw: z.string().optional().describe('Amount in raw (required if hash is provided)'),
        rpcUrl: rpcUrlParam,
      },
      annotations: READONLY_EXTERNAL,
    },
    async (args) => {
      try {
        const cfg = requireFreshConfig();
        const client = getNanoClient(args.rpcUrl);
        let hash = args.hash;
        let amountRaw = args.amountRaw;
        if (!hash) {
          const pending = await rpcReceivable(client, args.account, 1, {
            timeoutMs: cfg.timeoutMs || DEFAULT_TIMEOUT_MS,
          });
          if (pending.length === 0) throw new Error('No receivable blocks found');
          hash = pending[0].hash;
          amountRaw = pending[0].amount;
        }
        if (!amountRaw) throw new Error('amountRaw is required if hash is provided');
        const info = await rpcAccountInfo(client, args.account, {
          timeoutMs: cfg.timeoutMs || DEFAULT_TIMEOUT_MS,
        }).catch(() => ({ error: 'Account not found' }) as any);
        const opened = !isRpcError(info);
        const previous = opened ? info.frontier : '0'.repeat(64);
        const currentBalance = opened ? BigInt(info.balance) : 0n;
        const blockHex = buildNanoStateBlockHex({
          accountPublicKey: decodeNanoAddress(args.account).publicKey,
          previous,
          representativePublicKey: decodeNanoAddress(
            opened ? info.representative || DEFAULT_REPRESENTATIVE : DEFAULT_REPRESENTATIVE,
          ).publicKey,
          balanceRaw: (currentBalance + BigInt(amountRaw)).toString(),
          link: hash,
        });
        return toToolSuccess({
          blockHex,
          account: args.account,
          sendBlockHash: hash,
          amountRaw,
          previous,
          subtype: opened ? 'receive' : 'open',
        });
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  mcpServer.registerTool(
    'block_change',
    {
      title: 'Build Change Block',
      description:
        'Build an unsigned change representative block hex for a manual/expert workflow. Does NOT sign, generate PoW, or broadcast.',
      inputSchema: {
        account: z.string().describe('Nano account address'),
        representative: z.string().describe('New representative Nano address'),
        rpcUrl: rpcUrlParam,
      },
      annotations: READONLY_EXTERNAL,
    },
    async (args) => {
      try {
        const cfg = requireFreshConfig();
        const client = getNanoClient(args.rpcUrl);
        const rep = validateAddress(args.representative);
        if (!rep.valid || !rep.publicKey) throw new Error(`Invalid representative address: ${rep.error}`);
        const info = await rpcAccountInfo(client, args.account, { timeoutMs: cfg.timeoutMs || DEFAULT_TIMEOUT_MS });
        if (isRpcError(info)) throw new Error(`Account not opened: ${info.error}`);
        const blockHex = buildNanoStateBlockHex({
          accountPublicKey: decodeNanoAddress(args.account).publicKey,
          previous: info.frontier,
          representativePublicKey: rep.publicKey,
          balanceRaw: info.balance,
          link: '0'.repeat(64),
        });
        return toToolSuccess({
          blockHex,
          account: args.account,
          representative: args.representative,
          previous: info.frontier,
        });
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  return mcpServer;
}

export async function runMcpServer() {
  process.stderr.write(`[xno-mcp] Starting v${version}...\n`);
  const handle = serveStdio(createMcpServer, {
    legacy: 'serve',
    onerror: (error) => process.stderr.write(`[xno-mcp] ${error.message}\n`),
  });
  const shutdown = async () => {
    try {
      await handle.close();
    } finally {
      process.exit(0);
    }
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
