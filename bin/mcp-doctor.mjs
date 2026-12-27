#!/usr/bin/env node

/**
 * CLI Entry point for mcp-doctor
 */

import { McpStdioDoctor, computeDiagnosticScore, estimateTokens } from '../lib/index.mjs';
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);

function printHelp() {
  console.log(`
mcp-doctor: Zero-dependency CLI diagnostic test runner & linter for MCP servers

Usage:
  mcp-doctor -- <command> [args...]       Test a live stdio MCP server process
  mcp-doctor check-config <mcp.json>      Audit an mcp.json config file for token bloat & security risks
  mcp-doctor --help                       Show this help message

Options:
  --json             Output full structured JSON diagnostic report (great for CI/CD)
  --timeout <ms>     Timeout in milliseconds (default: 4000)
  --strict           Fail (exit code 1) on warnings as well as critical errors

Examples:
  npx mcp-doctor -- node server.mjs
  npx mcp-doctor -- python -m my_mcp_server
  npx mcp-doctor check-config claude_desktop_config.json
`);
}

if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
  printHelp();
  process.exit(0);
}

const isJson = args.includes('--json');
const isStrict = args.includes('--strict');

let timeoutMs = 4000;
const timeoutIdx = args.indexOf('--timeout');
if (timeoutIdx !== -1 && args[timeoutIdx + 1]) {
  timeoutMs = parseInt(args[timeoutIdx + 1], 10) || 4000;
}

if (args[0] === 'check-config') {
  const filePath = args[1];
  if (!filePath) {
    console.error('Error: specify path to mcp.json');
    process.exit(1);
  }
  try {
    const raw = readFileSync(filePath, 'utf8');
    const config = JSON.parse(raw);
    const servers = config.mcpServers || config;
    const results = [];

    let totalTokens = 0;
    for (const [serverName, srv] of Object.entries(servers)) {
      const tools = srv.tools || [];
      let srvTokens = 0;
      for (const t of tools) {
        srvTokens += estimateTokens(t);
      }
      totalTokens += srvTokens;
      results.push({
        server: serverName,
        command: srv.command,
        toolsCount: tools.length,
        estimatedTokens: srvTokens
      });
    }

    if (isJson) {
      console.log(JSON.stringify({ ok: true, totalTokens, servers: results }, null, 2));
    } else {
      console.log(`\n📋 MCP Config Audit: ${filePath}`);
      console.log(`Total servers: ${results.length} | Total estimated context cost: ~${totalTokens} tokens\n`);
      for (const r of results) {
        console.log(`• [${r.server}] (${r.command || 'custom'})`);
        console.log(`  Tools: ${r.toolsCount} | Context: ~${r.estimatedTokens} tokens`);
      }
      if (totalTokens > 3000) {
        console.log(`\n⚠️  High token overhead! Consider lazy-loading or filtering server tools.`);
      }
    }
    process.exit(0);
  } catch (err) {
    console.error(`Error reading config: ${err.message}`);
    process.exit(1);
  }
}

// Find separator '--'
const dashDashIdx = args.indexOf('--');
if (dashDashIdx === -1 || dashDashIdx === args.length - 1) {
  console.error('Error: specify server command after "--" (e.g. mcp-doctor -- node server.mjs)');
  process.exit(1);
}

const serverCmd = args[dashDashIdx + 1];
const serverArgs = args.slice(dashDashIdx + 2);

async function main() {
  if (!isJson) {
    console.log(`\n🩺 Running MCP-Doctor diagnostics on: ${serverCmd} ${serverArgs.join(' ')} (timeout: ${timeoutMs}ms)...`);
  }

  const doctor = new McpStdioDoctor(serverCmd, serverArgs, { timeoutMs });
  const diag = await doctor.run();
  const evaluation = computeDiagnosticScore(diag);

  const fullReport = {
    timestamp: new Date().toISOString(),
    command: `${serverCmd} ${serverArgs.join(' ')}`,
    status: diag.status,
    healthy: evaluation.healthy,
    grade: evaluation.grade,
    score: evaluation.score,
    evaluation,
    diagnostics: diag
  };

  if (isJson) {
    console.log(JSON.stringify(fullReport, null, 2));
  } else {
    console.log('\n================ Diagnostic Summary ================');
    console.log(`Health Grade: [${evaluation.grade}] (${evaluation.score}/100) - ${evaluation.healthy ? 'HEALTHY' : 'NEEDS ATTENTION'}`);
    console.log(`Init Roundtrip: ${diag.timings.initRoundtripMs}ms | Tools List: ${diag.timings.toolsListRoundtripMs}ms | Total: ${diag.timings.totalDurationMs}ms`);
    console.log(`Server Info: ${diag.serverInfo ? `${diag.serverInfo.name} v${diag.serverInfo.version}` : 'None provided'}`);
    console.log(`Total Tools: ${diag.toolAudit.totalTools} (Estimated context cost: ~${diag.toolAudit.totalTokenBloat} tokens)`);

    if (evaluation.critical.length > 0) {
      console.log('\n❌ CRITICAL ISSUES (will crash or corrupt Claude Desktop / Cursor):');
      for (const c of evaluation.critical) {
        console.log(`  • [${c.code}] ${c.summary}`);
        if (c.samples) {
          console.log(`    Samples on stdout:\n      ${c.samples.join('\n      ')}`);
        }
      }
    }

    if (evaluation.warnings.length > 0) {
      console.log('\n⚠️  WARNINGS & OPTIMIZATIONS:');
      for (const w of evaluation.warnings) {
        console.log(`  • [${w.code}] ${w.summary}`);
      }
    }

    if (evaluation.passed.length > 0) {
      console.log('\n✅ PASSED CHECKS:');
      for (const p of evaluation.passed) {
        console.log(`  • ${p}`);
      }
    }

    if (diag.protocol.stderrLogs.length > 0) {
      console.log(`\nℹ️  Server stderr log lines captured: ${diag.protocol.stderrLogs.length}`);
    }
    console.log('====================================================\n');
  }

  if (!evaluation.healthy || (isStrict && evaluation.warnings.length > 0)) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

main().catch((err) => {
  console.error('Fatal runner error:', err);
  process.exit(1);
});
