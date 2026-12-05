import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

const { Client } = pg;
const root = new URL('../', import.meta.url);

test('moderation audit actor snapshots cannot be forged and human actors must be active moderators', async () => {
  const migration = await readFile(
    new URL('server/migrations/290_bind_moderation_audit_actor.sql', root),
    'utf8'
  );
  assert.match(migration, /NEW\.moderator_id IS NULL/);
  assert.match(migration, /NEW\.moderator_ref IS NOT NULL/);
  assert.match(migration, /moderator_ref := NEW\.moderator_id/);
  assert.match(migration, /CREATE TRIGGER moderation_audit_actor_snapshot/);
  assert.match(migration, /EXECUTE FUNCTION public\.snapshot_moderation_audit_moderator\(\)/);
  assert.match(migration, /actor_role IS NULL/);
  assert.match(migration, /FOR SHARE/);
  assert.match(migration, /actor_status IS DISTINCT FROM 'active'/);
  assert.match(migration, /actor_role NOT IN \('admin', 'moderator'\)/);
  assert.match(migration, /ERRCODE = '42501'/);
  assert.match(migration, /NEW\.action NOT IN \('photo_ai_approved', 'photo_ai_rejected'\)/);
  assert.match(migration, /automated photo screening events cannot claim a human moderator/);
});

test('PostgreSQL binds moderation audit provenance to an active moderator and rejects forged snapshots', {
  skip: !process.env.DATABASE_URL ? 'DATABASE_URL is not configured' : false,
  timeout: 30_000
}, async () => {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  const actorId = randomUUID();
  const inactiveId = randomUUID();
  const suffix = randomUUID();
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      "INSERT INTO users (id, email, role, status) VALUES ($1, $2, 'moderator', 'active'), ($3, $4, 'admin', 'suspended')",
      [actorId, `audit-active-${suffix}@example.invalid`, inactiveId, `audit-inactive-${suffix}@example.invalid`]
    );

    const valid = await client.query(
      "INSERT INTO moderation_audit_log (moderator_id, action, target_type, target_id) VALUES ($1, 'test_actor_binding', 'test', $2) RETURNING moderator_id, moderator_ref",
      [actorId, suffix]
    );
    assert.equal(valid.rows[0].moderator_id, actorId);
    assert.equal(valid.rows[0].moderator_ref, actorId);

    await client.query('SAVEPOINT forged_snapshot');
    await assert.rejects(
      client.query(
        "INSERT INTO moderation_audit_log (moderator_ref, action, target_type, target_id) VALUES ($1, 'test_forged_actor', 'test', $2)",
        [randomUUID(), suffix]
      ),
      error => error.code === '23514'
    );
    await client.query('ROLLBACK TO SAVEPOINT forged_snapshot');

    await client.query('SAVEPOINT inactive_actor');
    await assert.rejects(
      client.query(
        "INSERT INTO moderation_audit_log (moderator_id, action, target_type, target_id) VALUES ($1, 'test_inactive_actor', 'test', $2)",
        [inactiveId, suffix]
      ),
      error => error.code === '42501'
    );
    await client.query('ROLLBACK TO SAVEPOINT inactive_actor');

    const automated = await client.query(
      "INSERT INTO moderation_audit_log (action, target_type, target_id) VALUES ('photo_ai_rejected', 'photo_upload', $1) RETURNING moderator_id, moderator_ref",
      [suffix]
    );
    assert.equal(automated.rows[0].moderator_id, null);
    assert.equal(automated.rows[0].moderator_ref, null);

    await client.query('SAVEPOINT actorless_human_event');
    await assert.rejects(
      client.query(
        "INSERT INTO moderation_audit_log (action, target_type, target_id) VALUES ('photo_rejected', 'photo_asset', $1)",
        [suffix]
      ),
      error => error.code === '42501'
    );
    await client.query('ROLLBACK TO SAVEPOINT actorless_human_event');
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    await client.end();
  }
});
