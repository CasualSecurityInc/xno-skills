#!/usr/bin/env node
/**
 * Generate CLI reference docs for each xno-skills subcommand.
 * Writes skills/nano/references/<subcommand>.md for every subcommand.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const refsDir = resolve(__dirname, '../skills/nano/references');
const cliPath = resolve(__dirname, '../bin/xno-skills');

// Running the CLI loads its state directory; a build must not touch the real one.
const stateHome = mkdtempSync(join(tmpdir(), 'xno-build-'));
process.env.XNO_MCP_HOME = stateHome;
process.on('exit', () => rmSync(stateHome, { recursive: true, force: true }));

function runHelp(args) {
  try {
    return execFileSync(process.execPath, [cliPath, ...args.split(' ').filter(Boolean), '--help'], {
      encoding: 'utf8',
      timeout: 10000,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
  } catch (e) {
    // Some subcommands may error on --help if they require positional args
    return e.stdout || e.stderr || '';
  }
}

// Discover top-level commands from --help
const topHelp = runHelp('');
const lines = topHelp.split('\n');

// Collect subcommands: we look for lines that start with 2+ spaces and have a word
// before options. This is fragile; better to use commander introspection.
// Actually, let's just hardcode the known subcommands based on the CLI source.
// We can discover them by reading src/cli.ts but that's complex.
// Simpler: known list from our CLI.

const subcommands = [
  'wallets',
  'balance',
  'receive',
  'send',
  'change-rep',
  'submit-block',
  'history',
  'info',
  'convert',
  'qr',
  'validate',
  'sign',
  'verify',
  'rpc account-balance',
  'rpc receivable',
  'rpc account-info',
  'rpc probe-caps',
  'block send',
  'block receive',
  'block change',
  'diag',
  'mcp',
];

if (!existsSync(refsDir)) mkdirSync(refsDir, { recursive: true });

// Formatting here rather than leaving it to a pre-commit hook: these files are
// rewritten on every build, so if the generator emitted unformatted markdown a
// hook would reformat it, the next build would revert it, and
// assert-clean-worktree --all (which preversion runs) would fail every release.
function format(markdown, parser) {
  try {
    return execFileSync(
      process.execPath,
      [resolve(__dirname, '../node_modules/prettier/bin/prettier.cjs'), '--parser', parser],
      { input: markdown, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'] },
    );
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      console.warn('[generate-cli-refs] prettier not installed, writing unformatted');
      return markdown;
    }
    throw error;
  }
}

for (const cmd of subcommands) {
  const help = runHelp(cmd);
  const filename = cmd.replace(/ /g, '_') + '.md';
  const content = format(
    `# xno-skills ${cmd}

\`\`\`
${help.trim()}
\`\`\`
`,
    'markdown',
  );
  writeFileSync(resolve(refsDir, filename), content);
  console.log(`[generate-cli-refs] Wrote ${filename}`);
}

console.log(`[generate-cli-refs] Done. ${subcommands.length} reference files in ${refsDir}`);
