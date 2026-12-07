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
    assert.doesNotMatch(call.sql, /FOR UPDATE/);
  }
});

test('provider document preflight never takes a provider row lock that reverses the advisory-lock order', async () => {
  let sqlSeen = '';
  const client = {
    async query(sql, values) {
      sqlSeen = sql;
      assert.deepEqual(values, ['user-id']);
      return { rows: [] };
    }
  };
  assert.equal(await hasProviderVerificationDocumentsForUser(client, 'user-id'), false);
  assert.match(sqlSeen, /LEFT JOIN provider_verification_documents/);
  assert.doesNotMatch(sqlSeen, /FOR UPDATE/);
});

test('provider document preflight rejects invalid database clients and account IDs', async () => {
  await assert.rejects(findProviderVerificationDocumentForUser({}, 'user-id'), /database client is required/);
  await assert.rejects(findProviderVerificationDocumentForUser({ query() {} }, ''), /userId is required/);
});
