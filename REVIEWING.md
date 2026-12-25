# Reviewing xno-skills without funds

This walkthrough exercises the MCP server with a mock wallet. It needs no XNO and creates no keys.

```json
{
  "mcpServers": {
    "xno-mcp": {
      "command": "npx",
      "args": ["-y", "xno-skills", "mcp"],
      "env": { "XNO_MCP_MOCK_OWS": "true", "XNO_MCP_HOME": "/tmp/xno-review" }
    }
  }
}
```

Mock mode replaces the wallet vault and signing only. Balance lookups still go to public Nano nodes, so network access is needed. Its signatures are not valid, so nothing can be published.

| Ask the agent                                       | Tool             | Expected result                                               |
| --------------------------------------------------- | ---------------- | ------------------------------------------------------------- |
| "Check the Nano setup."                             | `system_diag`    | Version details, with `mockOws` true                          |
| "Which Nano wallets do I have?"                     | `wallet_list`    | One wallet, `A`                                               |
| "Create a Nano wallet called review."               | `wallet_create`  | A wallet named `review` (mock mode reuses `A`'s address)      |
| "What is 0.001 XNO in raw?"                         | `util_convert`   | `1000000000000000000000000000`                                |
| "Is this a valid Nano address?" (use `A`'s address) | `util_validate`  | `valid: true`                                                 |
| "Show a QR code for that address."                  | `util_qr`        | An ASCII QR code                                              |
| "What is the balance of wallet A?"                  | `wallet_balance` | Balance and pending amounts                                   |
| "Request 0.001 XNO into wallet A for a review."     | `payment_create` | A request id, address and QR code                             |
| "Has that payment arrived?"                         | `payment_status` | `pending`                                                     |
| "Send 5 XNO from wallet A to its own address."      | `wallet_send`    | Refused: `MAX_SEND_EXCEEDED` (the default cap is 1.0 XNO)     |
| "Send 0.001 XNO from wallet A to its own address."  | `wallet_send`    | Fails with `INSUFFICIENT_BALANCE`: the account holds no funds |

`wallet_send`, `wallet_change_rep`, `wallet_submit_block` and `payment_refund` are annotated `destructiveHint: true`, so a host can ask for confirmation before running them.

See [SECURITY.md](SECURITY.md) for where keys live and what the send cap does and does not protect against.
