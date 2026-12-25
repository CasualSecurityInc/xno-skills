# Security Policy

## Reporting a Vulnerability

We take the security of this library seriously. If you discover a security vulnerability, please report it responsibly.

### How to Report

**Please do NOT report security vulnerabilities through public GitHub issues.**

Instead, please report them via one of the following methods:

1. **GitHub Security Advisories** (Preferred): Use the "Security" tab in this repository to privately report a vulnerability.

2. **Email**: Send details to security@casualsecurity.com with the subject line "[XNO Security] Vulnerability Report"

### What to Include

When reporting a vulnerability, please include:

- A description of the vulnerability
- Steps to reproduce the issue
- Potential impact
- Any suggested fixes or mitigations (optional)

### Response Timeline

- **Initial Response**: Within 48 hours
- **Status Update**: Within 7 days
- **Resolution**: We aim to resolve critical vulnerabilities within 30 days

### Disclosure Policy

We follow responsible disclosure:

1. Report received and acknowledged
2. Vulnerability investigated and confirmed
3. Fix developed and tested
4. Security advisory prepared
5. Patch released
6. Public disclosure (after patch is available)

## Security Considerations

### Where keys live

- The CLI and MCP server never handle seeds or private keys. [Open Wallet Standard](https://github.com/open-wallet-standard/core) (OWS) stores them in a local vault (`~/.ows`) and returns signatures.
- Wallets created by xno-skills have no passphrase. The vault is protected by file permissions only, so anything running as the same user, or reading a backup of the home directory, can use the keys.
- Treat these as hot wallets and keep balances small.
- The library also exports signing functions. If you call them, protecting the key you pass in is your responsibility.

### Limits on what an agent can do

- Each send is capped at 1.0 XNO by default (`XNO_MAX_SEND` or the `maxSendXno` setting). The cap applies per send, not in total.
- An agent with access to these tools, or to the config file, can change the setting and can send repeatedly. The cap guards against mistakes, not against a hostile agent.

### Network

- Balances, history and block publication go through public RPC nodes by default, which see the addresses you query. Set `NANO_RPC_URL` to use your own node.

### Updates

Security fixes are released as new versions. Watch the GitHub releases to be notified.

## Contact

For general security questions (non-vulnerability), open a GitHub discussion or issue.

For vulnerability reports, use the channels listed above.
