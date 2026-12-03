import test from 'node:test';
import assert from 'node:assert/strict';
import { hasUnpurgedIdentityProviderSessionsForUser } from './identityVerificationProviderPurge.js';

test('identity provider purge preflight retains even ambiguous Didit reservations', async () => {
  let sqlSeen = '';
  const client = {
    async query(sql, values) {
      sqlSeen = sql;
      assert.deepEqual(values, ['user-id']);
      return { rows: [{ has_unpurged_session: true }] };
    }
  };
  assert.equal(await hasUnpurgedIdentityProviderSessionsForUser(client, 'user-id'), true);
  assert.match(sqlSeen, /identity_verification_session_reservations/);
  assert.match(sqlSeen, /identity_verifications/);
  assert.match(sqlSeen, /identity_verification_events/);
  assert.match(sqlSeen, /provider_session_id IS NOT NULL/);
  assert.doesNotMatch(sqlSeen, /private_storage_key/);
});

test('identity provider purge preflight is false only when every local provider handle is absent', async () => {
  const client = { async query() { return { rows: [{ has_unpurged_session: false }] }; } };
  assert.equal(await hasUnpurgedIdentityProviderSessionsForUser(client, 'user-id'), false);
});

test('identity provider purge preflight validates its dependencies', async () => {
  await assert.rejects(hasUnpurgedIdentityProviderSessionsForUser({}, 'user-id'), /database client is required/);
  await assert.rejects(hasUnpurgedIdentityProviderSessionsForUser({ query() {} }, ''), /userId is required/);
});
