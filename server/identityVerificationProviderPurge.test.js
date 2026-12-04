import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ensureDiditErasureJobForUser,
  hasDiditErasureJobForUser,
  hasUnpurgedIdentityProviderSessionsForUser
} from './identityVerificationProviderPurge.js';

const userId = '123e4567-e89b-42d3-a456-426614174010';

test('identity provider purge preflight retains ambiguous reservations until durable Didit erasure completes', async () => {
  const sqlSeen = [];
  const client = {
    async query(sql, values) {
      sqlSeen.push(sql);
      if (sql.includes('INSERT INTO identity_verification_erasure_jobs')) {
        assert.deepEqual(values, [userId, `vow-account-erasure:${userId}:g1`]);
      } else {
        assert.deepEqual(values, [userId]);
      }
      if (sql.includes('SELECT status FROM identity_verification_erasure_jobs')) {
        return sqlSeen.filter(item => item.includes('SELECT status FROM identity_verification_erasure_jobs')).length === 1
          ? { rowCount: 0, rows: [] } : { rowCount: 1, rows: [{ status: 'queued' }] };
      }
      if (sql.includes('has_provider_history')) return { rowCount: 1, rows: [{ has_provider_history: true }] };
      if (sql.includes('INSERT INTO identity_verification_erasure_jobs')) return { rowCount: 1, rows: [] };
      throw new Error('unexpected Didit erasure queue query');
    }
  };
  const queued = await ensureDiditErasureJobForUser(client, userId);
  assert.deepEqual(queued, { required: true, status: 'queued' });
  assert.match(sqlSeen[1], /identity_verification_session_reservations/);
  assert.match(sqlSeen[1], /identity_verifications/);
  assert.match(sqlSeen[1], /identity_verification_events/);
  assert.match(sqlSeen[2], /ON CONFLICT \(vendor_data\) DO NOTHING/);
});

test('completed Didit erasure clears local provider purge preflight', async () => {
  const client = { async query() { return { rowCount: 1, rows: [{ has_unpurged_session: false }] }; } };
  assert.equal(await hasUnpurgedIdentityProviderSessionsForUser(client, userId), false);
});

test('pending Didit erasure remains a fail-closed account deletion prerequisite', async () => {
  let sqlSeen = '';
  const client = {
    async query(sql) {
      sqlSeen = sql;
      return { rowCount: 1, rows: [{ has_unpurged_session: true }] };
    }
  };
  assert.equal(await hasUnpurgedIdentityProviderSessionsForUser(client, userId), true);
  assert.match(sqlSeen, /identity_verification_erasure_jobs/);
  assert.match(sqlSeen, /status <> 'completed'/);
});

test('Didit erasure job presence permanently blocks new verification sessions', async () => {
  const client = { async query(sql, values) {
    assert.match(sql, /identity_verification_erasure_jobs/);
    assert.deepEqual(values, [userId]);
    return { rowCount: 1, rows: [{ '?column?': 1 }] };
  } };
  assert.equal(await hasDiditErasureJobForUser(client, userId), true);
});

test('Didit erasure queue does not create a job when no provider handle ever existed', async () => {
  const client = {
    async query(sql) {
      if (sql.includes('FROM identity_verification_erasure_jobs')) return { rowCount: 0, rows: [] };
      return { rowCount: 1, rows: [{ has_provider_history: false }] };
    }
  };
  assert.deepEqual(await ensureDiditErasureJobForUser(client, userId),
    { required: false, status: 'not_required' });
});

test('identity provider purge helpers validate dependencies and UUIDs', async () => {
  await assert.rejects(ensureDiditErasureJobForUser({}, userId), /database client is required/);
  await assert.rejects(ensureDiditErasureJobForUser({ query() {} }, 'not-a-uuid'), /userId must be a UUID/);
  await assert.rejects(hasDiditErasureJobForUser({}, userId), /database client is required/);
  await assert.rejects(hasUnpurgedIdentityProviderSessionsForUser({}, userId), /database client is required/);
  await assert.rejects(hasUnpurgedIdentityProviderSessionsForUser({ query() {} }, ''), /userId is required/);
});
