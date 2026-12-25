import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';

// Keep every test run, including spawned CLI and MCP processes, out of the real home directory.
const stateHome = fs.mkdtempSync(path.join(os.tmpdir(), 'xno-test-state-'));
process.env.XNO_MCP_HOME = stateHome;

afterAll(() => fs.rmSync(stateHome, { recursive: true, force: true }));
