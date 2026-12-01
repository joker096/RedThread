import test from 'node:test';
import assert from 'node:assert/strict';
import { purgeExpiredGiftAddressDrafts, normalizeGiftAddressDraftPurgeBatchSize } from './giftAddressDraftPurge.js';

test('purge batch size is bounded', () => {
  assert.equal(normalizeGiftAddressDraftPurgeBatchSize(25), 25);
  for (const value of [0, -1, 1001, 1.5, 'bad']) assert.throws(() => normalizeGiftAddressDraftPurgeBatchSize(value));
});

test('purge appends consent expiry before deleting expired ciphertext', async () => {
  const calls = [];
  const dueRows = [
    { order_id: '00000000-0000-4000-8000-000000000001', recipient_user_id: '00000000-0000-4000-8000-000000000011' },
    { order_id: '00000000-0000-4000-8000-000000000002', recipient_user_id: '00000000-0000-4000-8000-000000000012' },
    { order_id: '00000000-0000-4000-8000-000000000003', recipient_user_id: '00000000-0000-4000-8000-000000000013' }
  ];
  const client = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes('FROM gift_address_drafts') && sql.includes('expires_at')) return { rows: dueRows };
      if (sql.includes('SELECT action, consent_version')) return { rows: [{ action: 'granted', consent_version: 1 }] };
      if (sql.includes('DELETE FROM gift_address_drafts')) return { rowCount: 3, rows: dueRows };
      return { rowCount: 1, rows: [] };
    },
    release() { calls.push({ release: true }); }
  };
  const pool = { async connect() { return client; } };
  assert.deepEqual(await purgeExpiredGiftAddressDrafts(pool, { batchSize: 10 }), { purged: 3 });
  assert.equal(calls[0].sql, 'BEGIN');
  assert.match(calls[1].sql, /JOIN gift_delivery_orders o ON o\.id = d\.order_id/);
  assert.match(calls[1].sql, /ORDER BY d\.expires_at, d\.order_id\s+LIMIT \$1\s+FOR UPDATE OF o SKIP LOCKED/);
  assert.doesNotMatch(calls[1].sql, /WITH candidates AS MATERIALIZED/,
    'locked early candidates must not consume the batch limit before SKIP LOCKED can find later rows');
  assert.match(calls[2].sql, /SELECT action, consent_version/);
  const expiryInsertIndexes = calls
    .map((call, index) => call.sql?.includes('INSERT INTO gift_address_draft_consent_events') ? index : -1)
    .filter(index => index >= 0);
  assert.equal(expiryInsertIndexes.length, 3);
  for (const index of expiryInsertIndexes) assert.match(calls[index].sql, /'expired'/);
  const deleteIndex = calls.findIndex(call => call.sql?.includes('DELETE FROM gift_address_drafts'));
  assert.ok(deleteIndex > Math.max(...expiryInsertIndexes),
    'all expiry events must be appended before the payload delete');
  assert.equal(calls[deleteIndex + 1].sql, 'COMMIT');
  assert.ok(calls.some(call => call.release));
});

test('purge rolls back on failure', async () => {
  const calls = [];
  const client = { async query(sql) { calls.push(sql); if (sql.includes('FROM gift_address_drafts') && sql.includes('expires_at')) throw new Error('db unavailable'); return {}; }, release() {} };
  await assert.rejects(() => purgeExpiredGiftAddressDrafts({ connect: async () => client }), /db unavailable/);
  assert.equal(calls[0], 'BEGIN');
  assert.match(calls[1], /FROM gift_address_drafts/);
  assert.equal(calls[2], 'ROLLBACK');
});


test('purge destroys a connection when PostgreSQL rollback fails', async () => {
  const calls = [];
  let releasedWith = null;
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql.includes('FROM gift_address_drafts') && sql.includes('expires_at')) throw new Error('purge_statement_failed');
      if (sql === 'ROLLBACK') throw new Error('rollback_connection_lost');
      return {};
    },
    release(error) { releasedWith = error || null; }
  };
  const pool = { async connect() { return client; } };
  await assert.rejects(() => purgeExpiredGiftAddressDrafts(pool), /purge_statement_failed/);
  assert.equal(calls[0], 'BEGIN');
  assert.match(calls[1], /FROM gift_address_drafts/);
  assert.equal(calls[2], 'ROLLBACK');
  assert.equal(releasedWith?.message, 'rollback_connection_lost',
    'a connection with uncertain transaction state must be destroyed');
});
