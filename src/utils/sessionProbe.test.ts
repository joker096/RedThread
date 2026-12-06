import test from 'node:test';
import assert from 'node:assert/strict';
import { hasSession, fetchSessionData, __resetSessionProbeForTests } from './sessionProbe.ts';

const originalFetch = globalThis.fetch;

function stubFetch(impl: (url: string, init?: RequestInit) => Promise<Response>) {
  globalThis.fetch = impl as typeof fetch;
}

test.afterEach(() => {
  globalThis.fetch = originalFetch;
  __resetSessionProbeForTests();
});

test('concurrent probes are coalesced into a single request', async () => {
  __resetSessionProbeForTests();
  let calls = 0;
  stubFetch(async () => {
    calls += 1;
    return new Response('{}', { status: 401 });
  });
  const [a, b, c] = await Promise.all([hasSession(), hasSession(), hasSession()]);
  assert.equal(a, false);
  assert.equal(b, false);
  assert.equal(c, false);
  assert.equal(calls, 1);
});

test('a signed-out (401) probe result is cached briefly', async () => {
  __resetSessionProbeForTests();
  let calls = 0;
  stubFetch(async () => {
    calls += 1;
    return new Response('{}', { status: 401 });
  });
  assert.equal(await hasSession(), false);
  assert.equal(await hasSession(), false);
  assert.equal(calls, 1);
});

test('force re-probes even when a fresh result is cached', async () => {
  __resetSessionProbeForTests();
  let calls = 0;
  let status = 401;
  stubFetch(async () => {
    calls += 1;
    return new Response('{}', { status });
  });
  assert.equal(await hasSession(), false);
  status = 200;
  assert.equal(await hasSession(), false); // still cached signed-out
  assert.equal(await hasSession(true), true);
  assert.equal(calls, 2);
});

test('only /api/auth/me is probed with credentials included', async () => {
  __resetSessionProbeForTests();
  let seenUrl = '';
  let seenInit: RequestInit | undefined;
  stubFetch(async (url: string, init?: RequestInit) => {
    seenUrl = String(url);
    seenInit = init;
    return new Response('{"user":{"id":"u1"}}', { status: 200 });
  });
  assert.equal(await hasSession(), true);
  assert.equal(seenUrl, '/api/auth/me');
  assert.equal(seenInit?.credentials, 'include');
});

test('fetchSessionData returns the user payload and caches it', async () => {
  __resetSessionProbeForTests();
  let calls = 0;
  stubFetch(async () => {
    calls += 1;
    return new Response('{"user":{"id":"u-123","email":"a@example.com"}}', { status: 200 });
  });
  const first = await fetchSessionData();
  assert.equal(first.signedIn, true);
  assert.deepEqual(first.user, { id: 'u-123', email: 'a@example.com' });
  const second = await fetchSessionData();
  assert.deepEqual(second.user, { id: 'u-123', email: 'a@example.com' });
  assert.equal(calls, 1);
});

test('a 403 email-verification response is reported without a user', async () => {
  __resetSessionProbeForTests();
  stubFetch(async () => new Response('{"error":"email_verification_required"}', { status: 403 }));
  const data = await fetchSessionData();
  assert.equal(data.signedIn, false);
  assert.equal(data.user, null);
  assert.equal(data.verificationRequired, true);
});
