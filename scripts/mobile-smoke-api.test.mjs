import test from 'node:test';
import assert from 'node:assert/strict';
import { createMobileSmokeApiServer } from './mobile-smoke-api.mjs';

test('mobile smoke API serves deterministic discovery data with native WebView CORS', async () => {
  const server = createMobileSmokeApiServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const response = await fetch(`http://127.0.0.1:${address.port}/api/profiles/search?limit=50`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.deepEqual(await response.json(), {
      profiles: [],
      dailyQuota: { limit: 3, remaining: 3, resetsAt: '2099-01-01T00:00:00.000Z' }
    });

    const preflight = await fetch(`http://127.0.0.1:${address.port}/api/profiles/search`, {
      method: 'OPTIONS',
      headers: { Origin: 'capacitor://localhost', 'Access-Control-Request-Method': 'GET' }
    });
    assert.equal(preflight.status, 204);

    const unknown = await fetch(`http://127.0.0.1:${address.port}/api/not-stubbed`);
    assert.equal(unknown.status, 404);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
