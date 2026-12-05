import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { enqueuePrivacyRecoveryEvent, processPrivacyRecoveryOutboxBatch, stageAutomaticPrivacyRecoveryLedgerIntents } from './privacyRecoveryOutbox.js';

const env = {
  NODE_ENV: 'production',
  PRIVACY_RECOVERY_LEDGER_REQUIRED: 'true',
  PRIVACY_RECOVERY_LEDGER_URL: 'https://ledger.example',
  PRIVACY_RECOVERY_LEDGER_HMAC_SECRET: 'auth-secret-at-least-32-characters-long',
  PRIVACY_RECOVERY_LEDGER_PSEUDONYM_KEY: 'pseudonym-secret-at-least-32-characters'
};

test('outbox insert uses a stable UUID and stores only pseudonymized references', async () => {
  let inserted;
  const client = { query: async (sql, values) => { inserted = { sql, values }; return { rowCount: 1 }; } };
  const eventId = randomUUID();
  const result = await enqueuePrivacyRecoveryEvent(client, {
    eventType: 'private_photo_erasure_requested', userId: 'private-user-id',
    resourceId: 'private-photo-id', eventId
  }, { env });
  const payload = JSON.parse(inserted.values[1]);
  assert.equal(result.queued, true);
  assert.equal(payload.event_id, eventId);
  assert.notEqual(payload.subject_ref, 'private-user-id');
  assert.notEqual(payload.resource_ref, 'private-photo-id');
  assert.match(inserted.sql, /ON CONFLICT \(event_id\) DO NOTHING/);
});

test('production refuses to enqueue when ledger configuration is missing', async () => {
  await assert.rejects(
    enqueuePrivacyRecoveryEvent({ query: async () => { throw new Error('must not insert'); } },
      { eventType: 'account_erasure_requested', userId: 'u1' },
      { env: { NODE_ENV: 'production' } }),
    /not_configured/
  );
});

test('outbox discards a pooled client when rollback fails during claim', async () => {
  const claimFailure = new Error('outbox claim query failed');
  const rollbackFailure = new Error('rollback connection lost');
  let releasedWith;
  const pool = {
    async connect() {
      return {
        async query(sql) {
          if (sql === 'BEGIN') return { rows: [] };
          if (sql === 'ROLLBACK') throw rollbackFailure;
          throw claimFailure;
        },
        release(error) { releasedWith = error; }
      };
    }
  };
  await assert.rejects(
    processPrivacyRecoveryOutboxBatch({ pool, env }),
    error => error === claimFailure
  );
  assert.equal(releasedWith, rollbackFailure,
    'a connection with an unknown transaction state must not return to the pool');
});

test('worker delivers the persisted payload and records the acknowledged sequence', async () => {
  const eventId = randomUUID();
  const leaseToken = randomUUID();
  const payload = {
    event_id: eventId, schema_version: 1, event_type: 'account_erasure_requested',
    subject_ref: 'a'.repeat(64), occurred_at: '2026-11-16T00:00:00.000Z'
  };
  const calls = [];
  const pool = {
    connect: async () => ({
      query: async (sql, values = []) => {
        calls.push({ sql, values });
        if (sql.includes('RETURNING outbox.event_id')) return { rows: [{ event_id: eventId, event_payload: payload, attempts: 1, lease_token: leaseToken }] };
        return { rowCount: 1, rows: [] };
      },
      release() {}
    })
  };
  const result = await processPrivacyRecoveryOutboxBatch({
    pool, env, fetchImpl: async (_url, options) => { const event = JSON.parse(options.body); return new Response(JSON.stringify({ accepted: true, event_id: event.event_id, sequence: 42 }), { status: 201 }); }
  });
  assert.equal(result.claimed, 1);
  assert.deepEqual(result.results[0], { eventId, acknowledged: true, sequence: 42 });
  assert.equal(calls.some(call => call.sql.includes("status = 'acknowledged'") && call.values[1] === 42 && call.values[2] === leaseToken), true);
});

test('worker retains failed deliveries for retry with the same event identity', async () => {
  const eventId = randomUUID();
  const leaseToken = randomUUID();
  const payload = {
    event_id: eventId, schema_version: 1, event_type: 'account_erasure_requested',
    subject_ref: 'b'.repeat(64), occurred_at: '2026-11-16T00:00:00.000Z'
  };
  let retry;
  const pool = {
    connect: async () => ({
      query: async (sql, values = []) => {
        if (sql.includes('RETURNING outbox.event_id')) return { rows: [{ event_id: eventId, event_payload: payload, attempts: 1, lease_token: leaseToken }] };
        retry = { sql, values };
        return { rowCount: 1, rows: [] };
      },
      release() {}
    })
  };
  const result = await processPrivacyRecoveryOutboxBatch({
    pool, env, fetchImpl: async () => { throw new Error('offline: recipient=secret@example.test phone=+995555123456'); }
  });
  assert.equal(result.results[0].acknowledged, false);
  assert.match(retry.sql, /ELSE 'pending'/);
  assert.match(retry.sql, /WHEN attempts >= \$2 THEN 'dead'/);
  assert.equal(retry.values[0], eventId);
  assert.equal(retry.values[3], leaseToken);
  assert.equal(retry.values[2], 'privacy_recovery_ledger_unavailable',
    'the delivery adapter must expose only its stable, allowlisted error code');
  assert.equal(result.results[0].error, 'privacy_recovery_ledger_unavailable');
  assert.doesNotMatch(JSON.stringify({ retry, result }), /secret@example\.test|\+995555123456/);
});


test('stale worker cannot acknowledge or reschedule an event after its lease was replaced', async () => {
  const eventId = randomUUID();
  const staleLease = randomUUID();
  const payload = {
    event_id: eventId, schema_version: 1, event_type: 'account_erasure_requested',
    subject_ref: 'c'.repeat(64), occurred_at: '2026-11-16T00:00:00.000Z'
  };
  const calls = [];
  const pool = {
    connect: async () => ({
      query: async (sql, values = []) => {
        calls.push({ sql, values });
        if (sql.includes('RETURNING outbox.event_id')) {
          return { rows: [{ event_id: eventId, event_payload: payload, attempts: 2, lease_token: staleLease }] };
        }
        if (sql.startsWith('UPDATE privacy_recovery_ledger_outbox')) return { rowCount: 0, rows: [] };
        if (sql.startsWith('SELECT status')) return { rowCount: 1, rows: [{ status: 'processing' }] };
        return { rowCount: 0, rows: [] };
      },
      release() {}
    })
  };
  const result = await processPrivacyRecoveryOutboxBatch({
    pool, env,
    fetchImpl: async (_url, options) => { const event = JSON.parse(options.body); return new Response(JSON.stringify({ accepted: true, event_id: event.event_id, sequence: 43 }), { status: 201 }); }
  });
  assert.equal(result.claimed, 1);
  assert.equal(result.results[0].acknowledged, false);
  const ack = calls.find(call => call.sql.includes("SET status = 'acknowledged'"));
  const retry = calls.find(call => call.sql.includes("SET status = CASE"));
  assert.equal(ack.values[2], staleLease);
  assert.equal(retry.values[3], staleLease);
  assert.match(ack.sql, /status = 'processing' AND lease_token = \$3/);
  assert.match(retry.sql, /status = 'processing' AND lease_token = \$4/);
});

test('outbox moves the twelfth failed attempt to dead letter without changing event identity', async () => {
  const eventId = randomUUID();
  const leaseToken = randomUUID();
  const payload = {
    event_id: eventId, schema_version: 1, event_type: 'account_erasure_requested',
    subject_ref: 'd'.repeat(64), occurred_at: '2026-11-16T00:00:00.000Z'
  };
  let retry;
  const pool = {
    connect: async () => ({
      query: async (sql, values = []) => {
        if (sql.includes('RETURNING outbox.event_id')) {
          return { rows: [{ event_id: eventId, event_payload: payload, attempts: 12, lease_token: leaseToken }] };
        }
        if (sql.includes("SET status = CASE")) retry = { sql, values };
        return { rowCount: 1, rows: [] };
      },
      release() {}
    })
  };
  const result = await processPrivacyRecoveryOutboxBatch({
    pool, env, fetchImpl: async () => { throw new Error('ledger unavailable'); }
  });
  assert.equal(result.results[0].acknowledged, false);
  assert.match(retry.sql, /WHEN attempts >= \$2 THEN 'dead'/);
  assert.equal(retry.values[0], eventId);
  assert.equal(retry.values[1], 12);
  assert.equal(retry.values[3], leaseToken);
});

test('outbox never persists an arbitrary ledger-prefixed database exception', async () => {
  const eventId = randomUUID();
  const leaseToken = randomUUID();
  const payload = {
    event_id: eventId, schema_version: 1, event_type: 'account_erasure_requested',
    subject_ref: 'e'.repeat(64), occurred_at: '2026-11-16T00:00:00.000Z'
  };
  let retry;
  let connection = 0;
  const pool = {
    async connect() {
      connection += 1;
      if (connection === 1) {
        return {
          async query(sql) {
            if (sql.includes('RETURNING outbox.event_id')) {
              return { rows: [{ event_id: eventId, event_payload: payload, attempts: 1, lease_token: leaseToken }] };
            }
            return { rows: [] };
          },
          release() {}
        };
      }
      if (connection === 2) {
        return {
          async query(sql) {
            if (sql.includes("SET status = 'acknowledged'")) {
              throw new Error('privacy_recovery_ledger_customer_email_secret_value');
            }
            return { rows: [] };
          },
          release() {}
        };
      }
      return {
        async query(sql, values) {
          retry = { sql, values };
          return { rowCount: 1, rows: [] };
        },
        release() {}
      };
    }
  };
  const result = await processPrivacyRecoveryOutboxBatch({
    pool, env,
    fetchImpl: async (_url, options) => { const event = JSON.parse(options.body); return new Response(JSON.stringify({ accepted: true, event_id: event.event_id, sequence: 44 }), { status: 201 }); }
  });
  assert.equal(retry.values[2], 'privacy_recovery_delivery_failed');
  assert.equal(result.results[0].error, 'privacy_recovery_delivery_failed');
  assert.doesNotMatch(JSON.stringify({ retry, result }), /customer_email_secret_value/);
});

test('outbox treats an exact event retry as idempotent but rejects event ID payload collisions', async () => {
  const stored = new Map();
  const client = {
    async query(sql, values) {
      if (sql.includes('INSERT INTO privacy_recovery_ledger_outbox')) {
        if (stored.has(values[0])) return { rowCount: 0, rows: [] };
        stored.set(values[0], JSON.parse(values[1]));
        return { rowCount: 1, rows: [{ event_id: values[0] }] };
      }
      if (sql.includes('SELECT event_id')) {
        const existing = stored.get(values[0]);
        const requested = JSON.parse(values[1]);
        return existing && JSON.stringify(existing) === JSON.stringify(requested)
          ? { rowCount: 1, rows: [{ event_id: values[0] }] }
          : { rowCount: 0, rows: [] };
      }
      throw new Error('unexpected_query');
    }
  };
  const env = {
    NODE_ENV: 'production',
    PRIVACY_RECOVERY_LEDGER_REQUIRED: 'true',
    PRIVACY_RECOVERY_LEDGER_URL: 'https://ledger.example',
    PRIVACY_RECOVERY_LEDGER_HMAC_SECRET: 'auth-secret-at-least-32-characters-long',
    PRIVACY_RECOVERY_LEDGER_PSEUDONYM_KEY: 'pseudonym-secret-at-least-32-characters'
  };
  const input = {
    eventType: 'account_erasure_requested',
    userId: '123e4567-e89b-42d3-a456-426614174001',
    eventId: '123e4567-e89b-42d3-a456-426614174000',
    occurredAt: '2026-11-16T12:00:00.000Z'
  };
  const first = await enqueuePrivacyRecoveryEvent(client, input, { env });
  const duplicate = await enqueuePrivacyRecoveryEvent(client, input, { env });
  assert.equal(first.queued, true);
  assert.equal(duplicate.duplicate, true);
  await assert.rejects(
    enqueuePrivacyRecoveryEvent(client, { ...input, eventType: 'ad_consent_revoked' }, { env }),
    /privacy_recovery_outbox_event_id_conflict/
  );
  assert.equal(stored.size, 1);
});


test('automatic withdrawal intents become HMAC-pseudonymized outbox rows atomically', async () => {
  const eventId = randomUUID();
  const consentEventId = 73;
  const userId = randomUUID();
  const orderId = randomUUID();
  const calls = [];
  const pool = {
    async connect() {
      return {
        async query(sql, values = []) {
          calls.push({ sql, values });
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rowCount: 0, rows: [] };
          if (sql.includes('FROM privacy_recovery_ledger_intents')) {
            return { rowCount: 1, rows: [{
              event_id: eventId,
              event_type: 'gift_address_draft_consent_withdrawn',
              subject_user_id: userId,
              resource_id: orderId,
              occurred_at: new Date('2026-11-28T12:30:00.000Z'),
              consent_event_id: consentEventId
            }] };
          }
          if (sql.includes('INSERT INTO privacy_recovery_ledger_outbox')) {
            const payload = JSON.parse(values[1]);
            assert.equal(payload.event_id, eventId);
            assert.equal(payload.event_type, 'gift_address_draft_consent_withdrawn');
            assert.notEqual(payload.subject_ref, userId);
            assert.notEqual(payload.resource_ref, orderId);
            assert.match(payload.subject_ref, /^[a-f0-9]{64}$/);
            assert.match(payload.resource_ref, /^[a-f0-9]{64}$/);
            return { rowCount: 1, rows: [{ event_id: eventId }] };
          }
          if (sql.includes('DELETE FROM privacy_recovery_ledger_intents')) {
            assert.deepEqual(values, [eventId, consentEventId]);
            return { rowCount: 1, rows: [{ event_id: eventId }] };
          }
          throw new Error('unexpected_query');
        },
        release() {}
      };
    }
  };

  const result = await stageAutomaticPrivacyRecoveryLedgerIntents({ pool, env });
  assert.deepEqual(result, { claimed: 1, queued: 1 });
  assert.equal(calls[0].sql, 'BEGIN');
  assert.match(calls.find(call => call.sql.includes('FOR UPDATE SKIP LOCKED')).sql, /FOR UPDATE SKIP LOCKED/);
  assert.equal(calls.at(-1).sql, 'COMMIT');
});

test('automatic withdrawal intents remain pending when pseudonymization or Ledger config is unavailable', async () => {
  const calls = [];
  const pool = {
    async connect() {
      return {
        async query(sql) {
          calls.push(sql);
          if (sql === 'BEGIN' || sql === 'ROLLBACK') return { rowCount: 0, rows: [] };
          if (sql.includes('FROM privacy_recovery_ledger_intents')) {
            return { rowCount: 1, rows: [{
              event_id: randomUUID(),
              event_type: 'gift_address_draft_consent_withdrawn',
              subject_user_id: randomUUID(),
              resource_id: randomUUID(),
              occurred_at: new Date(),
              consent_event_id: 74
            }] };
          }
          throw new Error('outbox must not be written without Ledger configuration');
        },
        release() {}
      };
    }
  };
  await assert.rejects(
    stageAutomaticPrivacyRecoveryLedgerIntents({ pool, env: { NODE_ENV: 'production' } }),
    /privacy_recovery_ledger_not_configured/
  );
  assert.equal(calls.at(-1), 'ROLLBACK');
  assert.equal(calls.some(sql => sql.includes('DELETE FROM privacy_recovery_ledger_intents')), false);
});

test('automatic withdrawal intent staging rejects a missing intent row delete', async () => {
  const pool = {
    async connect() {
      return {
        async query(sql) {
          if (sql === 'BEGIN' || sql === 'ROLLBACK') return { rowCount: 0, rows: [] };
          if (sql.includes('FROM privacy_recovery_ledger_intents')) return { rows: [{
            event_id: randomUUID(), event_type: 'gift_address_draft_consent_withdrawn',
            subject_user_id: randomUUID(), resource_id: randomUUID(),
            occurred_at: new Date(), consent_event_id: 75
          }] };
          if (sql.includes('INSERT INTO privacy_recovery_ledger_outbox')) return { rowCount: 1, rows: [] };
          if (sql.includes('DELETE FROM privacy_recovery_ledger_intents')) return { rowCount: 0, rows: [] };
          throw new Error('unexpected_query');
        },
        release() {}
      };
    }
  };
  await assert.rejects(
    stageAutomaticPrivacyRecoveryLedgerIntents({ pool, env }),
    /privacy_recovery_intent_state_conflict/
  );
});


test('outbox destroys its client after a lost BEGIN acknowledgement', async () => {
  const beginFailure = new Error('outbox_begin_ack_lost');
  const calls = [];
  let releasedWith;
  const pool = {
    async connect() {
      return {
        async query(sql) { calls.push(sql); if (sql === 'BEGIN') throw beginFailure; throw new Error('unexpected_query'); },
        release(error) { releasedWith = error; }
      };
    }
  };
  await assert.rejects(processPrivacyRecoveryOutboxBatch({ pool, env }), /outbox_begin_ack_lost/);
  assert.deepEqual(calls, ['BEGIN']);
  assert.equal(releasedWith, beginFailure);
});

test('outbox destroys its client after an ambiguous COMMIT without issuing ROLLBACK', async () => {
  const commitFailure = new Error('outbox_commit_ack_lost');
  const calls = [];
  let releasedWith;
  const pool = {
    async connect() {
      return {
        async query(sql) {
          calls.push(sql);
          if (sql === 'COMMIT') throw commitFailure;
          if (sql === 'BEGIN') return { rows: [] };
          if (sql.includes('WITH candidates AS')) return { rows: [] };
          throw new Error('unexpected_query');
        },
        release(error) { releasedWith = error; }
      };
    }
  };
  await assert.rejects(processPrivacyRecoveryOutboxBatch({ pool, env }), /outbox_commit_ack_lost/);
  assert.deepEqual(calls, ['BEGIN', calls[1], 'COMMIT']);
  assert.equal(calls.includes('ROLLBACK'), false);
  assert.equal(releasedWith, commitFailure);
});
