import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acquirePrivateMediaObjectLock,
  privateMediaObjectLockKey,
  releasePrivateMediaObjectLock
} from './privateMediaObjectLock.js';

test('private media object locks are namespaced and validate generated UUIDs', () => {
  const id = '123e4567-e89b-42d3-a456-426614174111';
  assert.equal(privateMediaObjectLockKey('private_photo', id), 'private-media-upload:private_photo:' + id);
  assert.equal(privateMediaObjectLockKey('private_voice_intro', id), 'private-media-upload:private_voice_intro:' + id);
  assert.throws(() => privateMediaObjectLockKey('identity_l3_media', id), /private_media_object_lock_identity_invalid/);
  assert.throws(() => privateMediaObjectLockKey('private_photo', '../' + id), /private_media_object_lock_identity_invalid/);
});

test('private media object lock acquires and releases the exact shared advisory key', async () => {
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      return sql.includes('pg_advisory_unlock') ? { rows: [{ released: true }] } : { rows: [] };
    }
  };
  const id = '123e4567-e89b-42d3-a456-426614174112';
  const key = await acquirePrivateMediaObjectLock(client, 'private_voice_intro', id);
  assert.equal(key, 'private-media-upload:private_voice_intro:' + id);
  await releasePrivateMediaObjectLock(client, key);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(call => call.values), [[key], [key]]);
  assert.match(calls[0].sql, /pg_advisory_lock\(hashtextextended\(\$1, 0\)\)/);
  assert.match(calls[1].sql, /pg_advisory_unlock\(hashtextextended\(\$1, 0\)\)/);
});

test('private media object lock refuses to pretend an unlock succeeded', async () => {
  const client = { async query() { return { rows: [{ released: false }] }; } };
  await assert.rejects(
    releasePrivateMediaObjectLock(client, 'private-media-upload:private_photo:123e4567-e89b-42d3-a456-426614174113'),
    /private_media_object_lock_not_held/
  );
});
