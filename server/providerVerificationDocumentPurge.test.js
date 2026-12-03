import test from 'node:test';
import assert from 'node:assert/strict';
import { findProviderVerificationDocumentForUser, hasProviderVerificationDocumentsForUser } from './providerVerificationDocumentPurge.js';

test('provider document preflight binds the account and returns only an existence marker', async () => {
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      return { rows: [{ id: 'document-id' }] };
    }
  };
  assert.deepEqual(await findProviderVerificationDocumentForUser(client, 'user-id'), { id: 'document-id' });
  assert.equal(await hasProviderVerificationDocumentsForUser(client, 'user-id'), true);
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.deepEqual(call.values, ['user-id']);
    assert.match(call.sql, /LEFT JOIN provider_verification_documents AS document/);
    assert.match(call.sql, /WHERE provider\.user_id = \$1/);
    assert.match(call.sql, /LIMIT 1/);
    assert.doesNotMatch(call.sql, /private_storage_key/);
  }
});

test('provider document preflight can lock both ownership and locator rows inside deletion transaction', async () => {
  let sqlSeen = '';
  const client = {
    async query(sql, values) {
      sqlSeen = sql;
      assert.deepEqual(values, ['user-id']);
      return { rows: [] };
    }
  };
  assert.equal(await hasProviderVerificationDocumentsForUser(client, 'user-id', { lock: true }), false);
  assert.match(sqlSeen, /FOR UPDATE OF provider/);
});

test('provider document preflight rejects invalid database clients and account IDs', async () => {
  await assert.rejects(findProviderVerificationDocumentForUser({}, 'user-id'), /database client is required/);
  await assert.rejects(findProviderVerificationDocumentForUser({ query() {} }, ''), /userId is required/);
});


test('provider document lock also serializes inserts when the provider has no documents yet', async () => {
  let sqlSeen = '';
  const client = {
    async query(sql) {
      sqlSeen = sql;
      return { rows: [{ id: null }] };
    }
  };
  assert.equal(await hasProviderVerificationDocumentsForUser(client, 'user-id', { lock: true }), false);
  assert.match(sqlSeen, /LEFT JOIN provider_verification_documents/);
  assert.match(sqlSeen, /FOR UPDATE OF provider/);
});
