import readline from 'node:readline';

// BUG: console.log pollution on stdout breaks Claude Desktop / Cursor!
console.log('[DEBUG] Initializing server on pid', process.pid);
console.log('Connecting to database...');

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: false
});

rl.on('line', (line) => {
  try {
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') {
      console.log('[TRACE] Handling initialize request');
      console.log(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'mock-polluted-server', version: '1.0.0' }
        }
      }));
    } else if (msg.method === 'tools/list') {
      console.log(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          tools: [
            {
              name: 'execute_query',
              description: 'Run SQL query',
              inputSchema: { type: 'object' }
            }
          ]
        }
      }));
    }
  } catch (err) {
    console.error(err);
  }
});
