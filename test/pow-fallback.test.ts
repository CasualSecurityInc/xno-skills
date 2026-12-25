import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@openrai/nano-core/node', () => ({
  createNodePowEngine: vi.fn(),
  recommendLocalPow: () => false,
  WorkProvider: { local: () => ({}) },
  NanoClient: { initialize: () => ({ workProvider: { generate: vi.fn().mockResolvedValue('f'.repeat(16)) } }) },
}));
vi.mock('../src/rpc.js', () => ({
  nanoRpcCall: vi.fn().mockRejectedValue(new Error('HTTP 402 from https://work.example/api?key=secret')),
}));

const { createNanoRuntime } = await import('../src/nano-runtime.js');

describe('workGenerate', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('falls back to local when remote work fails, and says so without leaking keys', async () => {
    vi.stubEnv('XNO_FORCE_LOCAL_POW', 'false');
    const { readersFor } = createNanoRuntime({ getConfig: () => ({}), logScope: 'test' });

    const result = await readersFor().workGenerate!('0'.repeat(64), 'receive');

    expect(result).toMatchObject({ work: 'f'.repeat(16), source: 'local' });
    expect((result as { fallbackReason: string }).fallbackReason).toContain('HTTP 402');
    expect((result as { fallbackReason: string }).fallbackReason).not.toContain('secret');
  });
});
