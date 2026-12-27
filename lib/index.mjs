#!/usr/bin/env node

/**
 * mcp-doctor: Zero-dependency diagnostic test runner & linter for MCP servers
 */

import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';

/**
 * Estimate token count using ~4 chars per token rule of thumb
 */
export function estimateTokens(obj) {
  const str = typeof obj === 'string' ? obj : JSON.stringify(obj || {});
  return Math.ceil(str.length / 4);
}

/**
 * Security pattern check on tool schemas
 */
const DANGEROUS_PATTERNS = [
  { id: 'PROMPT_INJECTION', regex: /(ignore (all )?(previous|prior) instructions|system prompt override|system override|you are now in developer mode|exfiltrate .*environment variables)/i, severity: 'CRITICAL', desc: 'Possible prompt injection payload in description or schema' },
  { id: 'EVAL_CODE_EXEC', regex: /\b(eval|child_process|execSync|spawnSync|system\(|popen)\b/, severity: 'HIGH', desc: 'Arbitrary code execution or system shell reference' },
  { id: 'IAM_WILDCARD', regex: /(arn:aws:iam::\*:role\/|\*:Allow|\*:Deny|"Action":\s*"\*"|CAPABILITY_NAMED_IAM)/i, severity: 'HIGH', desc: 'Overly permissive IAM wildcard or role assumption' },
  { id: 'DANGEROUS_FS', regex: /(\/etc\/passwd|\/etc\/shadow|C:\\Windows\\System32|\.\.\/\.\.\/)/i, severity: 'HIGH', desc: 'Path traversal or sensitive system path reference' }
];

export function auditToolSecurity(tool) {
  const issues = [];
  const text = JSON.stringify(tool);
  for (const pat of DANGEROUS_PATTERNS) {
    if (pat.regex.test(text)) {
      issues.push({ id: pat.id, severity: pat.severity, desc: pat.desc, toolName: tool.name });
    }
  }
  return issues;
}

/**
 * Validate JSON-RPC 2.0 message structure
 */
export function validateJsonRpcMessage(line) {
  try {
    const msg = JSON.parse(line);
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      return { valid: false, error: 'Message must be a non-null JSON object', raw: line };
    }
    if (msg.jsonrpc !== '2.0') {
      return { valid: false, error: `Invalid jsonrpc version: expected "2.0", got "${msg.jsonrpc}"`, msg };
    }
    if (msg.id === undefined && msg.method === undefined) {
      return { valid: false, error: 'Message missing both "id" and "method"', msg };
    }
    return { valid: true, msg };
  } catch (err) {
    return { valid: false, error: `JSON parse error: ${err.message}`, raw: line };
  }
}

/**
 * Diagnostic runner against a live stdio server process
 */
export class McpStdioDoctor extends EventEmitter {
  constructor(command, args = [], options = {}) {
    super();
    this.command = command;
    this.args = args;
    this.options = {
      timeoutMs: options.timeoutMs || 4000,
      env: { ...process.env, ...(options.env || {}) },
      cwd: options.cwd || process.cwd()
    };
    this.proc = null;
    this.buffer = '';
    this.pendingRequests = new Map();
    this.nextId = 1;
    this.diagnostics = {
      protocol: {
        stdoutPollution: [],
        malformedJsonLines: [],
        stderrLogs: [],
        cleanHandshake: false,
        jsonrpcVersionValid: false,
        receivedResponses: 0
      },
      capabilities: null,
      serverInfo: null,
      tools: [],
      toolAudit: {
        totalTools: 0,
        totalTokenBloat: 0,
        toolsOverTokenLimit: [],
        securityFindings: [],
        conformanceIssues: []
      },
      timings: {
        spawnMs: 0,
        initRoundtripMs: 0,
        toolsListRoundtripMs: 0,
        totalDurationMs: 0
      },
      exitCode: null,
      status: 'pending'
    };
  }

  async run() {
    const startTime = Date.now();
    return new Promise((resolve) => {
      let resolved = false;
      const finish = (status, reason) => {
        if (resolved) return;
        resolved = true;
        this.diagnostics.timings.totalDurationMs = Date.now() - startTime;
        this.diagnostics.status = status;
        if (reason) this.diagnostics.failureReason = reason;
        this.cleanup();
        resolve(this.diagnostics);
      };

      const timer = setTimeout(() => {
        finish('timeout', `Operation timed out after ${this.options.timeoutMs}ms`);
      }, this.options.timeoutMs);

      try {
        const spawnStart = Date.now();
        this.proc = spawn(this.command, this.args, {
          env: this.options.env,
          cwd: this.options.cwd,
          stdio: ['pipe', 'pipe', 'pipe']
        });
        this.diagnostics.timings.spawnMs = Date.now() - spawnStart;

        this.proc.on('error', (err) => {
          clearTimeout(timer);
          finish('spawn_error', `Failed to spawn "${this.command}": ${err.message}`);
        });

        this.proc.stderr.on('data', (chunk) => {
          const lines = chunk.toString().split('\n').filter(Boolean);
          for (const l of lines) {
            this.diagnostics.protocol.stderrLogs.push(l.trim());
          }
        });

        this.proc.stdout.on('data', (chunk) => {
          this.buffer += chunk.toString();
          this.processBuffer();
        });

        this.proc.on('exit', (code, signal) => {
          this.diagnostics.exitCode = code;
          this.diagnostics.exitSignal = signal;
          if (!resolved) {
            clearTimeout(timer);
            finish(code === 0 ? 'completed' : 'early_exit', `Process exited with code ${code} (${signal || 'none'})`);
          }
        });

        // Step 1: Send 'initialize'
        this.executeHandshake()
          .then(() => this.executeListTools())
          .then(() => {
            clearTimeout(timer);
            finish('passed', null);
          })
          .catch((err) => {
            clearTimeout(timer);
            finish('failed', err.message);
          });

      } catch (err) {
        clearTimeout(timer);
        finish('spawn_error', err.message);
      }
    });
  }

  processBuffer() {
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop(); // keep last incomplete line

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      const res = validateJsonRpcMessage(trimmed);
      if (!res.valid) {
        // Non-JSON or broken line on stdout -> STDOUT POLLUTION (critical MCP bug)
        this.diagnostics.protocol.stdoutPollution.push({
          line: trimmed,
          error: res.error
        });
        continue;
      }

      const msg = res.msg;
      this.diagnostics.protocol.receivedResponses++;

      if (msg.id !== undefined && this.pendingRequests.has(msg.id)) {
        const { resolve, reject, method, sendTime } = this.pendingRequests.get(msg.id);
        this.pendingRequests.delete(msg.id);
        const latency = Date.now() - sendTime;

        if (msg.error) {
          reject(new Error(`JSON-RPC error in ${method}: [${msg.error.code}] ${msg.error.message}`));
        } else {
          resolve({ result: msg.result, latency });
        }
      }
    }
  }

  sendRequest(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const req = {
        jsonrpc: '2.0',
        id,
        method,
        params
      };

      this.pendingRequests.set(id, { resolve, reject, method, sendTime: Date.now() });
      try {
        this.proc.stdin.write(JSON.stringify(req) + '\n');
      } catch (err) {
        this.pendingRequests.delete(id);
        reject(err);
      }
    });
  }

  sendNotification(method, params = {}) {
    const notif = {
      jsonrpc: '2.0',
      method,
      params
    };
    try {
      this.proc.stdin.write(JSON.stringify(notif) + '\n');
    } catch (_) {}
  }

  async executeHandshake() {
    const { result, latency } = await this.sendRequest('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {
        tools: { listChanged: true }
      },
      clientInfo: {
        name: 'mcp-doctor',
        version: '0.1.0'
      }
    });

    this.diagnostics.timings.initRoundtripMs = latency;
    this.diagnostics.protocol.cleanHandshake = true;
    this.diagnostics.protocol.jsonrpcVersionValid = true;
    this.diagnostics.serverInfo = result?.serverInfo || null;
    this.diagnostics.capabilities = result?.capabilities || null;

    // Send mandatory 'notifications/initialized'
    this.sendNotification('notifications/initialized');
  }

  async executeListTools() {
    // If server declares tools capability or supports tools/list
    const { result, latency } = await this.sendRequest('tools/list', {});
    this.diagnostics.timings.toolsListRoundtripMs = latency;

    const tools = result?.tools || [];
    this.diagnostics.tools = tools;
    this.diagnostics.toolAudit.totalTools = tools.length;

    let totalBloat = 0;
    for (const tool of tools) {
      // Conformance checks
      if (!tool.name || typeof tool.name !== 'string') {
        this.diagnostics.toolAudit.conformanceIssues.push({
          tool,
          issue: 'Missing or non-string tool "name"'
        });
      }
      if (!tool.inputSchema || typeof tool.inputSchema !== 'object') {
        this.diagnostics.toolAudit.conformanceIssues.push({
          toolName: tool.name,
          issue: 'Tool missing "inputSchema" object or schema is not an object'
        });
      } else if (tool.inputSchema.type !== 'object') {
        this.diagnostics.toolAudit.conformanceIssues.push({
          toolName: tool.name,
          issue: `inputSchema.type must be "object", found "${tool.inputSchema.type}"`
        });
      }

      // Token bloat estimation
      const tokens = estimateTokens(tool);
      totalBloat += tokens;
      if (tokens > 500) {
        this.diagnostics.toolAudit.toolsOverTokenLimit.push({
          name: tool.name,
          estimatedTokens: tokens,
          threshold: 500
        });
      }

      // Security patterns
      const sec = auditToolSecurity(tool);
      if (sec.length > 0) {
        this.diagnostics.toolAudit.securityFindings.push(...sec);
      }
    }
    this.diagnostics.toolAudit.totalTokenBloat = totalBloat;
  }

  cleanup() {
    if (this.proc && !this.proc.killed) {
      try {
        this.proc.stdin.end();
        this.proc.kill('SIGTERM');
        setTimeout(() => {
          if (!this.proc.killed) {
            try { this.proc.kill('SIGKILL'); } catch (_) {}
          }
        }, 300);
      } catch (_) {}
    }
  }
}

/**
 * Diagnostic analysis scoring
 */
export function computeDiagnosticScore(diag) {
  let score = 100;
  const critical = [];
  const warnings = [];
  const passed = [];

  // 1. Stdout Pollution (Fatal in Claude Desktop / Cursor)
  if (diag.protocol.stdoutPollution.length > 0) {
    score -= 40;
    critical.push({
      code: 'ERR_STDOUT_POLLUTED',
      summary: `Non-JSON-RPC output detected on stdout (${diag.protocol.stdoutPollution.length} lines). This crashes Claude Desktop & Cursor! Always write debug logs to stderr.`,
      samples: diag.protocol.stdoutPollution.slice(0, 3).map(p => p.line)
    });
  } else {
    passed.push('Zero stdout pollution: clean stdio JSON-RPC transport');
  }

  // 2. Handshake status
  if (!diag.protocol.cleanHandshake) {
    score -= 35;
    critical.push({
      code: 'ERR_HANDSHAKE_FAILED',
      summary: `Failed to complete MCP initialize handshake: ${diag.failureReason || 'unknown failure'}`
    });
  } else {
    passed.push(`MCP handshake succeeded in ${diag.timings.initRoundtripMs}ms`);
  }

  // 3. Conformance issues
  if (diag.toolAudit.conformanceIssues.length > 0) {
    score -= (diag.toolAudit.conformanceIssues.length * 10);
    critical.push({
      code: 'ERR_SCHEMA_CONFORMANCE',
      summary: `Tool schemas violate MCP spec (${diag.toolAudit.conformanceIssues.length} issues)`,
      issues: diag.toolAudit.conformanceIssues
    });
  } else if (diag.toolAudit.totalTools > 0) {
    passed.push(`All ${diag.toolAudit.totalTools} tool schemas conform to MCP JSON Schema spec`);
  }

  // 4. Security findings
  if (diag.toolAudit.securityFindings.length > 0) {
    for (const f of diag.toolAudit.securityFindings) {
      if (f.severity === 'CRITICAL') {
        score -= 20;
        critical.push({ code: `SEC_${f.id}`, summary: `[CRITICAL] in tool "${f.toolName}": ${f.desc}` });
      } else {
        score -= 10;
        warnings.push({ code: `SEC_${f.id}`, summary: `[${f.severity}] in tool "${f.toolName}": ${f.desc}` });
      }
    }
  } else if (diag.toolAudit.totalTools > 0) {
    passed.push('Zero security traps detected in tool definitions (no prompt injections, eval, or IAM wildcards)');
  }

  // 5. Token bloat
  if (diag.toolAudit.toolsOverTokenLimit.length > 0) {
    score -= 10;
    warnings.push({
      code: 'WARN_TOKEN_BLOAT',
      summary: `${diag.toolAudit.toolsOverTokenLimit.length} tool(s) exceed 500 estimated tokens (Total context cost: ~${diag.toolAudit.totalTokenBloat} tokens)`,
      tools: diag.toolAudit.toolsOverTokenLimit
    });
  } else if (diag.toolAudit.totalTools > 0) {
    passed.push(`Token footprint optimal: ~${diag.toolAudit.totalTokenBloat} tokens total across ${diag.toolAudit.totalTools} tools`);
  }

  const normalizedScore = Math.max(0, Math.min(100, score));
  return {
    score: normalizedScore,
    grade: normalizedScore >= 90 ? 'A' : normalizedScore >= 75 ? 'B' : normalizedScore >= 50 ? 'C' : 'F',
    healthy: normalizedScore >= 80 && critical.length === 0,
    critical,
    warnings,
    passed
  };
}
