import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_GIFT_EXPIRY_BATCH_SIZE,
  normalizeGiftExpiryBatchSize,
  processExpiredGiftRequestBatch
} from './expire-gift-requests.js';

const pair = {
  matchId: 'match-1',
  senderId: 'sender-1',
  recipientId: 'recipient-1'
};

function mockPool(rows = [pair]) {
  const calls = [];
  const releases = [];
  const client = {
    async query(sql) { calls.push(sql); return { rows: [] }; },
    release(error) { calls.push('RELEASE'); releases.push(error); }
  };
  return {
    calls,
    releases,
    async query(sql, values) {
      calls.push({ sql, values });
      return { rows };
    },
    async connect() { calls.push('CONNECT'); return client; }
  };
}

test('gift expiry batch size is bounded and defaults safely', () => {
  assert.equal(DEFAULT_GIFT_EXPIRY_BATCH_SIZE, 100);
  assert.equal(normalizeGiftExpiryBatchSize(), 100);
  assert.equal(normalizeGiftExpiryBatchSize('25'), 25);
  for (const value of [0, -1, 1001, 1.5, 'nope', null]) {
    assert.throws(() => normalizeGiftExpiryBatchSize(value), RangeError);
  }
});

test('expiry worker takes creation locks in the established order and commits safe expirations', async () => {
  const pool = mockPool();
  const order = [];
  const result = await processExpiredGiftRequestBatch(pool, {
    batchSize: 10,
    acquireRateLocks: async () => order.push('rate'),
    acquireSafetyLocks: async () => order.push('safety-users'),
    acquirePairLock: async () => order.push('pair'),
    expirePair: async (_client, candidate) => {
      assert.deepEqual(candidate, pair);
      order.push('expire');
      return { ok: true, expiredOrders: [{ id: 'order-1' }, { id: 'order-2' }] };
    }
  });
  const discovery = pool.calls.find(call => typeof call === 'object');
  assert.match(discovery.sql, /gift_payment_reconciliation_tasks/,
    'a missing task must be retried even if an audit event already exists');
  assert.match(discovery.sql, /gift_delivery_order_events/,
    'an existing task must not suppress a missing expiry audit event');
  assert.match(discovery.sql, /expired_active_payment/,
    'the candidate scan must detect whether the independent expiry cause was audited');
  assert.match(discovery.sql, /payment_status IN \('not_started', 'voided', 'failed'\)/,
    'definitively inactive payments can be expired without reconciliation');
  assert.doesNotMatch(discovery.sql, /SELECT DISTINCT/i, 'migration 033 guarantees one pending order per unordered pair');
  assert.match(discovery.sql, /ORDER BY md5\(concat_ws/);
  assert.match(discovery.sql, /date_trunc\('minute', NOW\(\)\)/);
  assert.match(discovery.sql, /LIMIT \$1/);
  assert.deepEqual(order, ['rate', 'safety-users', 'pair', 'expire']);
  assert.deepEqual(result, { pairsScanned: 1, expiredOrders: 2, reconciliationRequired: 0, pairFailures: 0 });
  assert.ok(pool.calls.includes('COMMIT'));
  assert.ok(pool.calls.includes('RELEASE'));
});

test('expiry worker commits reconciliation outbox work without expiring uncertain payments', async () => {
  const pool = mockPool();
  const result = await processExpiredGiftRequestBatch(pool, {
    acquireRateLocks: async () => {},
    acquireSafetyLocks: async () => {},
    acquirePairLock: async () => {},
    expirePair: async () => ({
      ok: false,
      commit: true,
      error: 'gift_payment_requires_reconciliation',
      expiredOrders: [{ id: 'inactive-order' }]
    })
  });
  assert.deepEqual(result, { pairsScanned: 1, expiredOrders: 1, reconciliationRequired: 1, pairFailures: 0 });
  assert.ok(pool.calls.includes('COMMIT'));
  assert.ok(!pool.calls.includes('ROLLBACK'));
});

test('expiry worker rolls back denied work and releases its connection', async () => {
  const pool = mockPool();
  const result = await processExpiredGiftRequestBatch(pool, {
    acquireRateLocks: async () => {},
    acquireSafetyLocks: async () => {},
    acquirePairLock: async () => {},
    expirePair: async () => ({ ok: false, commit: false, expiredOrders: [] })
  });
  assert.deepEqual(result, { pairsScanned: 1, expiredOrders: 0, reconciliationRequired: 0, pairFailures: 0 });
  assert.ok(pool.calls.includes('ROLLBACK'));
  assert.ok(pool.calls.includes('RELEASE'));
});

test('expiry worker isolates a failed pair and continues the bounded batch', async () => {
  const secondPair = { ...pair, matchId: 'match-2' };
  const pool = mockPool([pair, secondPair]);
  const processed = [];
  const result = await processExpiredGiftRequestBatch(pool, {
    acquireRateLocks: async () => {},
    acquireSafetyLocks: async () => {},
    acquirePairLock: async () => {},
    expirePair: async (_client, candidate) => {
      processed.push(candidate.matchId);
      if (candidate.matchId === pair.matchId) throw new Error('database unavailable');
      return { ok: true, expiredOrders: [{ id: 'order-2' }] };
    }
  });
  assert.deepEqual(processed, ['match-1', 'match-2']);
  assert.deepEqual(result, { pairsScanned: 2, expiredOrders: 1, reconciliationRequired: 0, pairFailures: 1 });
  assert.ok(pool.calls.includes('ROLLBACK'));
  assert.equal(pool.calls.filter(call => call === 'RELEASE').length, 2);
});

test('expiry worker reuses a connection after a successful rollback', async () => {
  const pool = mockPool();
  const result = await processExpiredGiftRequestBatch(pool, {
    acquireRateLocks: async () => { throw new Error('simulated application failure'); },
    acquireSafetyLocks: async () => {},
    acquirePairLock: async () => {},
    expirePair: async () => ({ ok: true, expiredOrders: [] })
  });
  assert.equal(result.pairFailures, 1);
  assert.equal(pool.releases.length, 1);
  assert.equal(pool.releases[0], undefined,
    'a successful rollback restores the connection and must not force pg to destroy it');
});

test('expiry worker continues after a pair connection acquisition failure', async () => {
  const secondPair = { ...pair, matchId: 'match-2' };
  const releases = [];
  const queries = [];
  let connectionAttempts = 0;
  const pool = {
    async query() { return { rows: [pair, secondPair] }; },
    async connect() {
      connectionAttempts += 1;
      if (connectionAttempts === 1) throw Object.assign(new Error('pool temporarily unavailable'), { code: '08006' });
      return {
        async query(sql) {
          queries.push(sql);
          return { rows: [] };
        },
        release(error) { releases.push(error); }
      };
    }
  };
  const processed = [];
  const result = await processExpiredGiftRequestBatch(pool, {
    acquireRateLocks: async () => {},
    acquireSafetyLocks: async () => {},
    acquirePairLock: async () => {},
    expirePair: async (_client, candidate) => {
      processed.push(candidate.matchId);
      return { ok: true, expiredOrders: [{ id: 'order-2' }] };
    }
  });

  assert.deepEqual(processed, ['match-2']);
  assert.deepEqual(result, {
    pairsScanned: 2,
    expiredOrders: 1,
    reconciliationRequired: 0,
    pairFailures: 1
  });
  assert.equal(connectionAttempts, 2);
  assert.deepEqual(queries, ['BEGIN', 'COMMIT']);
  assert.deepEqual(releases, [undefined]);
});

test('expiry worker does not open transactions when no expired pairs exist', async () => {
  const pool = mockPool([]);
  const result = await processExpiredGiftRequestBatch(pool);
  assert.deepEqual(result, { pairsScanned: 0, expiredOrders: 0, reconciliationRequired: 0, pairFailures: 0 });
  assert.equal(pool.calls.filter(call => call === 'CONNECT').length, 0);
});
test('expiry worker discards a connection when transaction rollback fails', async () => {
  const releases = [];
  const failure = Object.assign(new Error('connection protocol failed'), { code: '08P01' });
  const pool = {
    async query() { return { rows: [pair] }; },
    async connect() {
      return {
        async query(sql) {
          if (sql === 'ROLLBACK') throw failure;
          if (sql === 'BEGIN') return { rows: [] };
          return { rows: [] };
        },
        release(error) { releases.push(error); }
      };
    }
  };
  const result = await processExpiredGiftRequestBatch(pool, {
    acquireRateLocks: async () => { throw new Error('simulated transaction failure'); },
    acquireSafetyLocks: async () => {},
    acquirePairLock: async () => {},
    expirePair: async () => ({ ok: true, expiredOrders: [] })
  });
  assert.equal(result.pairFailures, 1);
  assert.equal(releases.length, 1);
  assert.equal(releases[0], failure);
});


test('expiry worker destroys a client after an ambiguous COMMIT without issuing ROLLBACK', async () => {
  const calls = [];
  const failure = new Error('gift_expiry_commit_ack_lost');
  let releasedWith = null;
  const pool = {
    async query() { return { rows: [pair] }; },
    async connect() {
      return {
        async query(sql) {
          calls.push(String(sql));
          if (String(sql) === 'COMMIT') throw failure;
          return { rows: [] };
        },
        release(error) { releasedWith = error || null; }
      };
    }
  };
  const result = await processExpiredGiftRequestBatch(pool, {
    acquireRateLocks: async () => {},
    acquireSafetyLocks: async () => {},
    acquirePairLock: async () => {},
    expirePair: async () => ({ ok: true, expiredOrders: [{ id: 'order-1' }] })
  });
  assert.equal(result.pairFailures, 1);
  assert.deepEqual(calls, ['BEGIN', 'COMMIT']);
  assert.equal(releasedWith, failure);
});

test('expiry worker discards a client after lost BEGIN acknowledgement without retrying ROLLBACK', async () => {
  const calls = [];
  const failure = new Error('gift_expiry_begin_ack_lost');
  let releasedWith = null;
  const pool = {
    async query() { return { rows: [pair] }; },
    async connect() {
      return {
        async query(sql) {
          calls.push(String(sql));
          if (String(sql) === 'BEGIN') throw failure;
          return { rows: [] };
        },
        release(error) { releasedWith = error || null; }
      };
    }
  };
  const result = await processExpiredGiftRequestBatch(pool);
  assert.equal(result.pairFailures, 1);
  assert.deepEqual(calls, ['BEGIN']);
  assert.equal(releasedWith, failure);
});

test('expiry worker does not retry a failed explicit ROLLBACK on the same client', async () => {
  const calls = [];
  const failure = new Error('gift_expiry_rollback_failed');
  let releasedWith = null;
  const pool = {
    async query() { return { rows: [pair] }; },
    async connect() {
      return {
        async query(sql) {
          calls.push(String(sql));
          if (String(sql) === 'ROLLBACK') throw failure;
          return { rows: [] };
        },
        release(error) { releasedWith = error || null; }
      };
    }
  };
  const result = await processExpiredGiftRequestBatch(pool, {
    acquireRateLocks: async () => {},
    acquireSafetyLocks: async () => {},
    acquirePairLock: async () => {},
    expirePair: async () => ({ ok: false, commit: false })
  });
  assert.equal(result.pairFailures, 1);
  assert.deepEqual(calls, ['BEGIN', 'ROLLBACK']);
  assert.equal(releasedWith, failure);
});
