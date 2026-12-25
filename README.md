# xno-skills

[![npm version](https://img.shields.io/npm/v/xno-skills.svg)](https://www.npmjs.com/package/xno-skills)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.0+-blue.svg)](https://www.typescriptlang.org/)

A CLI, MCP server, and AI skills for [Nano](https://nano.org/) (XNO). Built on top of [Open Wallet Standard (OWS)](https://github.com/open-wallet-standard/core) for secure key custody — OWS ships as a bundled dependency, so there is nothing extra to install.

![xno-skills CLI preview](assets/xno-skills-cli.png)

## For AI agents

One install gives you a wallet tool that needs no signing code. It works from the shell, over MCP, or as an agent skill.

```bash
npm install -g --allow-scripts=xno-skills xno-skills
npx -y skills add CasualSecurityInc/xno-skills -g -y --all
xno-skills diag --json
```

As an MCP server, without a global install:

```json
{ "mcpServers": { "xno-mcp": { "command": "npx", "args": ["-y", "xno-skills", "mcp"] } } }
```

What it does for you:

- **No key handling.** OWS holds the keys and signs; the agent never sees a seed or private key.
- **Whole wallet flow.** Create, receive (including the first block of a new account), send, and change representative, with block building, proof of work and publication included.
- **Proof of work handled.** Local when the machine is fast enough, otherwise remote with a local fallback.
- **Spending cap.** Sends above 1.0 XNO are refused unless you raise the limit.
- **Payments.** Create payment requests, check whether they were paid, and refund them.

## Design Overview

```text
CLI/MCP transaction command
        ↓
build unsigned Nano state block
        ↓
OWS signs the block hash
        ↓
choose work root + threshold
        ↓
local PoW, or remote work_generate → local fallback
        ↓
attach signature + work
        ↓
RPC process
```

xno-skills separates block construction, signing, proof of work, and publication. The CLI and MCP server use the same transaction code. The transaction code reads the account frontier and balance, builds the state block, and asks OWS to sign it without exposing wallet keys. It selects the Nano work root and threshold from the block subtype.

PoW runs locally through the `nano-core` work provider when recommended. Otherwise, xno-skills tries the configured `work_generate` endpoints and falls back to local generation if they fail. It then attaches the signature and work nonce and publishes the block with RPC `process`. Send and representative-change blocks use the send threshold. Receive and open blocks use the lower receive threshold. Open blocks use the account public key as their work root.

## Agent Skills

[![skills.sh](https://skills.sh/b/casualsecurityinc/xno-skills)](https://skills.sh/casualsecurityinc/xno-skills)

Built-in skill for Personal AI Agents (OpenClaw etc.) and humans with AI Coding Assistants (Claude Code, Cursor, etc.) alike:

```bash
npx skills add CasualSecurityInc/xno-skills -g
# or non-interactively, i.e. for agent use:
npx -y skills add CasualSecurityInc/xno-skills -g -y --all
```

### Claude Code

```
/plugin marketplace add CasualSecurityInc/xno-skills
/plugin install xno-skills@casual-security-inc
```

> [!IMPORTANT]
> If you installed skills from this repository before May 4, 2026, you have 11 individual `nano-*` skills that have been consolidated into a single `nano` skill. Remove the old ones first:
>
> ```bash
> npx skills remove nano-block-lattice-expert nano-check-balance nano-convert-units nano-create-wallet nano-generate-qr nano-mcp-wallet nano-request-payment nano-return-funds nano-sign-message nano-validate-address nano-verify-message -g -y
> ```
>
> Then reinstall as above.

Available skills:

- `nano`: Wallet ops, balance, send/receive, QR codes, address validation, unit conversion, payment requests, refunds, block-lattice protocol expertise, and more — all in one skill. Uses `xno-mcp` MCP tools first, falls back to `xno-skills` CLI.

No separate `ows` install is required. `xno-skills` ships `@open-wallet-standard/core` as a dependency and uses its local vault directly, so wallet listing, creation, and signing work out of the box.

The optional [Open Wallet Standard](https://github.com/open-wallet-standard/core) skill adds wallet lifecycle operations that `xno-skills` does not expose (import, rename, delete). Install it only if you need those:

```bash
npx skills add open-wallet-standard/core@ows
```

## CLI

### Installation

To install the CLI, AI agent skills, and wallet dependencies, run:

```bash
npm install -g --allow-scripts=xno-skills xno-skills && npx -y skills add CasualSecurityInc/xno-skills -g -y --all
xno-skills --help
```

If `xno-skills` is not found after a global install, npm's bin directory is not on your `PATH`:

```bash
export PATH="$(npm prefix -g)/bin:$PATH"
```

MCP hosts often start servers with a minimal `PATH`. In that case, paste the absolute path printed by `command -v xno-skills` as `"command"` in the configurations below. JSON does not expand `$(...)`, and the host must also be able to find `node`.

Config, payment requests, and transaction history are stored in `~/.xno-mcp` (override with `XNO_MCP_HOME`). Versions up to 6.2.2 stored them inside the installed package; upgrading with npm copies them out automatically. npm 12 runs that install script only when allowed, which `--allow-scripts=xno-skills` in the command above does.

New accounts delegate to Nano Foundation representative #4 unless you set `defaultRepresentative` in the config or pass `--representative` to `xno-skills receive`. Accounts opened with an earlier version keep their representative; use `xno-skills change-rep` to move them.

To upgrade an existing installation, rerun the same command. Reinstall the Nano skill and restart any MCP clients that use `xno-skills mcp` afterwards. Existing OWS wallet data stays in the local vault and needs no migration. Use a supported Node.js LTS release such as 22, 24, or 26.

#### Linux compatibility

The native proof-of-work binding ships separate builds for glibc and musl Linux:

| Distribution                           | Requirement                                        |
| :------------------------------------- | :------------------------------------------------- |
| Ubuntu 22.04+, Debian 12+, RHEL 9+     | glibc 2.34 or newer                                |
| Alpine, or any other musl-based distro | musl build, no glibc dependency                    |
| RHEL 8 / Rocky 8, Ubuntu 20.04         | use the musl build (Alpine, or a musl-based image) |

The package manager selects the right variant automatically. See
[nano-rspow's GLIBC_COMPAT.md](https://github.com/CasualSecurityInc/nano-rspow/blob/HEAD/GLIBC_COMPAT.md)
for the full support matrix and verification commands.

### Wallet Operations

| Command                                | Description                                 |
| -------------------------------------- | ------------------------------------------- |
| `wallet create --name <name> [--json]` | Create a Nano wallet in the local OWS vault |
| `wallets [options]`                    | List wallets that have Nano accounts        |
| `balance [options]`                    | Show balances and pending amounts           |
| `receive [options]`                    | Receive pending blocks                      |
| `send [options]`                       | Send Nano                                   |
| `change-rep [options]`                 | Submit a change representative block        |
| `submit-block [options]`               | Sign and submit a prepared block hex        |
| `history [options]`                    | Show transaction history                    |

#Run the packaged wallet creation acceptance check with `npm run test:wallet-create:docker`. It installs the candidate into a temporary image and runs the checks offline with a disposable vault. To select a Linux architecture, pass `-- --platform linux/amd64` or `-- --platform linux/arm64`.

## Utilities

| Command                             | Description                                                       |
| ----------------------------------- | ----------------------------------------------------------------- |
| `info [options]`                    | Discover the current state and representative of any Nano account |
| `convert [options] <amount> <from>` | Convert between XNO units                                         |
| `qr [options] <address>`            | Generate a QR code for a Nano address                             |
| `validate [options] <input>`        | Validate a Nano address or block hash                             |

### Cryptography & Signing

| Command                                            | Description                            |
| -------------------------------------------------- | -------------------------------------- |
| `sign [options] <message>`                         | Sign a NOMS message with a private key |
| `verify [options] <address> <message> <signature>` | Verify a NOMS message signature        |

### Advanced & RPC

| Command                | Description                                                                                           |
| ---------------------- | ----------------------------------------------------------------------------------------------------- |
| `rpc`                  | Query a Nano node RPC                                                                                 |
| `rpc probe-caps [url]` | Probe one or more comma-separated RPC URLs for JSON RPC, ledger-read, process, and remote PoW support |
| `block`                | Build unsigned Nano state blocks for manual/expert workflows                                          |

### System

| Command | Description                                                                                             |
| ------- | ------------------------------------------------------------------------------------------------------- |
| `diag`  | Show version, environment, effective RPC/work URLs, and local PoW recommendation without network probes |
| `mcp`   | Start the MCP server or view configuration instructions                                                 |

Batch independent balance and receivable reads with `balance --wallet A --wallet B`, `rpc account-balance <address1> <address2>`, or `rpc receivable <address1> <address2>`. The corresponding MCP tools accept `wallets` or `addresses` arrays.

All commands support `-j` / `--json` for machine-readable output.

Use `diag` for local configuration diagnostics. Use `rpc probe-caps <effective-work-url>` when you need live endpoint capability checks, including `work_generate` support.

Wallet lifecycle is managed by [OWS](https://github.com/open-wallet-standard/core), which `xno-skills` bundles as a dependency — **no separate `ows` install and no global `ows` executable are needed**. Listing, creating, and signing wallets all go through the bundled runtime against the local OWS vault.

`xno-skills` exposes wallet listing and creation directly (`wallet_list`, `wallet_create`, `xno-skills wallet create`). Import, rename, and delete are not exposed by `xno-skills`; use the optional OWS tooling for those — either the [OWS quick-start](https://openwallet.sh/#quickstart) for terminal usage, or the optional OWS agent skill:

```bash
npx skills add open-wallet-standard/core@ows
```

## MCP Server

The MCP server requires Node.js 20 or newer. Use a supported Node.js LTS release, such as 22, 24, or 26. It supports the 2026-07-28 protocol alongside legacy stdio clients.

The Nano wallet MCP server runs on your machine over stdio and uses your local OWS wallet. There is no hosted endpoint. Use the npm setup below and see [skill installation](#agent-skills) for the GitHub install command.

Exposes Nano wallet functions as tools for AI agents (Claude Desktop, Cursor, Codex, etc.). MCP resources (`xno-wallet://` URIs) are served but require client-side `resources/read` support — not yet available in OpenCode ([#15535](https://github.com/anomalyco/opencode/issues/15535)).

**Preferred** (global install — avoids `npx` concurrency handshake failures):

```bash
npm install -g --allow-scripts=xno-skills xno-skills
```

```json
{
  "mcpServers": {
    "nano": {
      "command": "xno-skills",
      "args": ["mcp"]
    }
  }
}
```

**Fallback** (if global install is not possible):

```json
{
  "mcpServers": {
    "nano": {
      "command": "npx",
      "args": ["-y", "-p", "xno-skills", "xno-mcp"]
    }
  }
}
```

### Client Setup Examples

<details>
<summary>Codex</summary>

```bash
# Preferred (after npm install -g xno-skills):
codex mcp add nano \
  -c sandbox_mode="danger-full-access" \
  -c 'sandbox_permissions=["network-access"]' \
  -- xno-skills mcp

# Fallback:
codex mcp add nano \
  -c sandbox_mode="danger-full-access" \
  -c 'sandbox_permissions=["network-access"]' \
  -- npx -y -p xno-skills xno-mcp
```

</details>

<details>
<summary>Claude Desktop (<code>claude_desktop_config.json</code>)</summary>

```json
{
  "mcpServers": {
    "nano": {
      "command": "xno-skills",
      "args": ["mcp"]
    }
  }
}
```

</details>

<details>
<summary>OpenCode (<code>~/.config/opencode/opencode.json</code>)</summary>

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "nano": {
      "type": "local",
      "command": ["xno-skills", "mcp"],
      "enabled": true,
    },
  },
}
```

</details>

<details>
<summary>Gemini CLI (<code>~/.gemini/settings.json</code>)</summary>

```json
{
  "mcpServers": {
    "nano": {
      "command": "xno-skills",
      "args": ["mcp"]
    }
  }
}
```

</details>

<details>
<summary>Antigravity (<code>~/.gemini/antigravity/mcp_config.json</code>)</summary>

```json
{
  "mcpServers": {
    "nano": {
      "command": "xno-skills",
      "args": ["mcp"]
    }
  }
}
```

</details>

<details>
<summary>VS Code (<code>.vscode/mcp.json</code>)</summary>

```json
{
  "servers": {
    "nano": {
      "type": "stdio",
      "command": "xno-skills",
      "args": ["mcp"]
    }
  }
}
```

</details>

## Library

For using `xno-skills` as a TypeScript library, see [LIBRARY.md](./LIBRARY.md).

## Security Notes

- **Never share your seed or private keys.** Anyone with access can fully control your wallet.
- **Store seeds securely.** Use hardware wallets or encrypted storage — never in plain text or version control.
- **Address validation.** Always validate addresses before sending. Nano addresses include checksums.
- **Unit precision.** Nano uses 30 decimal places. Always use string-based conversion to avoid floating-point errors.

## Development

```bash
npm install
npm test
npm run build
```

## Opt-in Codex wallet journey evaluation

This live evaluator makes ten real, owned transfers (five CLI and five MCP). It creates and retains the recipient wallets, places a local guard in front of the supplied Nano RPC, and writes raw Codex JSONL plus an independently checked report. Use only a dedicated source wallet whose balance meets the preflight requirements:

```bash
npm run eval:codex-wallet-journey -- --model <model> --source-wallet <name> --upstream-rpc <url> --out <private-output-dir>
```

For OpenCode’s Kilo Auto Free router, use the parallel command below. It runs `opencode run --format json --model kilo/kilo-auto/free` and requires the normal Kilo/OpenCode provider authentication or free-tier access:

```bash
npm run eval:opencode-wallet-journey -- --source-wallet <name> --upstream-rpc <url> --out <private-output-dir>
```

It is never part of CI or the release flow. The report deliberately makes no token-efficiency claim unless the captured Codex events provide an authoritative per-run token count.

For a manual, tool-by-tool routing check instead of the end-to-end journey, use [`test/user-journey-prompts.md`](test/user-journey-prompts.md): 29 prompts mapped one-to-one to the 29 MCP tools, run one at a time in a fresh agent session with the file withheld. It is also never part of CI.

## Releasing

See `RELEASING.md`.

## Similar Projects

- [marvinroger/nanocurrency-js](https://github.com/marvinroger/nanocurrency-js) — the long-standing, battle-tested JavaScript library for Nano keys, blocks and work. A good choice when you are building your own wallet logic
- [kilkelly/nano-currency-mcp-server](https://github.com/kilkelly/nano-currency-mcp-server) — MCP server for Nano with a simple per-transaction send limit
- [strawberry-labs/berrypay-cli](https://github.com/strawberry-labs/berrypay-cli) — Nano wallet CLI for AI agents with payment processing and auto-sweep

## License

MIT
