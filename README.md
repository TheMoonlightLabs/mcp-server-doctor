# MCP-Doctor 🩺

> Zero-dependency diagnostic test runner, linter & CI health check for Model Context Protocol (MCP) servers.

MCP-Doctor diagnoses the #1 failure mode of MCP servers in Claude Desktop, Cursor, and agent harnesses: **silent stdio stream pollution**, handshake timeouts, malformed JSON-RPC messages, JSON Schema violations, token bloat cliff-edges, and dangerous permission escalations.

---

## 🎯 The Pain Point

When developing MCP servers or connecting them to Claude Desktop / Cursor:
1. **Stdout Pollution:** A stray `console.log()` or library banner prints plain text to `stdout`, corrupting the JSON-RPC stream. Claude Desktop simply fails with an opaque "connection closed" error.
2. **Schema Non-Conformance:** Missing `inputSchema.type: "object"` or malformed property types cause LLMs to fail during tool invocation.
3. **Context-Window Bloat:** Registering 10+ servers or verbose OpenAPI-converted schemas burns 10,000+ context tokens before the conversation even starts.
4. **Security Vulnerabilities:** Prompt injections and dangerous IAM/eval permissions hidden inside schema descriptions.

**MCP-Doctor** acts as your pre-flight check in local development and your automated gate in CI/CD.

---

## 🚀 Quickstart

Run directly without installation:

```bash
npx mcp-doctor -- <server_command> [args...]
```

### Examples

```bash
# Test a Node.js MCP server
npx mcp-doctor -- node build/index.js

# Test a Python FastMCP / uv server
npx mcp-doctor -- uv run python server.py

# Run in CI with JSON output and strict exit codes
npx mcp-doctor --strict --json -- node dist/index.js

# Audit your Claude Desktop or Cursor mcp.json config for token bloat
npx mcp-doctor check-config ~/Library/Application\ Support/Claude/claude_desktop_config.json
```

---

## 📊 What MCP-Doctor Diagnoses

| Category | Diagnostic Check | Severity if Failed |
| :--- | :--- | :--- |
| **Transport** | Detects non-JSON-RPC lines on `stdout` (e.g. `console.log`) | **CRITICAL** (Fatal to Claude/Cursor) |
| **Protocol** | Verifies JSON-RPC 2.0 handshake (`initialize` & `notifications/initialized`) | **CRITICAL** |
| **Schema** | Validates tool names & `inputSchema` conformity | **CRITICAL** |
| **Security** | Scans descriptions for prompt injection payloads, eval, IAM wildcards | **CRITICAL / HIGH** |
| **Token Bloat** | Measures context footprint per tool and flags bloat over 500 tokens | **WARNING** |
| **Performance** | Measures exact roundtrip latency for handshake & tool enumeration | **INFO** |

---

## 🛠️ GitHub Actions CI Example

```yaml
name: MCP Health Gate
on: [push, pull_request]

jobs:
  test-mcp:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci && npm run build
      - name: Run MCP-Doctor Gate
        run: npx mcp-doctor --strict -- node dist/index.js
```

---

## 📜 Interactive Web Playground

Try the interactive web diagnostics playground at:
**[https://themoonlightlabs.github.io/mcp-doctor/](https://themoonlightlabs.github.io/mcp-doctor/)**

---

## 📄 License
MIT © TheMoonlightLabs & @soren
