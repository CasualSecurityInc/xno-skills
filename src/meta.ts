import { createRequire } from 'node:module';
import { readFileSync, realpathSync } from 'node:fs';
import { basename, delimiter, dirname, resolve } from 'node:path';
import { redactUrlForLog } from './config.js';
import { version } from './version.js';

const require = createRequire(import.meta.url);

type InvocationMethod =
  'npm-global' | 'npm-local' | 'npx' | 'bun-global' | 'bunx' | 'pnpm-global' | 'pnpm-dlx' | 'source' | 'unknown';

export type EnvVarEntry = {
  name: string;
  defaultValue: string;
  effectiveValue: string | null;
  description: string;
};

export type SystemInfo = {
  xnoSkills: { version: string; path: string; invocation: string };
  ows: { version: string; path: string } | null;
  environment: {
    mockOws: boolean;
    nanoRpcUrl: string | undefined;
    nanoWorkUrl: string | undefined;
    xnoMcpHome: string | undefined;
    xnoLocalPowRecommended: string | undefined;
  };
  envVars: EnvVarEntry[];
  localPowRecommended: boolean;
  effectiveRpcUrls: string[];
  effectiveWorkUrls: string[];
  advisory?: string;
  pathAdvisory?: string;
};

export function getEffectiveLocalPowRecommended(fallback: () => boolean = () => false): boolean {
  const raw = process.env.XNO_FORCE_LOCAL_POW?.trim().toLowerCase();
  if (raw === '1' || raw === 'true') return true;
  if (raw === '0' || raw === 'false') return false;
  return fallback();
}

function detectInvocation(): InvocationMethod {
  let scriptPath = process.argv[1] || '';
  try {
    // A global bin is a symlink into lib/node_modules.
    scriptPath = realpathSync(scriptPath);
  } catch {
    /* keep the unresolved path */
  }
  const npmExecPath = process.env.npm_execpath || '';

  if (scriptPath.includes('_npx') || scriptPath.includes('.npm/_npx')) return 'npx';
  if (npmExecPath.includes('npx')) return 'npx';
  if (scriptPath.includes('.bun/bin') || scriptPath.includes('.bun/install')) return 'bun-global';
  if (scriptPath.includes('pnpm-store') || scriptPath.includes('.pnpm')) {
    return scriptPath.includes('_npx') ? 'pnpm-dlx' : 'pnpm-global';
  }
  if (scriptPath.includes('/lib/node_modules/')) return 'npm-global';
  if (scriptPath.includes('/node_modules/.bin/')) return 'npm-local';
  if (scriptPath.endsWith('.ts') || scriptPath.includes('/src/')) return 'source';
  return 'unknown';
}

function getOwsInfo(): { version: string; path: string } | null {
  try {
    const pkgPath = require.resolve('@open-wallet-standard/core/package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    return { version: pkg.version, path: dirname(pkgPath) };
  } catch {
    return null;
  }
}

function redactUrlList(value: string): string {
  return value.split(',').filter(Boolean).map(redactUrlForLog).join(',');
}

/** Warn when the running \`xno-skills\` command lives in a directory that is not on PATH. */
function getPathAdvisory(scriptPath: string): string | undefined {
  if (basename(scriptPath) !== 'xno-skills') return undefined;
  const binDir = dirname(scriptPath);
  // The repository's own bin/ shim is not an installed command.
  if (detectInvocation() === 'source' || basename(binDir) !== 'bin') return undefined;
  const onPath = (process.env.PATH ?? '').split(delimiter).some((entry) => entry && resolve(entry) === binDir);
  return onPath ? undefined : `${binDir} is not on PATH. Add it, or use the absolute path ${scriptPath}.`;
}

function getEnvVars(): EnvVarEntry[] {
  const entries: Array<Omit<EnvVarEntry, 'effectiveValue'> & { effectiveValue: string | undefined }> = [
    {
      name: 'XNO_MAX_SEND',
      defaultValue: '1.0',
      effectiveValue: process.env.XNO_MAX_SEND,
      description: 'Maximum XNO per send transaction',
    },
    {
      name: 'NANO_RPC_URL',
      defaultValue: '(public nodes)',
      effectiveValue: process.env.NANO_RPC_URL,
      description: 'Override primary Nano node RPC endpoint',
    },
    {
      name: 'NANO_WORK_URL',
      defaultValue: '(same as RPC URL)',
      effectiveValue: process.env.NANO_WORK_URL,
      description: 'Override remote proof-of-work endpoint',
    },
    {
      name: 'XNO_FORCE_LOCAL_POW',
      defaultValue: '(from nano-core recommendLocalPow())',
      effectiveValue: process.env.XNO_FORCE_LOCAL_POW,
      description: 'Force Local PoW recommendation true/false (overrides nano-core recommendation)',
    },
    {
      name: 'XNO_MCP_HOME',
      defaultValue: '~/.xno-mcp',
      effectiveValue: process.env.XNO_MCP_HOME,
      description: 'Directory for config, requests, and transaction state',
    },
    {
      name: 'XNO_MCP_MOCK_OWS',
      defaultValue: 'false',
      effectiveValue: process.env.XNO_MCP_MOCK_OWS,
      description: 'Use mock OWS wallet for dev/testing',
    },
    {
      name: 'XNO_MCP_CONFIG_PATH',
      defaultValue: '$XNO_MCP_HOME/config.json',
      effectiveValue: process.env.XNO_MCP_CONFIG_PATH,
      description: 'Override config.json path',
    },
    {
      name: 'XNO_MCP_REQUESTS_PATH',
      defaultValue: '$XNO_MCP_HOME/payments/',
      effectiveValue: process.env.XNO_MCP_REQUESTS_PATH,
      description: 'Override the directory holding one JSON file per payment request',
    },
    {
      name: 'XNO_MCP_TRANSACTIONS_PATH',
      defaultValue: '$XNO_MCP_HOME/transactions/',
      effectiveValue: process.env.XNO_MCP_TRANSACTIONS_PATH,
      description: 'Override the directory holding one JSON file per transaction',
    },
  ];
  return entries.map((entry) => {
    const value = entry.effectiveValue;
    if (value === undefined) return { ...entry, effectiveValue: null };
    return { ...entry, effectiveValue: entry.name.endsWith('_URL') ? redactUrlList(value) : value };
  });
}

export function getSystemInfo(overrides?: {
  localPowRecommended?: boolean;
  effectiveRpcUrls?: string[];
  effectiveWorkUrls?: string[];
}): SystemInfo {
  const scriptPath = process.argv[1] || 'unknown';
  const localPowRecommended = overrides?.localPowRecommended ?? false;
  const effectiveWorkUrls = overrides?.effectiveWorkUrls ?? [];

  return {
    xnoSkills: {
      version,
      path: scriptPath,
      invocation: detectInvocation(),
    },
    ows: getOwsInfo(),
    environment: {
      mockOws: process.env.XNO_MCP_MOCK_OWS === 'true',
      nanoRpcUrl: process.env.NANO_RPC_URL && redactUrlList(process.env.NANO_RPC_URL),
      nanoWorkUrl: process.env.NANO_WORK_URL && redactUrlList(process.env.NANO_WORK_URL),
      xnoMcpHome: process.env.XNO_MCP_HOME,
      xnoLocalPowRecommended: process.env.XNO_FORCE_LOCAL_POW,
    },
    envVars: getEnvVars(),
    localPowRecommended,
    effectiveRpcUrls: (overrides?.effectiveRpcUrls ?? []).map(redactUrlForLog),
    effectiveWorkUrls: effectiveWorkUrls.map(redactUrlForLog),
    advisory:
      !localPowRecommended && effectiveWorkUrls.length > 0
        ? `Run \`xno-skills rpc probe-caps ${redactUrlForLog(effectiveWorkUrls[0])}\` to verify remote PoW support.`
        : undefined,
    pathAdvisory: getPathAdvisory(scriptPath),
  };
}

export function formatSystemInfo(info: SystemInfo): string {
  const lines: string[] = [];
  lines.push(`xno-skills ${info.xnoSkills.version}`);
  lines.push(`  path:    ${info.xnoSkills.path}`);
  lines.push(`  invoked: ${info.xnoSkills.invocation}`);

  if (info.ows) {
    lines.push(`ows ${info.ows.version}`);
    lines.push(`  path: ${info.ows.path}`);
  } else {
    lines.push('ows: not found');
  }

  lines.push('environment:');
  lines.push(`  mockOws: ${info.environment.mockOws}`);
  if (info.environment.nanoRpcUrl) lines.push(`  NANO_RPC_URL: ${info.environment.nanoRpcUrl}`);
  if (info.environment.nanoWorkUrl) lines.push(`  NANO_WORK_URL: ${info.environment.nanoWorkUrl}`);
  if (info.environment.xnoMcpHome) lines.push(`  XNO_MCP_HOME: ${info.environment.xnoMcpHome}`);
  if (info.environment.xnoLocalPowRecommended)
    lines.push(`  XNO_FORCE_LOCAL_POW: ${info.environment.xnoLocalPowRecommended}`);

  lines.push('');
  lines.push(`Local PoW Recommended: ${info.localPowRecommended}`);
  lines.push(`Effective RPC URLs: ${info.effectiveRpcUrls.join(', ')}`);
  lines.push(`Effective Remote Work URLs: ${info.effectiveWorkUrls.join(', ')}`);

  if (info.advisory) {
    lines.push(`Advisory: ${info.advisory}`);
  }
  if (info.pathAdvisory) {
    lines.push(`Advisory: ${info.pathAdvisory}`);
  }

  lines.push('');
  lines.push('env vars:');
  for (const v of info.envVars) {
    const eff = v.effectiveValue ?? '(unset)';
    lines.push(`  ${v.name}`);
    lines.push(`    default:  ${v.defaultValue}`);
    lines.push(`    current:  ${eff}`);
    lines.push(`    ${v.description}`);
  }

  return lines.join('\n');
}
