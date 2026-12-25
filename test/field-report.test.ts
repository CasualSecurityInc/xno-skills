import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { executeReceive, type NanoReaders } from '../src/nano-actions.js';
import { getSystemInfo } from '../src/meta.js';
import { migrateInstalledDirState } from '../src/state-store.js';

vi.mock('../src/ows.js', () => ({
  getWalletProxy: vi.fn().mockResolvedValue({
    name: 'A',
    accounts: [
      {
        address: 'nano_3i1aq1cchnmbn9x5rsbap8b15akfh7wj7pwskuzi7ahz8oq6cobd99d4r3b7',
        chainId: 'nano',
        derivationPath: "m/44'/165'/0'/0/0",
      },
    ],
  }),
  signTransactionProxy: vi.fn().mockResolvedValue({ signature: '0'.repeat(128) }),
}));

const CHOSEN = 'nano_3hd4ezdgsp15iemx7h81in7xz5tpxi43b6b41zn3qmwiuypankocw3awes5k';
const EXISTING = 'nano_1natrium1o3z5519ifou7xii8crpxpk8y65qmkih8e8bpsjri651oza8imdd';

function readers(accountInfo: unknown): NanoReaders {
  return {
    accountInfo: vi.fn().mockResolvedValue(accountInfo),
    accountBalance: vi.fn(),
    receivable: vi.fn().mockResolvedValue([{ hash: '11'.repeat(32), amount: '1' }]),
    accountHistory: vi.fn(),
    workGenerate: vi.fn().mockResolvedValue({
      work: '0'.repeat(16),
      source: 'local',
      ms: 9,
      fallbackReason: 'remote work_generate failed: HTTP 402',
    }),
    process: vi.fn().mockResolvedValue({ hash: 'a'.repeat(64) }),
  };
}

describe('executeReceive representative and work metadata', () => {
  it('uses the chosen representative for an open block and reports the work', async () => {
    const mock = readers({ error: 'Account not found' });
    const result = await executeReceive('A', undefined, { config: {} }, mock, { representative: CHOSEN });

    expect(result.representative).toBe(CHOSEN);
    expect(vi.mocked(mock.process!).mock.calls[0][0].representative).toBe(CHOSEN);
    expect(result.received[0].work).toEqual({
      source: 'local',
      ms: 9,
      fallbackReason: 'remote work_generate failed: HTTP 402',
    });
  });

  it('keeps the existing representative on an opened account', async () => {
    const mock = readers({ frontier: 'b'.repeat(64), balance: '5', representative: EXISTING });
    const result = await executeReceive('A', undefined, { config: {} }, mock, { representative: CHOSEN });

    expect(result.representative).toBe(EXISTING);
  });
});

describe('diag env vars', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('reports unset values as null and redacts URL credentials', () => {
    vi.stubEnv('NANO_RPC_URL', 'https://user:secret@one.example/api?key=secret,https://two.example/?key=secret');
    vi.stubEnv('NANO_WORK_URL', undefined);

    const info = getSystemInfo({ effectiveRpcUrls: ['https://one.example/api?key=secret'] });

    expect(JSON.stringify(info)).not.toContain('secret');
    expect(info.envVars.find((v) => v.name === 'NANO_WORK_URL')?.effectiveValue).toBeNull();
  });
});

describe('migrateInstalledDirState', () => {
  it('copies old state once without overwriting or deleting', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xno-migrate-'));
    const from = path.join(root, 'old');
    const to = path.join(root, 'new');
    fs.mkdirSync(path.join(from, 'payments'), { recursive: true });
    fs.mkdirSync(to);
    fs.writeFileSync(path.join(from, 'config.json'), '{"maxSendXno":"9"}');
    fs.writeFileSync(path.join(from, 'payments', 'p1.json'), '{}');
    fs.writeFileSync(path.join(to, 'config.json'), '{"maxSendXno":"0.1"}');

    migrateInstalledDirState(from, to);

    expect(fs.readFileSync(path.join(to, 'config.json'), 'utf8')).toBe('{"maxSendXno":"0.1"}');
    expect(fs.existsSync(path.join(to, 'payments', 'p1.json'))).toBe(true);
    expect(fs.existsSync(path.join(from, 'config.json'))).toBe(true);
    expect(fs.existsSync(path.join(to, '.migrated-from-install-dir'))).toBe(true);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('stays silent when the copy fails', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xno-migrate-'));
    const from = path.join(root, 'old');
    const to = path.join(root, 'not-a-directory');
    fs.mkdirSync(from);
    fs.writeFileSync(path.join(from, 'config.json'), '{}');
    fs.writeFileSync(to, '');

    expect(() => migrateInstalledDirState(from, to)).not.toThrow();
    fs.rmSync(root, { recursive: true, force: true });
  });
});
