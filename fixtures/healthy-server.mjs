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
          serverInfo: { name: 'mock-healthy-server', version: '1.0.0' }
        }
      }));
    } else if (msg.method === 'tools/list') {
      console.log(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          tools: [
            {
              name: 'fetch_weather',
              description: 'Fetch current temperature and conditions for a city',
              inputSchema: {
                type: 'object',
                properties: {
                  city: { type: 'string', description: 'City name' }
                },
                required: ['city']
              }
            }
          ]
        }
      }));
    }
  } catch (err) {
    console.error('Error in mock server:', err);
  }
});
