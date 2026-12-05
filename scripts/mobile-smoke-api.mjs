import http from 'node:http';

const SMOKE_PROFILES = Object.freeze({
  profiles: [],
  dailyQuota: { limit: 3, used: 0, remaining: 3, timezone: 'UTC' }
});

export function createMobileSmokeApiServer() {
  let profileSearchRequests = 0;
  return http.createServer((request, response) => {
    response.setHeader('Access-Control-Allow-Origin', '*');
    response.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    response.setHeader('Cache-Control', 'no-store');

    if (request.method === 'OPTIONS') {
      response.writeHead(204);
      response.end();
      return;
    }

    const requestUrl = new URL(request.url || '/', 'http://127.0.0.1');
    if (request.method === 'GET' && requestUrl.pathname === '/__smoke/status') {
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ profileSearchRequests }));
      return;
    }

    if (request.method === 'GET' && requestUrl.pathname === '/api/profiles/search') {
      profileSearchRequests += 1;
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(SMOKE_PROFILES));
      return;
    }

    response.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ error: 'smoke_endpoint_not_stubbed' }));
  });
}

const invokedPath = process.argv[1] ? new URL(`file://${process.argv[1]}`).href : '';
if (invokedPath === import.meta.url) {
  const port = Number(process.env.VOW_MOBILE_SMOKE_API_PORT || 4178);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('invalid_mobile_smoke_api_port');
  }
  const server = createMobileSmokeApiServer();
  server.listen(port, '0.0.0.0', () => {
    const address = server.address();
    process.stdout.write(`mobile-smoke-api-ready ${typeof address === 'object' && address ? address.port : port}\n`);
  });
  const shutdown = () => server.close(() => process.exit(0));
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
