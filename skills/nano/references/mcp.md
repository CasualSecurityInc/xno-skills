# xno-skills mcp

```
Usage: xno-skills mcp [options]

Start the MCP server or view configuration instructions

Options:
  -h, --help  display help for command

Configuration for popular AI agent harnesses:

Preferred (global install — avoids npx concurrency handshake failures):

  npm install -g xno-skills@6.4.0

1. Claude Desktop / Cursor / Roo Code (in config.json):
{
  "mcpServers": {
    "xno": {
      "command": "xno-skills",
      "args": ["mcp"]
    }
  }
}

2. Gemini CLI:
  gemini mcp add xno xno-skills mcp

3. Claude Code:
  claude mcp add xno xno-skills mcp

Fallback (if global install is not possible):

1. Claude Desktop / Cursor / Roo Code (in config.json):
{
  "mcpServers": {
    "xno": {
      "command": "npx",
      "args": ["-y", "xno-skills@6.4.0", "mcp"]
    }
  }
}

2. Gemini CLI:
  gemini mcp add xno npx -y xno-skills@6.4.0 mcp

3. Claude Code:
  claude mcp add xno npx -y xno-skills@6.4.0 mcp

If your MCP host starts servers with a minimal PATH, use the absolute path
printed by `command -v xno-skills` as "command" (JSON does not expand $(...)).
The host must also be able to find `node`.
If `xno-skills` is not found after a global install:
  export PATH="$(npm prefix -g)/bin:$PATH"

To run the MCP server directly in this terminal:
  xno-skills mcp        (if globally installed)
  npx -y xno-skills mcp (fallback)
```
