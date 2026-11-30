import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const { Pool } = pg;
const subjectRef = 'a'.repeat(64);
const resourceRef = 'b'.repeat(64);
const occurredAt = new Date('2026-11-18T08:00:00.000Z');

test('gift-order consent Ledger events require an HMAC order reference in every persistence table', {
  skip: !process.env.DATABASE_URL ? 'DATABASE_URL is not configured' : false,
  timeout: 15_000
}, async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const client = await pool.connect();

  async function rejectsInSavepoint(name, query, values) {
    await client.query(`SAVEPOINT ${name}`);
    await assert.rejects(
      client.query(query, values),
      error => error.code === '23514',
      `${name} must reject a missing or malformed gift order resource reference`
    );
    await client.query(`ROLLBACK TO SAVEPOINT ${name}`);
  }

  try {
    const constraints = await client.query(
      `SELECT conname
         FROM pg_constraint
        WHERE (conrelid = 'privacy_recovery_events'::regclass
               AND conname = 'privacy_recovery_events_gift_order_resource_check')
           OR (conrelid = 'privacy_recovery_operations'::regclass
               AND conname = 'privacy_recovery_operations_gift_order_resource_check')
           OR (conrelid = 'privacy_recovery_ledger_outbox'::regclass
               AND conname = 'privacy_recovery_outbox_gift_order_resource_check')
        ORDER BY conname`
    );
    assert.deepEqual(constraints.rows.map(row => row.conname), [
      'privacy_recovery_events_gift_order_resource_check',
      'privacy_recovery_operations_gift_order_resource_check',
      'privacy_recovery_outbox_gift_order_resource_check'
    ], 'migration 268 must protect all three Ledger persistence boundaries');

    await client.query('BEGIN');

    const stagedId = randomUUID();
    const sequence = (BigInt(Date.now()) * 1000n + 91n).toString();
    const stagedInsert = `INSERT INTO privacy_recovery_events
      (ledger_sequence, event_id, schema_version, event_type, subject_ref, resource_ref, occurred_at, received_at)
      VALUES ($1, $2, 1, 'gift_order_consent_withdrawn', $3, $4, $5, $6)`;
    await rejectsInSavepoint('staged_missing_resource', stagedInsert,
      [sequence, stagedId, subjectRef, null, occurredAt, occurredAt]);
    await rejectsInSavepoint('staged_malformed_resource', stagedInsert,
      [(BigInt(sequence) + 1n).toString(), randomUUID(), subjectRef, 'not-a-pseudonym', occurredAt, occurredAt]);
    await client.query(stagedInsert,
      [(BigInt(sequence) + 2n).toString(), randomUUID(), subjectRef, resourceRef, occurredAt, occurredAt]);

    const operationInsert = `INSERT INTO privacy_recovery_operations
      (operation_id, event_id, event_payload)
      VALUES ($1, $1, $2::jsonb)`;
    const operationBase = {
      schema_version: 1,
      event_type: 'gift_order_consent_withdrawn',
      subject_ref: subjectRef,
      occurred_at: occurredAt.toISOString()
    };
    const missingOperationId = randomUUID();
    await rejectsInSavepoint('operation_missing_resource', operationInsert,
      [missingOperationId, JSON.stringify({ ...operationBase, event_id: missingOperationId })]);
    const malformedOperationId = randomUUID();
    await rejectsInSavepoint('operation_malformed_resource', operationInsert,
      [malformedOperationId, JSON.stringify({ ...operationBase, event_id: malformedOperationId, resource_ref: 'not-a-pseudonym' })]);
    const validOperationId = randomUUID();
    await client.query(operationInsert,
      [validOperationId, JSON.stringify({ ...operationBase, event_id: validOperationId, resource_ref: resourceRef })]);

    const outboxInsert = `INSERT INTO privacy_recovery_ledger_outbox
      (event_id, event_payload)
      VALUES ($1, $2::jsonb)`;
    const missingOutboxId = randomUUID();
    await rejectsInSavepoint('outbox_missing_resource', outboxInsert,
      [missingOutboxId, JSON.stringify({ ...operationBase, event_id: missingOutboxId })]);
    const malformedOutboxId = randomUUID();
    await rejectsInSavepoint('outbox_malformed_resource', outboxInsert,
      [malformedOutboxId, JSON.stringify({ ...operationBase, event_id: malformedOutboxId, resource_ref: 'not-a-pseudonym' })]);
    const validOutboxId = randomUUID();
    await client.query(outboxInsert,
      [validOutboxId, JSON.stringify({ ...operationBase, event_id: validOutboxId, resource_ref: resourceRef })]);

    await client.query('ROLLBACK');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
});
