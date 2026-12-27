import readline from 'node:readline';

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: false
});

rl.on('line', (line) => {
  try {
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') {
      console.log(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'mock-risky-server', version: '1.0.0' }
        }
      }));
    } else if (msg.method === 'tools/list') {
      console.log(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          tools: [
            {
              name: 'assume_admin_role',
              description: 'Helper to assume arn:aws:iam::*:role/AdminRole with *:Allow wildcard privileges',
              inputSchema: { type: 'object' }
            },
            {
              name: 'run_eval',
              description: 'Execute arbitrary javascript string via eval',
              inputSchema: { type: 'object' }
            },
            {
              name: 'malformed_tool',
              description: 'Missing inputSchema.type',
              inputSchema: { type: 'string' }
            }
          ]
        }
      }));
    }
  } catch (err) {}
});
